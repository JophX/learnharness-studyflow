import { Agent, type AgentEvent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { APP_IDENTITY, piEngineFor, type PiEngine } from "../models.ts";
import { releaseSession } from "../claude-code/live-processes.ts";
import { usageWasAdmitted } from "../subscription-request-cycle.ts";
import { providerEventObserver } from "../provider-events.ts";
import { backgroundCaptureStream, createBackgroundCapture } from "../background-capture.ts";
import type { ModelRole } from "../../../config.ts";
import { runAsBackgroundLlm } from "../llm-proc-gate.ts";

/**
 * The shared sub-agent runner (docs/archive/pi-engine-swap.md §6): one helper every
 * background agent (researcher, demo-builder, visual-maker, extractor,
 * auditor) runs on — a stateless pi Agent built per call, driven to
 * completion, with the seams the job runner and the money channel need.
 *
 * Error semantics mirror the old ToolLoopAgent.generate: provider/loop
 * failures THROW (pi encodes them in the stream; this helper surfaces
 * them), and an abort throws an AbortError so every existing
 * `signal.aborted` early-return keeps working unchanged.
 */

export interface SubagentRunOptions {
	/** The role whose engine (model + thinking level) this run uses. */
	role: ModelRole;
	/** Test seam: a scripted engine replaces the role's production one. */
	engine?: PiEngine;
	systemPrompt: string;
	/** Initial transcript (continuation semantics: ends user / toolResult). */
	messages?: AgentMessage[];
	/** Fresh-run prompt text (mutually exclusive with a continuation). */
	prompt?: string;
	/** Max model calls (the old stepCountIs safety net). */
	maxTurns: number | (() => number);
	/** Abort mid-model-call (the real-kill semantics). */
	abortSignal?: AbortSignal;
	/** Money channel: one call per model request. */
	onUsage?: (usage: Usage) => void;
	/** Activity line per tool execution (job record progress). */
	onToolStart?: (toolName: string, args: unknown) => void;
	/** Per completed assistant message (extraction's step log). */
	onAssistantMessage?: (message: AssistantMessage, step: number) => void;
	/** Said to the model once, after the turn that leaves `turnsLeft` turns (a reading agent is told to deliver before its budget ends). */
	budgetNote?: { turnsLeft: number; text: string | (() => string | undefined) };
	/** Asked after a turn in which the model called no tool and nothing stopped the run: a text means "not finished", and is said to the model, which then goes on. */
	nudge?: () => string | undefined;
	/** A model turn that streams longer than this is ended (the process is killed) and the run fails with TURN_TOO_LONG_MESSAGE: a turn that keeps streaming but never finishes is never "silent", so no silence watchdog sees it. */
	turnMaxMs?: number;
	/** While a model turn is streaming, every `turnTickMs` (default 15 s): how long this turn has been going. Proof of life for the caller (progress note, heartbeat). */
	onTurnTick?: (elapsedMs: number) => void;
	turnTickMs?: number;
	/** Said to the model once when its turn was cut off by the output limit, before it goes on with a smaller ask; a second cut-off (or none given) ends the run. */
	lengthNote?: string;
	/** Extra stop rule (extractor: stop after a clean submit). */
	shouldStop?: (message: AssistantMessage, toolResults: ToolResultMessage[]) => boolean;
	/** Debug: when set AND LH_PROVIDER_EVENTS=1, raw provider stream
	 *  events append to data/debug/provider-events/<chatId>.jsonl (context
	 *  "job:<role>"). Absent or env-off → no observer.
	 *  Also identifies the source in opt-in LH_BACKGROUND_CAPTURE captures. */
	chatId?: string;
}

export interface SubagentRunResult {
	/** The messages this run added (assistant + tool results). */
	newMessages: AgentMessage[];
	/** The final assistant text (the deliverable). */
	text: string;
}

/**
 * A pi turn that is only the replay of a tool call the model already wrote. The Claude CLI writes several tool calls in
 * one generation and the harness runs them one per pi turn: the later turns carry stopReason toolUse and no usage at all,
 * because nothing was generated or billed. They are not model work and never spend a turn of the budget.
 */
export function isReplayTurn(message: { stopReason?: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } }): boolean {
	const u = message.usage;
	return message.stopReason === "toolUse" && !!u && !u.input && !u.output && !u.cacheRead && !u.cacheWrite;
}

/** Turns of any kind (replays included) a run may take before it ends regardless: replays are free but not unbounded. */
const REPLAY_TURN_FACTOR = 5;

export const TURN_TOO_LONG_MESSAGE = "Writing took too long and was stopped.";
export const CUT_OFF_MESSAGE = "The answer grew too long and was cut off.";

export function subagentEngine(role: ModelRole, override?: PiEngine): PiEngine {
	// BYOK (owner, 2026-09-22): no factory pins — the override is the only
	// real path (the runner injects settings-resolved engines); a missed
	// injection hits the honest thrower in models.ts instead of a guess.
	return override ?? piEngineFor(role);
}

export function runSubagent(tools: AgentTool<any, any>[], opts: SubagentRunOptions): Promise<SubagentRunResult> {
	// Every background agent runs here: its claude process takes a permit of the process cap (agent/llm-proc-gate.ts; off unless LH_MAX_BG_LLM_PROCS is set).
	return runAsBackgroundLlm(() => runSubagentInner(tools, opts));
}

async function runSubagentInner(tools: AgentTool<any, any>[], opts: SubagentRunOptions): Promise<SubagentRunResult> {
	const engine = subagentEngine(opts.role, opts.engine);
	let turns = 0;
	let allTurns = 0;
	let told = false;
	let cutOffs = 0;
	let overran = false;
	let turnTimer: ReturnType<typeof setInterval> | undefined;
	const endTurnTimer = () => { if (turnTimer) clearInterval(turnTimer); turnTimer = undefined; };
	const maxTurns = () => (typeof opts.maxTurns === "function" ? opts.maxTurns() : opts.maxTurns);
	const say = (text: string) => agent.steer({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() } as AgentMessage);
	// Debug recorder (owner, 2026-10-04): raw provider events per job run.
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, `job:${opts.role}`) : undefined;
	const sessionId = randomUUID();
	const capture = createBackgroundCapture({ role: opts.role, runId: sessionId, sourceId: opts.chatId });
	const agent = new Agent({
		identity: APP_IDENTITY,
		// One unsaved conversation per invocation, stable through every turn.
		sessionId,
		initialState: {
			systemPrompt: opts.systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools,
			messages: opts.messages ?? [],
		},
		streamFn: backgroundCaptureStream(engine.streamFn, capture),
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		// 0.87.1: shouldStopAfterTurn → finishTurn (same call point; "end"
		// exits before the steering poll, exactly the old boolean-true).
		finishTurn: (turn) => {
			allTurns++;
			const replay = isReplayTurn(turn.message as AssistantMessage);
			if (!replay) turns++;
			// A turn cut off by the output limit is never asked again as it was: one smaller ask if the caller gave one, then the run ends.
			if (turn.message.stopReason === "length") {
				if (!opts.lengthNote || ++cutOffs > 1) return { action: "end" };
				say(opts.lengthNote);
				return undefined;
			}
			if (turns >= maxTurns() || allTurns >= maxTurns() * REPLAY_TURN_FACTOR || opts.shouldStop?.(turn.message, turn.toolResults) === true) return { action: "end" };
			if (opts.budgetNote && !told && turns >= maxTurns() - opts.budgetNote.turnsLeft) {
				const text = typeof opts.budgetNote.text === "function" ? opts.budgetNote.text() : opts.budgetNote.text;
				if (text) { told = true; say(text); }
			}
			if (opts.nudge && turn.toolResults.length === 0) {
				const text = opts.nudge();
				if (text) say(text);
			}
			return undefined;
		},
	});

	const onAbort = () => agent.abort();
	opts.abortSignal?.addEventListener("abort", onAbort, { once: true });

	const before = opts.messages?.length ?? 0;
	let step = 0;
	let errorMessage: string | undefined;
	let aborted = false;
	let runFailure: unknown;

	try {
		agent.subscribe((event: AgentEvent) => {
			switch (event.type) {
				case "turn_start":
					if (opts.turnMaxMs || opts.onTurnTick) {
						endTurnTimer();
						const started = Date.now();
						const tick = opts.turnTickMs ?? 15_000;
						turnTimer = setInterval(() => {
							const elapsed = Date.now() - started;
							if (opts.turnMaxMs && elapsed >= opts.turnMaxMs) { overran = true; endTurnTimer(); agent.abort(); return; }
							opts.onTurnTick?.(elapsed);
						}, Math.min(tick, opts.turnMaxMs ?? tick));
						turnTimer.unref?.();
					}
					break;
				case "message_end":
					if ((event.message as { role?: string }).role === "assistant") endTurnTimer();
					if ((event.message as { role?: string }).role === "assistant") {
						const m = event.message as AssistantMessage;
						capture?.reply(m);
						if (m.stopReason === "aborted") {
							// The call was cancelled — no completed step, no billed
							// usage (the abort path asserts zero steps).
								aborted = true;
							break;
						}
						if (!usageWasAdmitted(m.usage)) { if (m.stopReason === "error") errorMessage = m.errorMessage; break; }
						step++;
						opts.onUsage?.(m.usage);
						opts.onAssistantMessage?.(m, step);
						if (m.stopReason === "error") errorMessage = m.errorMessage;
					} else if (event.message.role === "toolResult") {
						capture?.toolResult(event.message);
					}
					break;
				case "tool_execution_start":
					opts.onToolStart?.(event.toolName, event.args);
					break;
			}
		});
		if (opts.prompt !== undefined) await agent.prompt({
			role: "user",
			content: opts.prompt,
			timestamp: Date.now(),
		});
		else await agent.continue();
	} catch (error) {
		runFailure = error;
		throw error;
	} finally {
		// A one-shot run's last request ends on a tool call that pi runs but never answers with another request.
		// The Claude Code stream keeps that process waiting for the answer, and nothing aborts the agent's
		// signal after a run: end it here, on success, failure and abort alike, whatever the caller does.
		endTurnTimer();
		releaseSession(sessionId);
		opts.abortSignal?.removeEventListener("abort", onAbort);
		capture?.finish(runFailure);
	}

	if (overran && !opts.abortSignal?.aborted) throw new Error(TURN_TOO_LONG_MESSAGE);
	if (aborted || opts.abortSignal?.aborted) {
		const err = new Error("aborted");
		err.name = "AbortError";
		capture?.finish(err);
		throw err;
	}
	if (errorMessage !== undefined) throw new Error(errorMessage);

	// 0.87.1: drop the seeded leading SystemMessage (transcript rework —
	// see ui-stream's settleWith) before slicing past the input count, or
	// the seed displaces the slice and the last INPUT message leaks in.
	const newMessages = agent.state.messages
		.filter((m) => (m as { role?: string }).role !== "system")
		.slice(before);
	const assistants = newMessages.filter((m) => (m as { role?: string }).role === "assistant") as AssistantMessage[];
	const last = assistants[assistants.length - 1];
	const text = last
		? last.content
				.filter((c): c is { type: "text"; text: string } => c.type === "text")
				.map((c) => c.text)
				.join("")
		: "";
	return { newMessages, text };
}