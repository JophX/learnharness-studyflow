/**
 * THE PRACTICE TOOLS (practice sessions, owner design 2026-10-04): the
 * practice agent's ENTIRE toolset — `problem` (pose: terminates the turn;
 * the commitment rides the call's arguments, hidden from the learner UI)
 * and `conclude` (end the problem: normal result, the turn continues so
 * the same reply can reveal + pose the next). The gating law (owner
 * ruling): an agent cannot pose while a problem is active and cannot
 * conclude with nothing active — activeProblemOf is the single fold both
 * gates read.
 *
 * Mechanics-only descriptions (the doctrine ruling, 2026-10-04): the tool
 * descriptions carry WHAT to pass and WHAT happens — the theory, the
 * commit-before-pose law, the hint ladder all live in the system prompt
 * (prompts/practice/10-doctrine.md).
 */

import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { resolveTargetId } from "../../core/chains.ts";
import { isAnswerRequest } from "../../core/answer-request.ts";
import { memoryTools } from "./memory.ts";
import { workspaceTools } from "./workspace.ts";
import { studyflowTools, type StudyflowBridge } from "./studyflow.ts";
import { readTool } from "./read.ts";
import { lsTool } from "./ls.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { jobTools, type JobToolContext } from "./jobs.ts";
import { proberGraphTools, type GraphToolContext } from "./graph.ts";
import { activeProblemOf } from "../../core/native-messages.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { alreadyShown, concludeResult, invalidInputResult, problemResult } from "../tool-execute.ts";
import { healEncodedArguments, healToolRecord } from "./heal.ts";
import { conceptName } from "../../store/concepts.ts";
import { observe } from "../../store/observe.ts";


/** The record-reading context the gates need (the plan-tools idiom). */
export interface PracticeToolContext {
	chatId: string;
	chatStore: { getChat(id: string): { messages: LhMessage[]; kind?: string } | null };
	/** The WHOLE-graph node list, read fresh per pose (owner round 9 — the
	 *  mastery-trace contract): targets validate against every proposition,
	 *  not just the session's picks, so pickless sessions and future
	 *  graph-tools poses stay valid. Absent (tests) = no validation. */
	graphNodes?: () => ReadonlyArray<Pick<import("../../core/contracts/graph.ts").GraphNode, "id" | "name">>;
	/** THE RARELY-NEEDED SET (owner round 10, 2026-10-05): the map readers
	 *  behind the SAME settings gate as the prober's (graphToolsEnabled at
	 *  the composition root); the research + pdf jobs (both keyless).
	 *  Each absent context (tests) = absent from the registry. */
	graph?: GraphToolContext;
	jobs?: JobToolContext;
	/** The general StudyFlow bridge; absent when StudyFlow is not connected (and in tests). */
	studyflow?: StudyflowBridge;
	renameCourse?: (code: string, name: string) => Promise<string>;
}

/** TURN-SCOPED GATE STATE (the BKT incident, 2026-10-05): the gates used
 *  to read the STORED record — but the record freezes at the turn's
 *  write-ahead (persistTurn lands only at turn END), so a mid-turn
 *  conclude → pose pair could never see each other: every conclude
 *  succeeded against the stale record and every following pose died on
 *  "a problem is already active" until the model gave up ("the problem
 *  slot is stuck"). The gate seeds ONCE from the record at construction
 *  (one practiceTools per turn — chat-handler builds the agent per
 *  request, so there is no cross-turn leakage), and the executes flip
 *  this closure — the intra-turn truth the record cannot hold yet. */
export interface PracticeGate {
	problemActive: boolean;
	/** The active problem's call id, target ids and demand mode, read from the record (U02b: conclude observes them). */
	problem?: { id: string; target: string[]; mode?: string };
	/** The record, read fresh (the learner's messages of this turn are in it). Absent only in hand-built gates. */
	messages?: () => readonly LhMessage[];
	/** After a reveal ('surrendered'): the one similar question is out and not yet closed; asks are counted from this record index. */
	retestFrom?: number;
}

/** What the learner wrote in one record message, or null when it is not theirs. */
function learnerText(m: LhMessage): string | null {
	const x = m as { role?: string; customType?: string; content?: unknown; details?: { text?: unknown } };
	if (x.role === "custom" && x.customType === "practice-thinking") return typeof x.details?.text === "string" ? x.details.text : typeof x.content === "string" ? x.content : null;
	if (x.role !== "user") return null;
	if (typeof x.content === "string") return x.content;
	return Array.isArray(x.content) ? (x.content as Array<{ type?: string; text?: string }>).map((b) => (b.type === "text" ? b.text ?? "" : "")).join(" ") : null;
}

export { isAnswerRequest };

/** The learner's real attempts and answer requests in the record from `from` on. A request does not count as an attempt. */
export function attemptsAndAsks(messages: readonly LhMessage[], from: number): { attempts: number; asks: number } {
	let attempts = 0, asks = 0;
	for (let i = from; i < messages.length; i++) {
		const text = learnerText(messages[i]!);
		if (text === null || !text.replace(/^Your thinking:\s*/i, "").trim()) continue;
		if (isAnswerRequest(text)) asks++; else attempts++;
	}
	return { attempts, asks };
}

/** Record index where the active problem was posed (its call id), else 0. */
function poseIndex(messages: readonly LhMessage[], callId: string | undefined): number {
	if (!callId) return 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as { role?: string; content?: unknown };
		if (m.role === "assistant" && Array.isArray(m.content) && (m.content as Array<{ type?: string; id?: string }>).some((b) => b.type === "toolCall" && b.id === callId)) return i;
	}
	return 0;
}

/** Seed: a clean 'surrendered' conclude with no later problem leaves its one similar question open. */
function openRetestFrom(messages: readonly LhMessage[]): number | undefined {
	const clean = new Set<string>();
	for (const m of messages as unknown as ReadonlyArray<{ role?: string; toolName?: string; toolCallId?: string; isError?: boolean }>) if (m.role === "toolResult" && !m.isError && m.toolCallId) clean.add(m.toolCallId);
	let from: number | undefined;
	let revealed = 0;
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i] as { role?: string; content?: unknown };
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const b of m.content as Array<{ type?: string; id?: string; name?: string; arguments?: { outcome?: unknown } }>) {
			if (b.type !== "toolCall" || !b.id || !clean.has(b.id)) continue;
			if (b.name === "problem") { from = undefined; revealed = 0; }
			else if (b.name === "conclude" && b.arguments?.outcome === "surrendered") { revealed++; from = revealed === 1 ? i + 1 : undefined; }
		}
	}
	return from;
}

/** Seed the turn's gate from the record (result-aware activeProblemOf —
 *  only a cleanly-posed problem counts). */
export function createPracticeGate(ctx: PracticeToolContext): PracticeGate {
	const record = ctx.chatStore.getChat(ctx.chatId);
	const active = record ? activeProblemOf(record.messages) : null;
	const input = (active?.input ?? {}) as { target?: unknown; mode?: unknown };
	const retestFrom = record && !active ? openRetestFrom(record.messages) : undefined;
	return {
		messages: () => ctx.chatStore.getChat(ctx.chatId)?.messages ?? [],
		...(retestFrom !== undefined ? { retestFrom } : {}),
		problemActive: active !== null,
		...(active ? { problem: { id: active.toolCallId, target: Array.isArray(input.target) ? input.target.filter((t): t is string => typeof t === "string") : [], ...(typeof input.mode === "string" ? { mode: input.mode } : {}) } } : {}),
	};
}

/** U02b: the end of a problem is an observation (source practice) on the concept unit of each target.
 *  solved is right, solvedWithHints is right with help, movedOn and surrendered are wrong; a dismissed problem says nothing. */
function observeConclusion(gate: PracticeGate, outcome: ConcludeInput["outcome"], graphNodes: PracticeToolContext["graphNodes"]): void {
	if (outcome === "dismissed" || !gate.problem?.target.length || !graphNodes) return;
	const nodes = graphNodes();
	const level = gate.problem.mode === "recall" ? "recall" : gate.problem.mode === "composition" ? "connect" : "apply";
	for (const id of gate.problem.target) {
		const name = nodes.find((n) => n.id === id)?.name;
		if (!name) continue;
		try {
			observe({
				item: `practice:${gate.problem.id}:${id}`, source: "practice", correct: outcome === "solved" || outcome === "solvedWithHints", hinted: outcome === "solvedWithHints", level,
				targets: [{ folder: "@concept", unit: conceptName(name), role: "primary", weight: 1 }],
			});
		} catch { /* the ledger must never break the session */ }
	}
}

// ─── problem: the pose ───────────────────────────────────────────────────────

export const problemInputObject = Type.Object({
	statement: Type.String({
		description:
			"REQUIRED — the problem as the learner sees it (markdown + LaTeX). Must be self-contained and " +
			"solvable from the session's material, and asks ONE thing (one question with one answer; never parts (a), (b), (c)). NEVER announces the target proposition.",
	}),
	mode: Type.Union([Type.Literal("recall"), Type.Literal("discrimination"), Type.Literal("composition")], {
		description: "REQUIRED — the demand mode: recall, discrimination, or composition (bare words, no quotes).",
	}),
	target: Type.Optional(
		Type.Array(Type.String(), {
			minItems: 1,
			description:
				"The proposition id(s) from the session context's [id] list, or the course concept name(s) from its " +
				"concept map, that this problem exercises — include when the material is in either; OMIT entirely when " +
				"it is not (a topic session poses untagged problems). Names are normalized to ids at the seam; an " +
				"unknown target is rejected.",
		}),
	),
	modelSolution: Type.String({
		description: "REQUIRED — the full solution, moves in order, committed BEFORE the learner sees the problem. This IS the reveal — conclude shows it verbatim; never re-author it.",
	}),
});

export type ProblemInput = Static<typeof problemInputObject>;

export function problemTool(
	gate: PracticeGate,
	graphNodes?: PracticeToolContext["graphNodes"],
): AgentTool<typeof problemInputObject> {
	return {
		name: "problem",
		label: "problem",
		description:
			"Pose one practice problem. Ends the turn — the learner works in the thinking field; their thinking " +
			"traces and answer commits arrive back as labeled messages. The modelSolution rides this call's " +
			"arguments and stays hidden from the learner until you conclude (conclude shows it verbatim — the " +
			"reveal needs no new field). Only one problem may be active — conclude it before posing the next.",
		parameters: problemInputObject,
		executionMode: "sequential",
		prepareArguments: (args: unknown) => {
			const healed = healEncodedArguments(args, problemInputObject);
			// TARGET NORMALIZATION (owner round 9): names silently become ids —
			// the RECORD carries canonical ids (the mastery trace groups on
			// them); unresolvable strings pass through for execute to reject.
			// UNTAGGED PROBLEMS (owner round 12): an explicit empty list is
			// the model saying "no targets" — healed AWAY, so the record's
			// canonical form is tagged-or-absent, never [].
			if (!graphNodes) {
				const bare = (healed as { target?: unknown }).target;
				return Array.isArray(bare) && bare.length === 0
					? ({ ...(healed as Record<string, unknown>), target: undefined } as never)
					: (healed as never);
			}
			const target = (healed as { target?: unknown }).target;
			if (!Array.isArray(target) || target.length === 0) {
				return { ...(healed as Record<string, unknown>), target: undefined } as never;
			}
			const list = graphNodes();
			const normalized = target.map((t) =>
				typeof t === "string" ? (resolveTargetId(t, list) ?? t) : t,
			);
			if (normalized.every((t, i) => t === target[i])) return healed as never;
			return { ...(healed as Record<string, unknown>), target: normalized } as never;
		},
		execute: async (_toolCallId, input) => {
			if (gate.problemActive) {
				return invalidInputResult("problem", [
					"a problem is already active — call conclude on it before posing the next one",
				]);
			}
			// TARGET VALIDATION (owner round 9, round 12): against the WHOLE
			// graph, and ONLY when targets are present — absent means an
			// untagged problem (topic sessions, owner round 12), which poses
			// freely. A one-line rejection — the proposition list already
			// sits in the agent's context (the [id] marker); no re-listing.
			// The message teaches the exit: omitting always works.
			if (graphNodes && input.target && input.target.length > 0) {
				const list = graphNodes();
				const unknown = input.target.filter((t) => resolveTargetId(t, list) === null);
				if (unknown.length > 0) {
					return invalidInputResult("problem", [
						`target ${JSON.stringify(unknown)} is not a known proposition or course concept — targets must be proposition ids from the session context (or the course's concept names); if the material is in neither, omit target entirely`,
					]);
				}
			}
			gate.problemActive = true;
			return problemResult();
		},
	};
}

// ─── conclude: the end of a problem ──────────────────────────────────────────

export const concludeInputObject = Type.Object({
	outcome: Type.Union(
		[
			Type.Literal("solved"),
			Type.Literal("solvedWithHints"),
			Type.Literal("movedOn"),
			Type.Literal("surrendered"),
			Type.Literal("dismissed"),
		],
		{ description: "REQUIRED — the outcome: solved, solvedWithHints, movedOn, or surrendered — bare words, no quotes (dismissed is synthesized, never yours)." },
	),
	verdict: Type.String({
		description: "REQUIRED — the plain-language verdict: what was credited, where it broke. On a wrong answer: localize the break, do NOT give the correction.",
	}),
	rung: Type.Union(
		[Type.Literal("R0"), Type.Literal("R1"), Type.Literal("R2"), Type.Literal("R3"), Type.Literal("R4"), Type.Literal("R5"), Type.Null()],
		{ description: "REQUIRED — the hint-ladder rung the problem needed: R0 through R5, or null = no hint was given (bare, no quotes)." },
	),
	missClass: Type.Union(
		[
			Type.Literal("cue"),
			Type.Literal("discrimination"),
			Type.Literal("execution"),
			Type.Literal("careless"),
			Type.Literal("structural"),
			Type.Null(),
		],
		{ description: "REQUIRED — the miss classification: cue, discrimination, execution, careless, or structural — or null = no miss (bare, no quotes)." },
	),
	retest: Type.Boolean({ description: "REQUIRED — true marks the problem for a fresh-surface retest before the session ends." }),
});

export type ConcludeInput = Static<typeof concludeInputObject>;

export function concludeTool(gate: PracticeGate, graphNodes?: PracticeToolContext["graphNodes"]): AgentTool<typeof concludeInputObject> {
	return {
		name: "conclude",
		label: "conclude",
		description:
			"Conclude the active problem: records the outcome + verdict, reveals the committed solution, and frees " +
			"the learner's composer. After the result, say your closing words about the learner's work if useful, then " +
			"END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's " +
			"explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, " +
			"answer their questions about the concluded one. Nothing may conclude unless a problem is active.",
		parameters: concludeInputObject,
		prepareArguments: (args: unknown) => healEncodedArguments(args, concludeInputObject) as never,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const messages = gate.messages?.() ?? [];
			const refuse = (why: string) => invalidInputResult("conclude", [`Not concluded yet: ${why} Do not tell the learner about this check. ${alreadyShown("reply with a hint or a smaller step, then end your turn")}`]);
			if (!gate.problemActive) {
				// The one similar question after a reveal is closed the same way, and never followed by another.
				if (gate.retestFrom !== undefined && input.outcome === "surrendered") {
					const { asks } = attemptsAndAsks(messages, gate.retestFrom);
					if (asks < 2) return refuse("the learner has not asked for this answer twice (a first ask gets a hint, the second gets the answer).");
					delete gate.retestFrom;
					return surrenderResult(false);
				}
				return invalidInputResult("conclude", ["no active problem to conclude — pose one first"]);
			}
			if (input.outcome === "surrendered") {
				const { attempts, asks } = attemptsAndAsks(messages, poseIndex(messages, gate.problem?.id) + 1);
				if (attempts < 1) return refuse("the learner has made no attempt yet; ask for their first move or give the smallest hint.");
				if (asks < 2) return refuse("the learner has asked for the answer once. A first ask gets a hint or a smaller step toward it, not the solution; the answer comes on their second ask.");
				observeConclusion(gate, input.outcome, graphNodes);
				gate.problemActive = false;
				delete gate.problem;
				gate.retestFrom = messages.length;
				return surrenderResult(true);
			}
			observeConclusion(gate, input.outcome, graphNodes);
			gate.problemActive = false;
			delete gate.problem;
			return concludeResult();
		},
	};
}

/** The tool result after a reveal: what the reply may hold, once. */
function surrenderResult(withRetest: boolean) {
	const base = concludeResult();
	const text = withRetest
		? "Shown: the learner's card now has the worked answer, so do not write it again. Say in one clause where their attempt went wrong, then ask exactly ONE similar question in plain text (same move, other numbers) and end your turn. Do not pose a problem. If they ask for that question's answer, a first ask gets a hint; on their second ask call conclude with outcome surrendered again, give the answer, and ask nothing further."
		: "Shown: give the answer in this reply, once, with where their attempt went wrong in one sentence. Ask no further question and pose nothing: end your turn.";
	return { ...base, content: [{ type: "text" as const, text }] };
}

/** The practice toolset (the practice agent's whole registry). */
export function practiceTools(ctx: PracticeToolContext): Record<string, AgentTool<any>> {
	// ONE gate per turn, shared by both tools — the intra-turn truth.
	const gate = createPracticeGate(ctx);
	// THE RARELY-NEEDED SET (owner round 10): read/ls/find/grep over the
	// learner's files (always — the same read-only set the teacher and
	// prober carry), the research + pdf jobs (available without search
	// keys; demo/visual stay teach-only), and
	// the prober's map readers when the settings gate opened. None are
	// toggle-filtered: problem/conclude are the session; these are
	// exceptions the doctrine says to reach for rarely.
	const jobs = ctx.jobs ? jobTools(ctx.jobs) : null;
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the standard argument heal over the WHOLE registry. problem/conclude
	// keep their own (target-normalizing) prepareArguments as the composed
	// inner pass; the double heal is idempotent by construction.
	return healToolRecord({
		problem: problemTool(gate, ctx.graphNodes),
		conclude: concludeTool(gate, ctx.graphNodes),
		...memoryTools(),
		...workspaceTools(ctx.renameCourse ? { renameCourse: ctx.renameCourse } : {}),
		...(ctx.studyflow ? studyflowTools(ctx.studyflow) : {}),
		read: readTool,
		ls: lsTool,
		find: findTool,
		grep: grepTool,
		...(jobs?.research ? { research: jobs.research } : {}),
		...(jobs ? { pdf: jobs.pdf! } : {}),
		...(ctx.graph ? proberGraphTools(ctx.graph) : {}),
	});
}
