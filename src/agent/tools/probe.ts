import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, serverExecute } from "../tool-execute.ts";
import { OVERVIEW_STRAND } from "../../core/question-core.ts";
import { readAssessment } from "../../store/learner.ts";
import { probeDoneInputSchema, PROBE_DONE_ACK_TEXT } from "../../core/contracts.ts";
import { hasUnresolvedQuestion, hasProbeDone, type LhMessage } from "../../core/native-messages.ts";
import type { ChatSettings } from "../../core/contracts/chat.ts";
import type { ChatStore } from "../../core/ports.ts";
import { buildProbeHandoffSteer, type SteerMessage } from "../../core/contracts.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import { PATHS } from "../../../config.ts";
import type { ExamBank } from "../../core/exam-bank.ts";
import { DEFAULT_BUDGET } from "../../core/know-check.ts";
import type { ProbeItem } from "../../core/probe-select.ts";
import type { ConceptSession } from "../../store/concepts.ts";
import { priorsLine, type LadderItem } from "../../core/trust-ladder.ts";
import { courseUnits, knowCheckStep, recordCourseClaims } from "../../store/know-check.ts";
import { findCourseFolder, getFolder, isCourseFolder, listFolders } from "../../store/folders.ts";
import { concludeCourseCheck } from "../../store/know-check.ts";

/** What the probe_done tool closes over. */
export interface ProbeDoneContext {
	chatId: string;
	/** The storage port (open-question + already-concluded checks). */
	chatStore: ChatStore;
	/** Queue the handoff steer (the wake pipeline — src/server/jobs.ts).
	 *  Injected so this module never imports the server seam. */
	deliver: (steer: SteerMessage) => void;
	/** The planner role's model and effort, from the settings record. A probe
	 *  that concludes with a course switches the session to it. */
	plannerSettings?: () => ChatSettings | undefined;
	/** What decides whether the probe may conclude. */
	gate?: typeof probeGate;
}

/** Does the transcript already carry a concluded probe (any state)?
 *  Wave B: the native scan (any probe_done tool call, any state) — same
 *  semantics the UIMessage part scan had. */
function probeConcluded(messages: readonly LhMessage[]): boolean {
	return hasProbeDone(messages);
}

/** The knowledge checks: the teacher's quiz and explain, and the prober's armed quizzing tool (probe or recall). */
const CHECK_TOOLS = new Set(["quiz", "explain", "recall", "probe"]);
const ANSWER_TOOLS = new Set([...CHECK_TOOLS, "ask_user_question"]);
const NEEDS_FOUNDATIONS: Record<string, number> = { idea: 0, use: 1, math: 2, build: 2 };

/** Letters and digits only, so a quote still matches across punctuation and JSON escapes. */
const squash = (text: string) => text.replace(/\\[nrt]/g, " ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Everything the learner has answered in this session. Results hold only their answer, never the correct one. */
function learnerWords(messages: readonly LhMessage[]): string {
	const parts: string[] = [];
	for (const m of messages as readonly { role?: string; toolName?: string; content?: unknown }[]) {
		if (m.role !== "toolResult" || !m.toolName || !ANSWER_TOOLS.has(m.toolName) || !Array.isArray(m.content)) continue;
		for (const p of m.content as { type?: string; text?: string }[]) if (p.type === "text" && p.text) parts.push(p.text);
	}
	return squash(parts.join(" "));
}

/** Everything the learner has said: their answers and their own messages. */
function allLearnerWords(messages: readonly LhMessage[]): string {
	const parts = [learnerWords(messages)];
	for (const m of messages as readonly { role?: string; content?: unknown }[]) {
		if (m.role !== "user") continue;
		if (typeof m.content === "string") parts.push(squash(m.content));
		else if (Array.isArray(m.content)) for (const p of m.content as { type?: string; text?: string }[]) if (p.type === "text" && p.text) parts.push(squash(p.text));
	}
	return parts.join(" ");
}

type GateStrand = { strand: string; evidence?: string; foundation?: boolean };
type GateCoverage = { item: string; source: "learner" | "target"; quote?: string; strand?: string; waiver?: string };

/** Why the probe may not conclude yet, in words the prober can act on; null when it may. The prompt alone
 *  let it skip straight to teaching, and let it list prerequisites it had never asked about. */
export function probeGate(messages: readonly LhMessage[], input: { assessment: { strands: readonly GateStrand[]; coverage?: readonly GateCoverage[]; target?: { format: string; depth?: string } } }): string | null {
	const names = messages.map((m) => (m as { role?: string; toolName?: string }).role === "toolResult" ? (m as { toolName?: string }).toolName : undefined);
	const { strands, target } = input.assessment;
	if (!target) return "Not concluded: assessment.target is missing. Ask what they want (a short explanation, one lesson, or a course) and how far they want to go (what it is, use it, derive the mathematics, or build it from scratch), then record their answer in target.";
	if (!names.includes("ask_user_question")) return "Not concluded: you never asked them. Ask with ask_user_question what they want and how far they want to go. Do not infer it from their notes or how they phrased the request.";
	const quick = target.format === "quick";
	const deep = target.depth === "math" || target.depth === "build";
	const needChecks = quick ? 1 : deep ? 5 : 3;
	const checks = names.filter((n) => n && CHECK_TOOLS.has(n)).length;
	if (checks < needChecks) return `Not concluded: only ${checks} of at least ${needChecks} knowledge checks answered. Notes and self-description are not evidence. Test the prerequisites of their target with quiz or explain. After a miss, ask about what that topic rests on, not another topic at the same height.`;
	if (quick) return null;
	if (strands.length < 3) return "Not concluded: list every prerequisite strand their target rests on, down to foundations, each with what they showed. At least 3.";
	const said = learnerWords(messages);
	const unproven = strands.filter((s) => { const quote = squash(s.evidence ?? ""); return quote.length < 3 || !said.includes(quote); }).map((s) => s.strand);
	if (unproven.length) return `Not concluded: no evidence for ${unproven.join("; ")}. Each strand needs evidence: an exact quote of what they said in an answer. Ask them about any strand you have not tested, or remove it if the target truly does not rest on it.`;
	const { coverage } = input.assessment;
	if (!coverage) return "Not concluded: assessment.coverage is missing. List everything they named (prerequisites, experience, background such as a subject they know or games they have played) and every foundation their target depends on. Each is tested by a strand (name it in strand) or waived with their own words (waiver). Use [] only if they named nothing and the target needs no foundations.";
	const spoken = allLearnerWords(messages);
	const strandNames = new Set(strands.map((s) => squash(s.strand)));
	const heard = (q?: string) => { const quote = squash(q ?? ""); return quote.length >= 3 && spoken.includes(quote); };
	const bad: string[] = [];
	for (const c of coverage) {
		if (c.source === "learner" && !heard(c.quote)) { bad.push(`${c.item}: no exact quote of them naming it`); continue; }
		if (c.waiver !== undefined ? !heard(c.waiver) : !(c.strand && strandNames.has(squash(c.strand)))) bad.push(`${c.item}: ${c.waiver !== undefined ? "the waiver is not their words" : "neither tested by a listed strand nor waived in their words"}`);
	}
	if (bad.length) return `Not concluded: ${bad.join("; ")}. Everything they named, and each foundation the target depends on, must be tested (ask them, then list the strand) or waived with their own exact words. Ask about what is untested.`;
	const waivedFoundations = coverage.filter((c) => c.source === "target" && c.waiver !== undefined).length;
	const needFoundations = NEEDS_FOUNDATIONS[target.depth ?? "idea"] ?? 0;
	const foundations = strands.filter((s) => s.foundation).length + waivedFoundations;
	if (foundations < needFoundations) return `Not concluded: only ${foundations} of at least ${needFoundations} foundation strands tested. "${target.depth}" rests on what is underneath the field: the mathematics it uses, programming, and any experience the explanations lean on. Ask about these directly, and mark those strands foundation: true.`;
	return null;
}

/**
 * Why the course check may not conclude yet; null when it may. The goal is the course (no target to ask); the code says when
 * the map is exact enough (probe_next stopped), at least three answers were checks, and each strand quotes their own words.
 */
export function courseCheckGate(messages: readonly LhMessage[], input: { assessment: { strands: readonly GateStrand[] } }, /** The check has stopped by what is saved (probe_next's stop or `decided` this turn, which the record does not hold until the turn ends), or the learner ended it. */ stopped = false): string | null {
	const list = messages as readonly { role?: string; toolName?: string; content?: unknown }[];
	const lastNext = [...list].reverse().find((m) => m.role === "toolResult" && m.toolName === "probe_next");
	const text = Array.isArray(lastNext?.content) ? (lastNext!.content as { type?: string; text?: string }[]).map((p) => p.text ?? "").join(" ") : "";
	if (!stopped && !/"stop"\s*:\s*true/.test(text)) return "Not concluded: the check is not finished. Report what the last answers showed with probe_next and ask what it gives you next; conclude when it says stop. If they asked to stop, or nothing new is worth asking, call probe_next with decided (in their words), then probe_done.";
	const checks = list.filter((m) => m.role === "toolResult" && m.toolName && CHECK_TOOLS.has(m.toolName)).length;
	if (checks < 3) return `Not concluded: only ${checks} of at least 3 answers were knowledge checks. Ask with the quizzing tool, on the course's ideas, before concluding.`;
	const said = learnerWords(messages);
	const unproven = input.assessment.strands.filter((s) => { const quote = squash(s.evidence ?? ""); return quote.length < 3 || !said.includes(quote); }).map((s) => s.strand);
	if (unproven.length) return `Not concluded: no evidence for ${unproven.join("; ")}. Each strand needs an exact quote of what they said in an answer. Ask about a strand you have not tested, or leave it out.`;
	return null;
}

/**
 * probe_done — the probe→planning seam (docs/archive/probe-teach-split.md §2).
 *
 * SERVER-SIDE. The prober concludes the probe by authoring the learner
 * assessment (the tool INPUT — it streams to the learner live and is
 * durable in the transcript as the tool part itself). Three outcomes:
 *
 *   ok:false + error — a question is still open ("resolve it first"), or
 *     the probe is already concluded. The refusal returns to the prober as
 *     a tool result; it fixes course and retries (the return-to-agent
 *     doctrine, same as nodeId validation).
 *   ok:true — the assessment is recorded, and the HANDOFF is queued: a
 *     steer through the wake pipeline that fires the teacher's first turn
 *     (plan authoring) the moment the prober's turn ends. Auto-wake is the
 *     user-decided trigger — the learner experiences assessment → plan as
 *     one continuous flow. CONTEXT-SLIM (owner, context diet 2026-10-09):
 *     the call's arguments already carry the assessment (durable, streamed
 *     live), so the agent sees the fixed PROBE_DONE_ACK_TEXT — never an
 *     echo. details = {ok:true} only.
 *
 * The first concluded probe_done (non-failed call plus matching successful
 * result) is also the construction seam: from that result on, every request
 * builds the TEACHER agent. Bare calls and refused results keep probing.
 */
export function probeDoneTool(ctx: ProbeDoneContext): Record<string, AgentTool<any>> {
	return {
		probe_done: {
			name: "probe_done",
			label: "probe_done",
			description:
				"Conclude the probing phase and hand off to the teaching phase. Call this ONCE, when the probe is " +
				"complete: every strand the lesson depends on is bracketed (a floor he reliably gets right AND a " +
				"ceiling where it runs out), and his learning goal is concrete. The input IS the learner assessment — " +
				"one strand per dependency the lesson will rest on, with your read of where his edge sits on it " +
				"(floor, ceiling, misconceptions, what to build from). It streams to the learner live and becomes " +
				"the handoff artifact the teacher plans from. Refused while a question is still open, and after " +
				"the probe is already concluded. After it succeeds, say your closing sentence and end your turn.",
			// The core-owned schema (contracts/probe.ts) — the SAME schema the UI
			// parse seam (tool-parts.ts) runs, so boundary-valid ⇔ consumer-parseable.
			parameters: probeDoneInputSchema,
			execute: serverExecute("probe_done", probeDoneInputSchema, async (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };

				if (hasUnresolvedQuestion(record.messages)) {
					return {
						ok: false,
						error:
							"A question is still open — resolve it (or let him answer) before concluding the probe. " +
							"probe_done only fires with no question outstanding.",
					};
				}
				if (probeConcluded(record.messages)) {
					return { ok: false, error: "The probe is already concluded — probe_done fires exactly once." };
				}
				// The course check (setup's Create the plan): its own gate, its map saved on the course, and the plan written from it by setup.
				const courseFolder = record.purpose === "course-probe" ? record.folder : undefined;
				if (courseFolder) {
					// Stopped only explicitly: probe_next's stop or `decided`, as saved (this turn's result is not in the record yet), or the
					// budget spent. A learner's message after an answer is never an end by itself (a clarifying "what do you mean?" would
					// conclude a check that has not probed): when they ask to stop, the tutor passes it to probe_next as `decided`.
					const saved = readAssessment(courseFolder);
					const spent = questionsInCheck(record.messages) >= DEFAULT_BUDGET;
					const notDone = courseCheckGate(record.messages, input, saved?.done === true || spent);
					if (notDone) return { ok: false, error: notDone };
					// Ended by the budget: the check's own state stops too, so nothing asks again.
					if (spent && saved?.done !== true) knowCheckStep(courseFolder, ctx.chatStore.listChats?.() ?? [], { decided: true });
					concludeCourseCheck(courseFolder, input.assessment.strands);
					const next = await import("../../server/course-setup/index.ts").then((m) => m.checkFinished(courseFolder)).catch(() => undefined);
					return {
						text: next === "refit"
							? "Recorded. The course plan already there is now fitted to this check: what they hold became a short check, and the teaching starts at the first gap. Say the result in plain words and that, then end your turn."
							: next === "lesson"
								? "Recorded. The lessons start from what they hold. Say the result in plain words, then end your turn."
								: "Recorded. The course plan is now written from this check; it appears on the setup page in a few minutes. Say the result in plain words and that, then end your turn.",
						details: { ok: true },
					};
				}
				const notYet = (ctx.gate ?? probeGate)(record.messages, input);
				if (notYet) return { ok: false, error: notYet };
				// They chose a course: this session designs it, with everything the probe found.
				// Sending them to + Course would throw that away. Same model as + Course (app/api/chats/route.ts).
				if (input.assessment.target?.format === "course") {
					ctx.chatStore.markPlanner(ctx.chatId);
					const planner = ctx.plannerSettings?.();
					if (planner) ctx.chatStore.saveSettings(ctx.chatId, planner);
				}
				try {
					ctx.deliver(buildProbeHandoffSteer(ctx.chatId));
				} catch (err) {
					console.error(`[chat ${ctx.chatId}] probe handoff queueing failed:`, err);
					// The handoff is recoverable-by-design (the next client message
					// constructs the teacher off the transcript seam) — record the
					// assessment anyway; the wake is an optimization, not a gate.
				}
				// Context diet (owner, 2026-10-09): the assessment lives ONCE — as
				// this call's arguments. content is the fixed ack (the agent never
				// sees an echo); details = {ok:true} for the record/UI — the
				// probe-done card reads the call's input, which it always preferred.
				return {
					text: input.assessment.target?.format === "course" ? `${PROBE_DONE_ACK_TEXT} This session now designs their course, starting right after your closing sentence. Say so, and do not send them anywhere else.` : PROBE_DONE_ACK_TEXT,
					details: { ok: true },
				};
			}),
		},
	};
}

// ─── C08 + KNOW-CHECK: the course entry probe's selection ─────────────────

const level = Type.Union([Type.Literal("never"), Type.Literal("seen"), Type.Literal("can")]);
const creditSchema = Type.Object({
	unit: Type.String({ description: "The concept as the learner showed it: a unit id or name from probe_next, or any plain name (\"caches\", \"TLB / virtual memory\"). Names are matched to the course's units; \"A / B\" covers both. A name no unit clearly means is kept as an extra idea with the closest unit: nothing is lost, and `matched` / `kept` tell you what became of each." }),
	level: Type.Union([Type.Literal("recall"), Type.Literal("explain"), Type.Literal("apply")], { description: "recall: named it. explain: described how or why it works. apply: used it on a task." }),
	ok: Type.Boolean({ description: "true when what they said or did shows it at that level; false when it was missing or wrong." }),
	note: Type.Optional(Type.String({ description: "For a miss: what was missing or wrong, in a few words." })),
});
const probeNextSchema = Type.Object({
	credits: Type.Optional(Type.Array(creditSchema, { description: "What the last explanation or task showed: EVERY unit it covered (ok true), and the units it got wrong or missed (ok false)." })),
	claims: Type.Optional(Type.Array(Type.Object({
		unit: Type.String({ description: "The idea as the learner named it (a unit id or plain name). With `course`, an idea of that course, or the course's own name for the whole course." }),
		level: Type.Union([Type.Literal("new"), Type.Literal("recall"), Type.Literal("explain"), Type.Literal("apply")], { description: "What they SAID, in their words: new (new to me), recall (heard of it), explain (can explain it), apply (can use it)." }),
		course: Type.Optional(Type.String({ description: "Only when the claim is about ANOTHER of their courses (\"I passed matrix computations, only the error analysis is fuzzy\"): that course, as written in your context. It is kept on that course's ideas, never on this one's." })),
	}), { description: "Ideas the learner SAID they know, new to them or have only heard of, from their prose, in this course or another of theirs. Claims are kept as said and are never evidence; what they show goes in credits." })),
	answered: Type.Optional(Type.Object({ skill: Type.String(), correct: Type.Boolean(), itemId: Type.Optional(Type.String()) })),
	pick: Type.Optional(Type.String({ description: "A unit id the learner chose to explain themselves." })),
	selfReport: Type.Optional(Type.Record(Type.String(), level)),
	history: Type.Optional(Type.Object({
		status: Type.Union([Type.Literal("new"), Type.Literal("in-progress"), Type.Literal("failed")]),
		lastScore: Type.Optional(Type.Number()), examDate: Type.Optional(Type.String()), note: Type.Optional(Type.String()), seenExams: Type.Optional(Type.Array(Type.String())),
	})),
	goal: Type.Optional(Type.Object({
		grade: Type.Optional(Type.String()), interests: Type.Optional(Type.Array(Type.String())), attendsLectures: Type.Optional(Type.Boolean()),
		aloneAssignments: Type.Optional(Type.Array(Type.String())), weeklyHours: Type.Optional(Type.Number()), earlierAttempts: Type.Optional(Type.String()),
	})),
	decided: Type.Optional(Type.String({ description: "The check ends now, in a few words why: nothing new is worth asking (the rest would re-ask what they showed or said they do not know), or they asked you to stop. Report what the last answer showed in the same call. Never ask them whether to go on, stop or take a break: this is how the check ends itself." })),
	related: Type.Optional(Type.Array(Type.Object({
		unit: Type.String({ description: "A unit of this course (id or name)." }),
		item: Type.String({ description: "A level 1 or 2 item id from the ladder list (\"L1-3\")." }),
	}), { description: "Your judgement from the ladder list: this item truly covers this unit's idea. The check then takes the unit as that item's level (solid: not asked; familiar: one light question). Items a claim (level 3) cannot be related." })),
	budget: Type.Optional(Type.Integer()),
});
/** The scoped probe's own fields (the teacher's and the companion's probe_next): which course, which units, and the end by decision. */
const scopedFields = {
	course: Type.Optional(Type.String({ description: "The course, as written in your context, when this chat is in none." })),
	scope: Type.Optional(Type.Array(Type.String(), { description: "The units the next decision turns on, when they are not the material that comes next (ids or plain names). Leave out for what comes next." })),
	decided: Type.Optional(Type.String({ description: "Finding out ends now, in their words or yours: they said they know nothing of it, asked you to stop, changed the subject, or the decision is clear. Report what the last answer showed in the same call." })),
};
const probeNextScopedSchema = Type.Object({ ...probeNextSchema.properties, ...scopedFields });

/**
 * Did a question tool run for this unit since the last probe_next result? Its `strand` names the unit (the course check's
 * questions carry it), or the question's own words name it, so a pick the teacher passed over (it asked about something else)
 * is not an outcome.
 */
export function askedSinceProbe(messages: readonly LhMessage[], unitName: string, unitId?: string): boolean {
	const want = squash(unitName);
	if (!want && !unitId) return false;
	const list = messages as readonly { role?: string; toolName?: string; content?: unknown }[];
	let from = 0;
	list.forEach((m, i) => { if (m.role === "toolResult" && m.toolName === "probe_next") from = i + 1; });
	for (const m of list.slice(from)) {
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const b of m.content as { type?: string; name?: string; arguments?: unknown }[]) {
			if (b.type !== "toolCall" || !b.name || !ANSWER_TOOLS.has(b.name)) continue;
			const strand = (b.arguments as { strand?: unknown } | undefined)?.strand;
			if (typeof strand === "string" && strand.trim() && (strand.trim() === unitId || squash(strand) === want)) return true;
			if (want && ` ${squash(JSON.stringify(b.arguments ?? {}))} `.includes(` ${want} `)) return true;
		}
	}
	return false;
}

/**
 * The knowledge questions put to the learner in this chat and answered (a refused or dropped call is not one): what the course
 * check's budget counts, whatever unit each was on.
 */
export function questionsInCheck(messages: readonly LhMessage[]): number {
	return (messages as readonly { role?: string; toolName?: string; isError?: boolean }[]).filter((m) => m.role === "toolResult" && !!m.toolName && CHECK_TOOLS.has(m.toolName) && !m.isError).length;
}

/**
 * The unit each answered question was actually on, in order: the strand its call carried, or, for a question with none (older
 * transcripts, a tutor that asked its own choice), the first credit of the probe_next report that followed its answer. The
 * report being made now (`current`) closes the last one. Mobile Robotics, 13 Nov: question 7 went to path tracking off-strand,
 * its credits carried no `asked`, and at question ~19 probe_next chose follow-the-carrot again ("hasnt it asked almost the
 * same question already").
 */
export function questionUnits(messages: readonly LhMessage[], current?: readonly { unit: string; level: "recall" | "explain" | "apply" }[]): { unit: string; level: "recall" | "explain" | "apply" }[] {
	const out: { unit: string; level: "recall" | "explain" | "apply" }[] = [];
	const calls = new Map<string, string | undefined>();
	let open: { strand?: string } | undefined;
	const close = (credits: readonly { unit?: unknown; level?: unknown }[] | undefined) => {
		if (!open) return;
		const strand = open.strand?.trim();
		const first = credits?.find((c) => typeof c.unit === "string" && c.unit.trim());
		const unit = strand && strand.toLowerCase() !== OVERVIEW_STRAND ? strand : strand ? undefined : (first?.unit as string | undefined);
		if (unit) {
			const on = credits?.find((c) => c.unit === unit) ?? (strand ? undefined : first);
			out.push({ unit, level: on?.level === "apply" ? "apply" : "explain" });
		}
		open = undefined;
	};
	for (const m of messages as readonly { role?: string; toolName?: string; toolCallId?: string; isError?: boolean; content?: unknown }[]) {
		if (m.role === "assistant" && Array.isArray(m.content)) {
			for (const b of m.content as { type?: string; id?: string; name?: string; arguments?: { strand?: unknown; credits?: { unit?: unknown; level?: unknown }[] } }[]) {
				if (b.type !== "toolCall" || !b.name) continue;
				if (CHECK_TOOLS.has(b.name) && b.id) calls.set(b.id, typeof b.arguments?.strand === "string" ? b.arguments.strand : undefined);
				if (b.name === "probe_next") close(Array.isArray(b.arguments?.credits) ? b.arguments!.credits : undefined);
			}
		} else if (m.role === "toolResult" && m.toolName && CHECK_TOOLS.has(m.toolName) && !m.isError && m.toolCallId && calls.has(m.toolCallId)) {
			const strand = calls.get(m.toolCallId);
			open = strand ? { strand } : {};
		}
	}
	if (current) close(current);
	return out;
}

/**
 * Why a course-check question may not be asked as it is, or null. The strand is the code's pick (probe_next's `strand`, kept as
 * the assessment's pending question; a learner's pick goes through probe_next first): the tutor asking its own choice instead was
 * the "jumping around" of the Mobile Robotics check (13 Nov: probe_next said the laser scanner three times and the questions went
 * to path tracking and ROS). The one opening big-picture question, before any other, is "overview".
 */
export function strandRefusal(input: { strand?: string; pending?: { unit: string; name: string }; done?: boolean; asked: number }): string | null {
	const strand = input.strand?.trim() ?? "";
	if (strand.toLowerCase() === OVERVIEW_STRAND) return input.asked === 0 ? null : `Not asked: "${OVERVIEW_STRAND}" is only the opening question, and the check is past it. ${input.pending && !input.done ? `Ask the strand probe_next chose: ${input.pending.name}, with strand "${input.pending.unit}".` : "Call probe_next for the next strand."}`;
	if (input.done) return "Not asked: probe_next said stop, so the check asks nothing more. Conclude with probe_done.";
	if (!input.pending) return input.asked === 0 ? `Not asked: no strand yet. For the opening big-picture question set strand "${OVERVIEW_STRAND}"; after it, probe_next chooses each strand.` : "Not asked: no strand is chosen. Report the last answer with probe_next and ask the strand it gives you.";
	const { unit, name } = input.pending;
	if (strand === unit || squash(strand) === squash(name)) return null;
	return `Not asked: ${strand ? `this question is on "${strand}", but` : "set strand:"} probe_next chose ${name}. Ask about that, with strand "${unit}", tied to the answer before. If the learner chose to explain something else, pass it to probe_next as pick first. If you already said something to them this turn, do not say it again; only ask.`;
}

/**
 * The course check's quizzing tool, kept on the strand probe_next chose: a question on another unit is refused once per turn with
 * the strand to ask (and goes through if asked again, so a wrong guard never locks the check).
 */
export function withStrandGuard<T extends AgentTool<any>>(tool: T, ctx: { folder: string; messages: () => readonly LhMessage[]; sessions?: () => readonly ConceptSession[] }): T {
	const execute = tool.execute;
	let refused = false;
	return {
		...tool,
		execute: async (...args: Parameters<typeof execute>) => {
			if (!refused) {
				const a = readAssessment(ctx.folder);
				const pending = a?.pending ? { unit: a.pending.unit, name: courseUnits(ctx.folder, ctx.sessions?.() ?? []).info.get(a.pending.unit)?.name ?? a.pending.unit } : undefined;
				const problem = strandRefusal({ strand: (args[1] as { strand?: string } | undefined)?.strand, ...(pending ? { pending } : {}), done: a?.done === true && !a.pending, asked: questionsInCheck(ctx.messages()) });
				if (problem) { refused = true; return invalidInputResult(tool.name, [problem]) as never; }
			}
			return execute(...args);
		},
	} as T;
}

/**
 * Why ask_user_question may not be put to the learner in a course check, or null. It is for facts about them (the sitting, the
 * grade, the exam date), asked once before the check has them; once probe_next has run with their history, the check decides its
 * own course and end. Mobile Robotics, 13 Nov: "How do you want to handle the last few questions?" with Stop / One more / Take a
 * break, twice ("it is seriously asking me? ... it is its job to probe").
 */
export function checkAskRefusal(input: { probed: boolean; history: boolean }): string | null {
	if (!input.probed || !input.history) return null;
	return "Not asked: the check decides its own course and its end; never ask them whether to go on, stop or take a break, or what to ask next. Ask the strand probe_next gives you with the quizzing tool. When nothing new is worth asking (the rest would re-ask what they showed or said they do not know), or they asked to stop, report the last answer to probe_next with decided, then conclude with probe_done.";
}

/** ask_user_question in a course check: refused once per turn after the facts are in (checkAskRefusal); asked again, it goes through. */
export function withCheckAskGuard<T extends AgentTool<any>>(tool: T, ctx: { folder: string; messages: () => readonly LhMessage[] }): T {
	const execute = tool.execute;
	let refused = false;
	return {
		...tool,
		execute: async (...args: Parameters<typeof execute>) => {
			if (!refused) {
				const probed = (ctx.messages() as readonly { role?: string; toolName?: string }[]).some((m) => m.role === "toolResult" && m.toolName === "probe_next");
				const problem = checkAskRefusal({ probed, history: Boolean(readAssessment(ctx.folder)?.history) });
				if (problem) { refused = true; return invalidInputResult(tool.name, [problem]) as never; }
			}
			return execute(...args);
		},
	} as T;
}

/** Short stable digest of a text, so the block is sent again only when it changed. */
const digestOf = (text: string) => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

/**
 * The trust ladder for this call: built fresh (no cache of ours, nothing kept per chat), and its text handed over when it is new to
 * this conversation, i.e. the first call, or after any course's material, result, notes or graph changed it. Never throws.
 */
export async function ladderSend(ctx: { messages?: () => readonly LhMessage[]; ladder?: (slug: string) => Promise<LadderRead> }, folder: string): Promise<{ read?: LadderRead; ladder?: string; ladderDigest?: string }> {
	if (!ctx.ladder) return {};
	let read: LadderRead;
	try { read = await ctx.ladder(folder); } catch { return {}; }
	if (!read.block) return { read };
	// Only what changed outside this check resends the block: its own answers move this course's lines and the decaying
	// percentages every call, and those reach the prober as `known` (13 Nov: a 6-7k token block resent with every question).
	const digest = digestOf(read.outside ?? read.block);
	const list = (ctx.messages?.() ?? []) as readonly { role?: string; toolName?: string; content?: unknown }[];
	const last = [...list].reverse().find((m) => m.role === "toolResult" && m.toolName === "probe_next");
	const prior = Array.isArray(last?.content) ? (last!.content as { text?: string }[]).map((p) => p.text ?? "").join(" ").match(/"ladderDigest"\s*:\s*"([^"]+)"/)?.[1] : undefined;
	return prior === digest ? { read, ladderDigest: digest } : { read, ladder: read.block, ladderDigest: digest };
}
/**
 * The claims of one probe_next call, split: those about this course go to the check; those about another of their courses are
 * written on that course's ideas now (store/know-check.ts recordCourseClaims). What became of each is said back, and a course no
 * folder matches is refused with the course names, so the model can resend just those.
 */
export function otherCourseClaims(folder: string, claims: readonly { unit: string; level: "new" | "recall" | "explain" | "apply"; course?: string }[], sessions: readonly ConceptSession[] = []): { here: { unit: string; level: "new" | "recall" | "explain" | "apply" }[]; elsewhere: { keptElsewhere?: string[]; claimsRefused?: string[]; claimsRefusedNote?: string } } {
	const here: { unit: string; level: "new" | "recall" | "explain" | "apply" }[] = [];
	const byCourse = new Map<string, { unit: string; level: "new" | "recall" | "explain" | "apply" }[]>();
	const refused: string[] = [];
	for (const c of claims) {
		const claim = { unit: c.unit, level: c.level };
		if (!c.course?.trim()) { here.push(claim); continue; }
		const f = findCourseFolder(c.course);
		if (!f) { refused.push(`${c.unit} (${c.course})`); continue; }
		if (f.slug === folder) { here.push(claim); continue; }
		byCourse.set(f.slug, [...(byCourse.get(f.slug) ?? []), claim]);
	}
	const kept: string[] = [];
	for (const [slug, list] of byCourse) {
		const r = recordCourseClaims(slug, list, sessions);
		const title = getFolder(slug)?.title ?? slug;
		const extra = new Set(r.extras.map((e) => e.name));
		const onUnits = list.map((c) => c.unit).filter((u) => !extra.has(u));
		// A name none of its ideas means: the course's ideas are listed, so a claim meant for some of them can be resent by their names.
		const ideas = extra.size ? courseUnits(slug, sessions).units.map((u) => u.name) : [];
		kept.push(`${title}: ${onUnits.length ? onUnits.join(", ") : "nothing matched its ideas"}${r.whole ? " (the course's own name: every idea of it)" : ""}${extra.size ? `; kept as ideas of their own: ${[...extra].join(", ")}. Its ideas are: ${ideas.slice(0, 40).join("; ")}${ideas.length > 40 ? "; and more" : ""}. If they meant some of these, resend the claim with those names` : ""}`);
	}
	const courses = listFolders().filter(isCourseFolder).map((f) => f.title).join("; ");
	return {
		here,
		elsewhere: {
			...(kept.length ? { keptElsewhere: kept } : {}),
			...(refused.length ? { claimsRefused: refused, claimsRefusedNote: `No course matches these, so they were NOT kept. Their courses: ${courses}. Resend just these claims with one of those names as course.` } : {}),
		},
	};
}

/** What the learner model gives probe_next (server/learner-model.ts ladder): the labelled items (connected to the units in code; `key` is what a stored judgement keeps) and the block that shows them. */
export interface LadderRead { items: (LadderItem & { key?: string })[]; block: string; /** The block's part from outside this course's check, normalized (no live percentages): what decides a resend. Absent: the whole block. */ outside?: string }

const examDir = (folder: string) => path.join(PATHS.data, "exams", folder);
function readJson<T>(file: string): T | null {
	try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return null; }
}

/**
 * probe_next: what the learner is asked next in "What do you already know?" (the course entry probe). The code picks the
 * question (by information gain over the units; prerequisites of what they already showed are not asked again) and
 * decides when to stop; the model asks it, grades what they say, and reports back what it showed through `credits`:
 * every unit an explanation covered, not only the one asked. Units are the skill map's skills, else the course's concepts.
 * Every call saves the assessment (learner/assessments/<slug>.json) and writes the ledger, so the probe resumes where it left off.
 */
export function probeNextTool(ctx: { folder?: string; /** A scoped probe (the teacher's, the companion's): the material that comes next, as unit ids or names. Present: no budget, the stop is by decision, the course check is left as it is. */ scope?: (folder: string) => string[]; /** The finding-out ended (stop or `decided`): the plan for what comes next is fitted to it. */ onDecision?: (folder: string) => void; /** A course named by the model, in a chat that is in none. */ resolveCourse?: (name: string) => string | undefined; sessions?: () => readonly ConceptSession[]; messages?: () => readonly LhMessage[]; /** The learner model's ladder (server/learner-model.ts); read on every call, so material added meanwhile shows. */ ladder?: (slug: string) => Promise<LadderRead>; /** Stores the accepted `related` judgements once, as links every course and lesson reads. */ keepRelated?: (slug: string, items: LadderRead["items"], related: readonly { unit: string; item: string }[]) => Promise<unknown>; examDate?: (slug: string, date: string) => Promise<unknown> }): Record<string, AgentTool<any>> {
	const scopedMode = ctx.scope !== undefined;
	const schema = scopedMode ? probeNextScopedSchema : probeNextSchema;
	return {
		probe_next: {
			name: "probe_next",
			label: "probe_next",
			description: scopedMode
				? "Find out what the next decision turns on (where a plan starts, how to pitch a step), when the facts' Evidence line does not settle it. Report what the last answer showed (credits: every unit it covered, with the level shown, and the units it missed; claims for what they only said) and get the unit worth asking next among what comes next, with its kind (explain: they say it in their own words; apply: one short task using it). Solid units are never offered. Ask it as part of the conversation, never as a test. It stops when the decision is clear; pass decided when it ends sooner (they know nothing of it, they asked you to stop, they moved on). On a stop the plan for what comes next is fitted to what they showed."
				: "Course entry probe, \"What do you already know?\": report what the last explanation or task showed (credits: every unit it covered, with the level shown, and the units it missed) and get the next question: a unit to have them explain aloud or, for a unit they explained, one short task using it; or the stop signal with the result in words. " +
					"The first call carries what the learner told you (history: new, in-progress or failed, goal). You never choose the unit yourself; when the learner names one to explain, pass it as pick. When it says stop, conclude with probe_done.",
			parameters: schema,
			execute: serverExecute("probe_next", schema, async (raw) => {
				const input = raw as typeof raw & { course?: string; scope?: string[]; decided?: string };
				const folder = ctx.folder ?? (input.course ? ctx.resolveCourse?.(input.course) : undefined);
				if (!folder) return { ok: false, stop: true, reason: "no-course", note: input.course ? `No course matches "${input.course}".` : "This chat is in no course, so there is nothing to choose from: name the course (course), or find out inside the work." };
				// Relay "exam-dates": a sitting the learner names here (a re-exam) goes into StudyFlow, which owns dates.
				if (input.history?.examDate && /^\d{4}-\d{2}-\d{2}$/.test(input.history.examDate)) void ctx.examDate?.(folder, input.history.examDate).catch(() => undefined);
				const sessions = ctx.sessions?.() ?? [];
				const sent = await ladderSend(ctx, folder);
				const others = { ...(sent.ladder ? { ladder: sent.ladder } : {}), ...(sent.ladderDigest ? { ladderDigest: sent.ladderDigest } : {}) };
				const probe = courseUnits(folder, sessions);
				if (!probe.units.length) return { ok: true, stop: true, reason: "no-units", ...others, note: scopedMode ? "This course has no skill map and no concepts yet, so there is nothing to choose from: find out inside the work." : "This course has no skill map and no concepts yet, so there is nothing to choose from. Find the strands of the course yourself from what it is and what they say, bracket each with the quizzing tool, then conclude with probe_done." };
				const scope = scopedMode ? (input.scope?.length ? input.scope : ctx.scope!(folder)) : undefined;
				// A claim about another of their courses is kept on that course's ideas (said, never shown), never matched to this one's.
				const { here: claimsHere, elsewhere: claimsElsewhere } = otherCourseClaims(folder, input.claims ?? [], sessions);
				const step = knowCheckStep(folder, sessions, {
					...(input.credits ? { credits: input.credits } : {}),
					...(claimsHere.length ? { claims: claimsHere } : {}),
					...(input.answered ? { answered: input.answered } : {}),
					...(input.pick ? { pick: input.pick } : {}),
					...(input.selfReport ? { selfReport: input.selfReport } : {}),
					...(input.history ? { history: input.history } : {}),
					...(input.goal ? { goal: input.goal } : {}),
					...(input.budget ? { budget: input.budget } : {}),
					...(scope ? { scope } : {}),
					...(sent.read?.items.length ? { ladder: sent.read.items } : {}),
					...(input.related ? { related: input.related } : {}),
					...(ctx.messages ? { pendingAsked: (name: string, unit: string) => askedSinceProbe(ctx.messages!(), name, unit) } : {}),
					// The course check's budget counts every knowledge question asked in its chat (a scoped probe has none).
					...(ctx.messages && !scopedMode ? { questions: questionsInCheck(ctx.messages()), askedOn: questionUnits(ctx.messages(), input.credits ?? []) } : {}),
					...(!scopedMode && input.decided?.trim() ? { decided: true } : {}),
				});
				// The prober's judgements that were accepted (the check took the unit at that item's level) are kept for every course and lesson.
				if (input.related?.length && sent.read?.items.length && ctx.keepRelated) {
					const accepted = input.related.filter((r) => { const u = step.cu.units.find((x) => x.id === r.unit || x.name.toLowerCase() === r.unit.trim().toLowerCase()); return u && step.priors[u.id]?.by === "model"; }).map((r) => ({ unit: step.cu.units.find((x) => x.id === r.unit || x.name.toLowerCase() === r.unit.trim().toLowerCase())!.id, item: r.item }));
					if (accepted.length) void ctx.keepRelated(folder, sent.read.items, accepted).catch(() => undefined);
				}
				const { question, baseline, summary, asked } = step;
				// A name the exact resolver missed was matched by similarity or kept as an extra: nothing is dropped. Only a pick or an answered unit can fail.
				const nameOf = (id: string) => step.cu.info.get(id)?.name ?? id;
				const saw = {
					...(step.resolved.length ? { matched: step.resolved.map((r) => `${r.name} -> ${nameOf(r.unit)}`) } : {}),
					...(step.extras.length ? { kept: step.extras.map((e) => `${e.name}${e.parent ? ` (with ${nameOf(e.parent)})` : ""}`), keptNote: "These named no unit of the course and were recorded as extra ideas, kept with the closest unit. Nothing to resend." } : {}),
				};
				const known = priorsLine(step.priors, nameOf);
				const unresolved = {
					...saw,
					...claimsElsewhere,
					...(known ? { known } : {}),
					...(step.refused.length ? { relatedRefused: step.refused } : {}),
					...(step.unknown.length ? { unresolved: step.unknown, unresolvedNote: "These names matched no unit and were NOT recorded. Report just these again in your next probe_next call, using the closest units' names or ids." } : {}),
				};
				// A scoped probe ends by decision: nothing in scope is worth asking, or they ended it. The plan for what comes next is fitted to it.
				if (scopedMode && (question.stop || input.decided?.trim())) {
					try { ctx.onDecision?.(folder); } catch { /* the lesson goes on; the plan stays as it is */ }
					return { stop: true, reason: input.decided?.trim() ? "decided" : question.stop ? question.reason : "decided", ...others, summary: summary.text, held: summary.held, shaky: summary.shaky, fresh: summary.fresh, next: "Finding out is over: teach from where this leaves them, at the lowest place it supports, and learn the rest inside the work. Say nothing about a check or a score. The plan for what comes next is being fitted to this; until it lands, teach the first hard part at the level they showed.", ...unresolved };
				}
				// The map is exact enough (or the budget is spent): the prober concludes with probe_done, which hands the result to setup.
				if (question.stop) return { stop: true, reason: question.reason, ...others, baseline, asked, summary: summary.text, held: summary.held, shaky: summary.shaky, fresh: summary.fresh, next: "Conclude now with probe_done: one strand per area you bracketed (floor, ceiling, misconceptions, what to build from, their own words as evidence). Then say the result in plain words from this summary.", ...unresolved };

				// For a task: an old exam question on this unit, unseen, when one exists.
				const bank = readJson<ExamBank>(path.join(examDir(folder), "bank.json"));
				const seenDates = new Set(step.assessment.history?.seenExams ?? []);
				const items: ProbeItem[] = [];
				for (const e of bank?.exams ?? []) for (const i of e.items) if ((i.skills ?? []).includes(question.unit)) items.push({ id: i.id, points: i.points, text: i.text, type: i.type, seen: !!e.date && seenDates.has(e.date) });
				const item = question.kind === "apply" ? items.filter((i) => !i.seen).sort((x, y) => y.points - x.points)[0] : undefined;
				const info = step.cu.info.get(question.unit);
				return {
					stop: false, ...others, kind: question.kind, skill: question.unit, ...(scopedMode ? {} : { strand: question.unit }), name: info?.name ?? question.unit, description: info?.description ?? "", gain: Number(question.gain.toFixed(3)),
					...(item ? { item: { id: item.id, points: item.points, text: item.text, ...(item.type ? { type: item.type } : {}) } } : {}),
					asked, ...(scopedMode ? {} : { budget: input.budget ?? DEFAULT_BUDGET }), ...unresolved,
				};
			}),
		},
	};
}
