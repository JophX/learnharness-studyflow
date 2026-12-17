/**
 * The one guard every model call passes through (models.ts wraps each engine's stream function with it), so no feature
 * (setup, lessons, practice, briefing, extraction, curation) can burn tokens in a loop (7 Nov: one plan turn wrote 64000
 * output tokens over 9.6 min, was cut off by the limit, and the same call was sent again; 13 Nov: a course plan sent the
 * same coverage problem back to all 10 modules three times, 97 calls, while no rule here could see the money it cost).
 * The rules:
 *  1. a call that stopped on the output limit is never sent again with the same input (it is refused at once);
 *  2. one call may take at most TURN_MAX_MS of wall time, however much it streams;
 *  3. a background run (one session, or one setup stage) that has spent its budget gets no more calls. The budget is the
 *     weighted COST of the run (callCost: input, cache write, cache read and output, priced against each other), not its
 *     output alone, and a run the code resumes (withFeature `resume`) keeps what it spent, across server restarts too;
 *  4. a global spend ceiling over a rolling hour and a rolling day, across every feature and model, read from the ledger
 *     (so a restart, or a second process on the same data, does not reset it). Over it, background calls are refused with a
 *     plain message; the learner's own chat turn is never refused, but a warning is recorded. Every refusal and every
 *     crossing writes one line to data/token-alerts.log for the operator. Nothing here sounds or notifies by itself: all
 *     alarms go through the operator;
 *  5. every call is appended to a usage ledger (data/usage/model-calls.jsonl), so waste can be seen. It records input, cache
 *     read/write and output tokens when the provider reports them, the weighted cost, and the run it belongs to. A
 *     "continuation" entry (0 output tokens, a few ms, stop toolUse) is NOT a model call: the Claude CLI wrote several tool
 *     calls in one generation, the harness runs them one per step, and the later steps replay the already-written call (its
 *     tokens were counted on the call that wrote it).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type StreamFunction } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";

export const TURN_MAX_MS = 10 * 60_000;

/**
 * What one call costs, in "Opus input-token equivalents": each kind of token weighted by its price relative to an uncached
 * input token, times the model's price relative to Opus. Source: Anthropic's list prices (claude.com/pricing, the prompt
 * caching docs): output 5x input (Opus $5 in / $25 out per MTok), a cache read 0.1x input, a 5-minute cache write 1.25x
 * input; Sonnet $3 and Haiku $1 per MTok input against Opus's $5. A model the table does not know is priced as Opus (the
 * dearest), so an unknown name never makes spending look smaller.
 */
export const TOKEN_WEIGHTS = { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 } as const;
export const MODEL_WEIGHTS: readonly (readonly [RegExp, number])[] = [[/haiku/i, 0.2], [/sonnet/i, 0.6], [/opus/i, 1]];
export const modelWeight = (model: string | undefined): number => MODEL_WEIGHTS.find(([re]) => re.test(model ?? ""))?.[1] ?? 1;
export function callCost(t: { inputTokens?: number; cacheWriteTokens?: number; cacheReadTokens?: number; outputTokens?: number }, model?: string): number {
	const w = TOKEN_WEIGHTS;
	return Math.round(((t.inputTokens ?? 0) * w.input + (t.cacheWriteTokens ?? 0) * w.cacheWrite + (t.cacheReadTokens ?? 0) * w.cacheRead + (t.outputTokens ?? 0) * w.output) * modelWeight(model));
}

/**
 * Run budgets, in callCost units, from the ledger (data/usage/model-calls.jsonl, 7-13 Nov, 1251 calls):
 *  - a course plan stage (skeleton + every module + corrections) is the dearest legitimate run: Computer Graphics on 12 Nov,
 *    75 Opus calls with one correction round, cost 1.88M; the Mobile Robotics first pass (skeleton + 10 modules) 1.32M. The
 *    13 Nov MB run that looped (three identical correction rounds) reached 2.52M. 2.5M is 1.33x the dearest good run.
 *  - every other run is far smaller: the dearest lesson plan cost 335k, a lab build 295k, an exam bank 94k. 1M is 3x the
 *    dearest of them.
 * (The old budget counted output only, 300k tokens: the MB loop wrote 231k and was never stopped by it.)
 */
export const RUN_BUDGET = 1_000_000;
export const RUN_BUDGETS: Readonly<Record<string, number>> = { "setup:plan": 2_500_000 };
/**
 * The global ceilings, in callCost units, over every feature and model, from the same ledger:
 *  - the busiest legitimate hour cost 2.26M (12 Nov 11:25-12:25: the Computer Graphics plan, 1.88M, plus its exam bank, tags
 *    and a lesson plan); the next 2.10M (12 Nov 20:01-21:01, the MB material read by 110 Sonnet calls). The 13 Nov MB loop
 *    spent 2.52M in 35 minutes (2.90M in its hour with the chat). 2.5M an hour is 1.1x the busiest good hour, and it would
 *    have stopped that loop.
 *  - the busiest legitimate day (rolling 24 h) cost 7.40M (12 Nov: two course setups, a plan, lessons and chat). 8M a day
 *    bounds a loop left running overnight to about one heavy setup day, about $40 at Opus API prices.
 * LH_SPEND_HOUR_CEILING / LH_SPEND_DAY_CEILING override them (a test sandbox, a heavier day the user asked for).
 * Coordinator, 13 Nov 03:05: 1.1x the busiest good hour/day refused normal heavy work (a big setup mid-plan; the morning's
 * lesson prep after a heavy day) — a gate on studying, which the ceiling must never be. Loops are stopped earlier and per job
 * by the weighted run budget (RUN_BUDGETS, 1M default) and the repeat stop; this ceiling only catches what those miss
 * (many runs, restarts), so it sits at ~2x the busiest good hour and day: 4.5M an hour, 15M a day (an all-night runaway is
 * then bounded to ~2 heavy days, not unbounded).
 */
export const SPEND_HOUR_CEILING = 4_500_000;
export const SPEND_DAY_CEILING = 15_000_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export const CUT_OFF_AGAIN_MESSAGE = "This answer was cut off for being too long, and it was not asked again the same way.";
export const OVER_BUDGET_MESSAGE = "This step used up the writing it is allowed and was stopped.";
export const CALL_TOO_LONG_MESSAGE = "Writing took too long and was stopped.";
/** Contains "usage limit", so a setup stage shows it as a usage pause (course-setup/watch.ts failureKind). */
export const SPEND_CEILING_MESSAGE = "Paused: the app's own usage limit for background work was reached (its spending ceiling for the last hour or day), so this was not sent. It frees up as the hour and day pass; your own chat still works.";

const env = (name: string, fallback: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
/** LH_RUN_BUDGET (cost units) sets the default run budget; the older LH_RUN_OUTPUT_BUDGET (output tokens) still works, priced as output. */
const runBudgetFor = (feature: string): number => {
	if (Number(process.env.LH_RUN_BUDGET) > 0) return Number(process.env.LH_RUN_BUDGET);
	if (Number(process.env.LH_RUN_OUTPUT_BUDGET) > 0) return Number(process.env.LH_RUN_OUTPUT_BUDGET) * TOKEN_WEIGHTS.output;
	return RUN_BUDGETS[feature] ?? RUN_BUDGET;
};
export const spendCeilings = () => ({ hour: env("LH_SPEND_HOUR_CEILING", SPEND_HOUR_CEILING), day: env("LH_SPEND_DAY_CEILING", SPEND_DAY_CEILING) });

const lengthKeys = new Set<string>();
/** Features whose run is over the moment one call stops on length: no second call of any shape (the lesson planner, 9 Nov). */
const NO_RETRY_FEATURES = new Set(["lesson-plan"]);
const lengthRuns = new Set<string>();

/** The feature the running code is inside (set by `withFeature`), or undefined. */
export const currentFeature = (): string | undefined => scope.getStore()?.feature;

/** Which feature a call belongs to, which budget it draws on and when that run began (a setup stage runs inside `withFeature`). */
const scope = new AsyncLocalStorage<{ feature: string; budgetKey: string; runStart: string }>();
/**
 * Runs `fn` as one run of `feature` with the budget `budgetKey`. A new run starts with a fresh budget; `resume: true` (the code
 * carries on a run it left, e.g. a setup stage pressed Resume after a failure or a restart) keeps what that run already spent,
 * read from the ledger, so stopping and resuming never buys a fresh budget.
 */
export function withFeature<T>(feature: string, budgetKey: string, fn: () => T, opts: { resume?: boolean } = {}): T {
	const known = opts.resume ? spend().runs.get(budgetKey)?.start : undefined;
	if (!known) lengthRuns.delete(budgetKey);
	return scope.run({ feature, budgetKey, runStart: known ?? new Date().toISOString() }, fn);
}

export const ledgerFile = (): string => path.join(PATHS.data, "usage", "model-calls.jsonl");
export const alertsFile = (): string => path.join(PATHS.data, "token-alerts.log");
function ledger(entry: Record<string, unknown>): void {
	try {
		fs.mkdirSync(path.dirname(ledgerFile()), { recursive: true });
		fs.appendFileSync(ledgerFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
	} catch { /* diagnostics only */ }
}
/** One line for the operator (it reads the file and decides what reaches the user); never a sound of its own. */
export function spendAlert(line: string): void {
	try { fs.appendFileSync(alertsFile(), `${new Date().toISOString()} ${line}\n`); } catch { /* an alert never breaks a call */ }
}

/**
 * What the ledger says was spent: each call's cost in the last day (for the rolling windows) and each run's total since its
 * start. Read incrementally from the file (only the bytes appended since the last look, by this process or any other), so it
 * survives a restart and sees a second process writing to the same data.
 */
const READ_TAIL_MAX = 16 * 1024 * 1024;
type Spend = { file: string; id: string; offset: number; calls: { at: number; cost: number }[]; runs: Map<string, { start: string; spent: number }> };
let spendState: Spend | undefined;
function spend(): Spend {
	const file = ledgerFile();
	if (!spendState || spendState.file !== file) spendState = { file, id: "", offset: 0, calls: [], runs: new Map() };
	const s = spendState;
	let size = 0, id = "";
	try { const st = fs.statSync(file); size = st.size; id = `${st.ino}:${st.birthtimeMs}`; } catch { /* no ledger (yet, or removed): nothing spent */ }
	// A ledger replaced or cut short (moved away, rotated) is read again from its start.
	if (size < s.offset || id !== s.id) { s.id = id; s.offset = 0; s.calls = []; s.runs.clear(); }
	if (size > s.offset) {
		const from = s.offset === 0 ? Math.max(0, size - READ_TAIL_MAX) : s.offset;
		let text = "";
		try {
			const fd = fs.openSync(file, "r");
			try { const buf = Buffer.alloc(size - from); fs.readSync(fd, buf, 0, buf.length, from); text = buf.toString("utf8"); } finally { fs.closeSync(fd); }
		} catch { return s; }
		const end = text.lastIndexOf("\n");
		if (end < 0) return s;
		let body = text.slice(0, end);
		if (from > 0 && s.offset === 0) body = body.slice(body.indexOf("\n") + 1); // a tail starts mid-line
		s.offset = from + Buffer.byteLength(text.slice(0, end + 1), "utf8");
		for (const line of body.split("\n")) {
			if (!line.trim()) continue;
			let r: Record<string, unknown>;
			try { r = JSON.parse(line); } catch { continue; }
			const at = Date.parse(String(r.at));
			const cost = typeof r.cost === "number" ? r.cost : callCost(r as never, typeof r.model === "string" ? r.model : undefined);
			if (Number.isFinite(at) && cost > 0) s.calls.push({ at, cost });
			if (typeof r.run === "string") {
				const start = typeof r.runStart === "string" ? r.runStart : "";
				const was = s.runs.get(r.run);
				if (!was || was.start !== start) { if (!was || start >= was.start) s.runs.set(r.run, { start, spent: cost }); }
				else was.spent += cost;
			}
		}
	}
	const dayAgo = Date.now() - DAY_MS;
	if (s.calls.length && s.calls[0]!.at < dayAgo) s.calls = s.calls.filter((c) => c.at >= dayAgo);
	return s;
}
/** What was spent in the last hour and the last day, in callCost units. */
export function spentRecently(now = Date.now()): { hour: number; day: number } {
	let hour = 0, day = 0;
	for (const c of spend().calls) {
		if (c.at >= now - DAY_MS) day += c.cost;
		if (c.at >= now - HOUR_MS) hour += c.cost;
	}
	return { hour, day };
}
const runSpent = (budgetKey: string, runStart: string): number => {
	const r = spend().runs.get(budgetKey);
	return r && r.start === runStart ? r.spent : 0;
};
const fmt = (n: number) => `${(n / 1e6).toFixed(2)}M`;

/** Tokens the provider reported: output always; input and cache read/write when present (input dominates cost). */
export function usageFields(msg: AssistantMessage): Record<string, number> {
	const u = msg.usage;
	const out: Record<string, number> = { outputTokens: u?.output ?? 0 };
	if (u && typeof u.input === "number") out.inputTokens = u.input;
	if (u && typeof u.cacheRead === "number") out.cacheReadTokens = u.cacheRead;
	if (u && typeof u.cacheWrite === "number") out.cacheWriteTokens = u.cacheWrite;
	return out;
}
/** A tool-call step replayed from one generation that already ran: no tokens, no time, nothing sent to the model. */
export const isContinuation = (msg: AssistantMessage, ms: number): boolean =>
	msg.stopReason === "toolUse" && (msg.usage?.output ?? 0) === 0 && (msg.usage?.input ?? 0) === 0 && (msg.usage?.cacheRead ?? 0) === 0 && ms < 1000;

const keyOf = (modelId: string, context: unknown) => crypto.createHash("sha1").update(modelId).update(JSON.stringify(context)).digest("hex");

type ModelRef = { id: string; api: string; provider: string };
function errorMessageFor(model: ModelRef, message: string): AssistantMessage {
	return { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: message, timestamp: Date.now() } as AssistantMessage;
}
function refused(model: ModelRef, message: string): ReturnType<StreamFunction> {
	const stream = createAssistantMessageEventStream();
	queueMicrotask(() => stream.push({ type: "error", reason: "error", error: errorMessageFor(model, message) }));
	return stream;
}

/** Wraps a stream function with the rules. `background` says whether this engine serves background work; a call made with
 *  background false and outside any `withFeature` run is the learner's own chat turn (never budgeted, never refused). */
export function guardCalls(inner: StreamFunction, background: boolean | (() => boolean) = true): StreamFunction {
	return ((model, context, options) => {
		const s = scope.getStore();
		const sessionId = (options as { sessionId?: string } | undefined)?.sessionId;
		const isBackground = typeof background === "function" ? background() : background;
		const learnerTurn = !isBackground && !s;
		const feature = s?.feature ?? (isBackground ? "background" : "chat");
		const budgetKey = s?.budgetKey ?? (isBackground && sessionId ? `session:${sessionId}` : undefined);
		const runStart = s?.runStart ?? "";
		const run = budgetKey ? { run: budgetKey, ...(runStart ? { runStart } : {}) } : {};
		const effort = (options as { reasoning?: string } | undefined)?.reasoning ?? "off";
		const key = keyOf(model.id, context);
		const refuse = (why: string, message: string) => { ledger({ feature, model: model.id, effort, outputTokens: 0, ms: 0, stop: why, session: sessionId, ...run }); return refused(model, message); };
		if (lengthKeys.has(key)) return refuse("refused-after-length", CUT_OFF_AGAIN_MESSAGE);
		if (budgetKey && lengthRuns.has(budgetKey)) return refuse("refused-after-length", CUT_OFF_AGAIN_MESSAGE);
		if (!learnerTurn && budgetKey) {
			const spent = runSpent(budgetKey, runStart);
			const budget = runBudgetFor(feature);
			if (spent >= budget) {
				spendAlert(`run budget: refused ${feature} (${model.id}) for run ${budgetKey}: it has spent ${fmt(spent)} of its ${fmt(budget)}`);
				return refuse("over-budget", OVER_BUDGET_MESSAGE);
			}
		}
		const ceil = spendCeilings();
		const recent = spentRecently();
		const over = recent.hour >= ceil.hour ? "hour" : recent.day >= ceil.day ? "day" : undefined;
		if (over) {
			const where = `last hour ${fmt(recent.hour)} of ${fmt(ceil.hour)}, last day ${fmt(recent.day)} of ${fmt(ceil.day)}`;
			if (!learnerTurn) {
				spendAlert(`spend ceiling (${over}): refused ${feature} (${model.id})${budgetKey ? ` run ${budgetKey}` : ""}: ${where}`);
				return refuse("refused-spend-ceiling", SPEND_CEILING_MESSAGE);
			}
			spendAlert(`spend ceiling (${over}): the learner's own chat turn went ahead over it (${model.id}${sessionId ? `, chat ${sessionId}` : ""}): ${where}`);
		}

		const ctrl = new AbortController();
		const outer = (options as { signal?: AbortSignal } | undefined)?.signal;
		const forward = () => ctrl.abort(outer?.reason);
		if (outer?.aborted) forward(); else outer?.addEventListener("abort", forward, { once: true });
		let capped = false;
		const cap = setTimeout(() => { capped = true; ctrl.abort(); }, env("LH_TURN_MAX_MS", TURN_MAX_MS));
		cap.unref?.();
		const started = Date.now();
		const out = createAssistantMessageEventStream();
		const settle = (msg: AssistantMessage) => {
			clearTimeout(cap);
			outer?.removeEventListener("abort", forward);
			const ms = Date.now() - started;
			const fields = usageFields(msg);
			const cost = callCost(fields, model.id);
			if (msg.stopReason === "length") { lengthKeys.add(key); if (budgetKey && NO_RETRY_FEATURES.has(feature)) lengthRuns.add(budgetKey); }
			const before = spentRecently();
			ledger({ feature, model: model.id, effort, ...fields, cost, ms, stop: capped ? "wall-cap" : msg.stopReason, ...(isContinuation(msg, ms) ? { continuation: true } : {}), session: sessionId, ...run });
			// A crossing is told once, on the call that crosses (the window counts this call from the ledger line just written).
			const after = { hour: before.hour + cost, day: before.day + cost };
			for (const w of ["hour", "day"] as const) if (before[w] < ceil[w] && after[w] >= ceil[w]) spendAlert(`spend ceiling (${w}) crossed: ${fmt(after[w])} of ${fmt(ceil[w])} in the last ${w}, on ${feature} (${model.id})${budgetKey ? ` run ${budgetKey}` : ""}; background calls are refused until it frees up`);
		};
		void (async () => {
			try {
				const source = inner(model, context, { ...(options ?? {}), signal: ctrl.signal } as never);
				for await (const ev of source as AsyncIterable<AssistantMessageEvent>) {
					if (ev.type === "done" || ev.type === "error") {
						const msg = ev.type === "done" ? ev.message : ev.error;
						settle(msg);
						if (capped && !outer?.aborted && msg.stopReason === "aborted") {
							out.push({ type: "error", reason: "error", error: { ...msg, stopReason: "error", errorMessage: CALL_TOO_LONG_MESSAGE } });
							continue;
						}
					}
					out.push(ev);
				}
			} catch (e) {
				clearTimeout(cap);
				outer?.removeEventListener("abort", forward);
				ledger({ feature, model: model.id, effort, outputTokens: 0, ms: Date.now() - started, stop: "error", session: sessionId, ...run });
				out.push({ type: "error", reason: "error", error: errorMessageFor(model, e instanceof Error ? e.message : String(e)) });
			}
		})();
		return out;
	}) as StreamFunction;
}
