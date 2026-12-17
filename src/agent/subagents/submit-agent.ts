/**
 * runSubmitAgent — the shared single-submit agent seam (moved verbatim from
 * extraction.ts): one TypeBox-validated submit
 * call is the whole deliverable (a pi agent purely so the model can retry a
 * schema-invalid call). The submitted value is captured from the execute
 * seam, which only fires on a schema-valid call — the ??-fill (the old zod
 * defaults) applies at the capture.
 */

import type { Usage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import type { ModelRole } from "../../../config.ts";
import type { PiEngine } from "../models.ts";
import { CUT_OFF_MESSAGE, runSubagent } from "./pi-run.ts";
import { healToolRecord } from "../tools/heal.ts";
import { healEncodedArguments } from "../../core/argument-heal.ts";

// ── the weak-model string-heal (owner, 2026-09-28; moved here from
// extraction.ts with the digest-aware redesign, 2026-09-30 — the heal
// is wire-format medicine shared by every submit agent) ──
//
// OpenRouter log evidence: weak models under a big submit payload often
// emit a whole array as ONE JSON-STRING instead of a native array
// ("propositions.0: must be object"). pi-agent-core runs
// `prepareArguments` BEFORE TypeBox validation — the sanctioned shim
// point (same doctrine as restoreMathEscapes at the display seam: heal
// weak-model wire behavior, don't punish it with a retry). Best-effort:
// heal only a string that parses to an array; anything else passes
// through untouched and fails validation exactly as before.
export function healStringifiedArrays(raw: unknown): unknown {
	if (typeof raw !== "object" || raw === null) return raw;
	const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
	for (const key of ["propositions", "chains"]) {
		const v = out[key];
		if (typeof v !== "string" || v.trim().length === 0) continue;
		try {
			const parsed: unknown = JSON.parse(v);
			if (Array.isArray(parsed)) out[key] = parsed;
		} catch {
			// not a clean stringify (e.g. truncated) — leave for validation
		}
	}
	return out;
}

/** One list of problems as a comparable key: line by line, trimmed, lower case, spaces collapsed, sorted, duplicates gone. */
export const problemsKey = (problems: string | readonly string[]): string =>
	[...new Set((typeof problems === "string" ? problems.split("\n") : problems).map((p) => p.trim().replace(/^-\s*/, "").replace(/\s+/g, " ").toLowerCase()).filter(Boolean))].sort().join("\n");
/** Two lists of problems say the same thing (see problemsKey). */
export const sameProblems = (a: string | readonly string[], b: string | readonly string[]): boolean => problemsKey(a) === problemsKey(b);

/** A correction that changed nothing: the checks found exactly the problems they found the time before, so it is stopped at once
 *  instead of paying for more rounds (13 Nov: a plan sent back three times with the same coverage problem, 54 calls). Callers
 *  must not retry a run that ended this way. */
export class RepeatedProblemsError extends Error {
	constructor(message: string, readonly problems: string) { super(message); this.name = "RepeatedProblemsError"; }
}
export const REPEATED_PROBLEMS_MESSAGE = "The checks found the same problems again after a correction, so it was stopped instead of trying again.";

export async function runSubmitAgent<T>(opts: {
	role: ModelRole;
	toolName: string;
	toolDescription: string;
	parameters: TSchema;
	/** Weak-model tolerance: the old zod `.default()`s, applied to the
	 *  schema-valid raw input at the submit seam. */
	fill: (input: any) => T;
	systemPrompt: string;
	prompt: string;
	engine: PiEngine | undefined;
	signal: AbortSignal | undefined;
	onStep: (usage: Usage, model: string, step: number, finishReason: string, tools: string) => void;
	neverSubmitted: string;
	/** Extra tools beside the submit call (the auditor's graph-exploration
	 *  set, 2026-09-27): a small agentic loop instead of a bare retry. */
	extraTools?: Record<string, AgentTool<any>>;
	/** Turn budget for the loop (default 4 = retry-only; the auditor runs
	 *  an exploration loop instead — 16). */
	maxTurns?: number | (() => number);
	/** A run delivered in parts (the course plan): the submit tool above is the first part, `extraTools` carry the rest, and
	 *  the run is over when this says so, not at the first accepted submit. */
	done?: () => boolean;
	/** See SubagentRunOptions: the wall-time cap of one model turn, its proof-of-life tick, and the smaller ask after a cut-off turn. */
	turnMaxMs?: number;
	onTurnTick?: (elapsedMs: number) => void;
	turnTickMs?: number;
	lengthNote?: string;
	/** Replaces the default "submit now" note (the default names `toolName`). */
	budgetNote?: { turnsLeft: number; text: string | (() => string | undefined) };
	/** Said to the model when it answers without a tool call before `done`: see SubagentRunOptions.nudge. */
	nudge?: () => string | undefined;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
	/** Weak-model argument heal at pi's prepareArguments seam (runs BEFORE
	 *  TypeBox validation — the sanctioned shim point). Identity by
	 *  default; extraction wires healStringifiedArrays here. */
	prepareArguments?: (args: unknown) => unknown;
	/** Semantic validation at the submit seam: the value is schema-valid
	 *  but may violate a PIPELINE law (coverage, echo-equality). Returning
	 *  a problem string yields an isError result (invalidInputResult) →
	 *  the model retries within maxTurns. null = accept. */
	validate?: (value: T) => string | null;
	/** What the model is told when its submit is accepted (default: its own value echoed back). */
	accepted?: (value: T) => string;
	/** A cheaper way to fix a submit that `validate` sent back: a second tool that takes only the changes. `apply` gets its input and the
	 *  value last submitted (or last repaired) and returns the repaired value, or a problem string for the model. The repaired value goes
	 *  through `validate` exactly like a submit, so every attempt counted there is counted here too. */
	repair?: { toolName: string; toolDescription: string; parameters: TSchema; apply: (input: any, previous: T) => T | string };
}): Promise<T> {
	let submitted: T | undefined;
	let latest: T | undefined; // the last value that reached validate, accepted or not: what a repair builds on
	// What the model did last, so a run that never submits says why (turns used up, output cut off, a refused call).
	const turnCap = () => (typeof opts.maxTurns === "function" ? opts.maxTurns() : opts.maxTurns ?? 4);
	let last = { step: 0, stop: "", tools: "", size: "" };
	// Repeat stop: a submit the checks send back with exactly the problems of the one before ends the run (no further turn).
	let lastRejected: string | undefined;
	let repeated: string | undefined;
	const judge = (value: T): string | null => {
		const problem = opts.validate?.(value) ?? null;
		if (problem === null) { lastRejected = undefined; return null; }
		if (lastRejected !== undefined && sameProblems(lastRejected, problem)) repeated = problem;
		lastRejected = problem;
		return problem;
	};
	const result = await runSubagent(
		[
			// healToolRecord (owner, 2026-10-09): the standard argument heal
		// over the extra tools (the auditor's graph set) — same as every
		// registry.
		...(opts.extraTools ? Object.values(healToolRecord(opts.extraTools)) : []),
			{
				name: opts.toolName,
				label: opts.toolName,
				description: opts.toolDescription,
				parameters: opts.parameters,
				prepareArguments: (args) =>
					// The standard heal composes AFTER the caller's shim (the
					// whitehead generalization, 2026-10-09) — extraction's
					// healStringifiedArrays stays the inner pass.
					healEncodedArguments(
						opts.prepareArguments ? opts.prepareArguments(args) : args,
						opts.parameters,
					) as never,
				execute: async (_toolCallId, input) => {
					const value = opts.fill(input);
					latest = value;
					const problem = judge(value);
					if (problem) return invalidInputResult(opts.toolName, [problem]);
					submitted = value;
					return opts.accepted ? { content: [{ type: "text" as const, text: opts.accepted(value) }], details: null } : toToolResult(submitted);
				},
			} satisfies AgentTool<any>,
			...(opts.repair ? [{
				name: opts.repair.toolName,
				label: opts.repair.toolName,
				description: opts.repair.toolDescription,
				parameters: opts.repair.parameters,
				prepareArguments: (args: unknown) => healEncodedArguments(args, opts.repair!.parameters) as never,
				execute: async (_toolCallId: string, input: unknown) => {
					if (latest === undefined) return invalidInputResult(opts.repair!.toolName, [`There is nothing to repair yet: call ${opts.toolName} first.`]);
					const fixed = opts.repair!.apply(input, latest);
					if (typeof fixed === "string") return invalidInputResult(opts.repair!.toolName, [fixed]);
					latest = fixed;
					const problem = judge(fixed);
					if (problem) return invalidInputResult(opts.repair!.toolName, [problem]);
					submitted = fixed;
					return opts.accepted ? { content: [{ type: "text" as const, text: opts.accepted(fixed) }], details: null } : toToolResult(fixed);
				},
			} satisfies AgentTool<any>] : []),
		],
		{
			role: opts.role,
			engine: opts.engine,
			systemPrompt: opts.systemPrompt,
			prompt: opts.prompt,
			maxTurns: opts.maxTurns ?? 4,
			...(opts.nudge ? { nudge: opts.nudge } : {}),
			// An agent with reading tools can read until its turns run out and never deliver (the course plan, 7 Nov:
			// 21 turns paging through a 387 KB compendium). Three turns before the end it is told to submit.
			...(opts.budgetNote ? { budgetNote: opts.budgetNote } : opts.extraTools && turnCap() > 6
				? { budgetNote: { turnsLeft: 3, text: `Three turns are left. Stop reading and call ${opts.toolName} now with what you have; say in the submission what you could not check.` } }
				: {}),
			...(opts.turnMaxMs ? { turnMaxMs: opts.turnMaxMs } : {}),
			...(opts.onTurnTick ? { onTurnTick: opts.onTurnTick } : {}),
			...(opts.turnTickMs ? { turnTickMs: opts.turnTickMs } : {}),
			...(opts.lengthNote ? { lengthNote: opts.lengthNote } : {}),
			abortSignal: opts.signal,
			chatId: opts.chatId,
			onAssistantMessage: (message, step) => {
				last = { step, stop: String(message.stopReason), tools: message.content.filter((c) => c.type === "toolCall").map((c) => (c as { name: string }).name).join(", ") || "(none)",
					size: `${message.usage.output} output tokens; ` + message.content.map((c) => `${c.type} ${JSON.stringify(c).length} chars`).join(", ") };
				opts.onStep(
					message.usage,
					// Provider-qualified stamp (model slots wave, 2026-09-20):
					// pi reports the bare id; usage stamps carry provider:id to
					// match the price table's uniform keys.
					`${message.provider}:${message.model}`,
					step,
					message.stopReason,
					last.tools,
				);
			},
			shouldStop: (_message, toolResults) => repeated !== undefined || (opts.done ? opts.done() : toolResults.some((r) => r.toolName === opts.toolName && !r.isError)),
		},
	);
	void result;
	if (repeated !== undefined && (!submitted || (opts.done && !opts.done()))) throw new RepeatedProblemsError(`${REPEATED_PROBLEMS_MESSAGE}\n${repeated}`, repeated);
	if ((!submitted || (opts.done && !opts.done())) && last.stop === "length") throw new Error(`${CUT_OFF_MESSAGE} (after ${last.step} turns; ${last.size})`);
	if (!submitted || (opts.done && !opts.done())) throw new Error(`${opts.neverSubmitted} (after ${last.step} model calls, budget ${turnCap()} turns, calls replayed by the provider not counted; last stop: ${last.stop || "none"}, last tools: ${last.tools || "none"}; last reply: ${last.size || "none"})`);
	return submitted;
}
