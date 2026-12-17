/**
 * The claims check, wired into a chat turn (the pure parts are in core/claims-check.ts; the why is there too).
 *
 * pi/ui-stream.ts keeps a message's learner-visible words off the wire while it streams. When the message ends, the gate
 * makes ONE cheap judge call (the "explorer" role: Haiku at low effort on the Claude CLI; the cheap slot otherwise) with the
 * draft, the tutor's session context, what its tools returned and the visible conversation. Code applies the judge's
 * edits in place, so the record, the model's own context and every view get the checked words, and only those.
 *  - Never blocks the learner: past TIMEOUT_MS, on any error or an unreadable answer, the draft goes out unchanged (logged).
 *  - No second round, no retry: one bounded call per message; a verdict is cached by draft + sources.
 *  - Off by default (too slow on the CLI route, 11 Nov); Settings agent.claimsCheck.enabled = true or LH_CLAIMS_CHECK=1 turns it on. Tests run without it
 *    unless LH_CLAIMS_CHECK=1.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { splitSessionContext } from "../agent/session-context-mark.ts";
import { withFeature } from "../agent/call-guard.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import type { PiEngine } from "../agent/models.ts";
import { SEND_TO_USER_TOOL } from "../core/native-messages.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import {
	applyClaimsEdits, changedNote, claimsKey, claimsPrompt, claimsSources, CLAIMS_SYSTEM, opensReply, parseClaimsEdits, visibleParts,
	type ClaimsEdit, type ClaimsInput,
} from "../core/claims-check.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { stores } from "./stores.ts";
import { createWarmJudge, type WarmJudge } from "./claims-warm.ts";

/** The wait for a verdict before the draft goes out unchanged; LH_CLAIMS_TIMEOUT_MS overrides it (a replay measuring the judge). */
export const TIMEOUT_MS = 3_000;
const timeoutMs = () => (Number(process.env.LH_CLAIMS_TIMEOUT_MS) > 0 ? Number(process.env.LH_CLAIMS_TIMEOUT_MS) : TIMEOUT_MS);
const CACHE_MAX = 200;

/** The judge: system + prompt in, its raw answer out. Injectable for tests. */
export type ClaimsJudge = (system: string, prompt: string, signal: AbortSignal) => Promise<string>;

const liveJudge = (engine: PiEngine, chatId: string): ClaimsJudge => async (system, prompt, signal) => {
	const { text } = await withFeature("claims-check", `claims:${chatId}`, () =>
		runSubagent([], { role: "extractor", engine, systemPrompt: system, prompt, maxTurns: 1, abortSignal: signal }));
	return text;
};

// Process-wide (Next compiles each route as its own entry).
const G = globalThis as unknown as { __lhClaims?: { cache: Map<string, ClaimsEdit[]>; stats: ClaimsStats } };
export interface ClaimsStats { checked: number; changed: number; timeouts: number; failures: number; cached: number }
const state = (G.__lhClaims ??= { cache: new Map(), stats: { checked: 0, changed: 0, timeouts: 0, failures: 0, cached: 0 } });
/** Counts since the server started (a monitoring aid; nothing depends on it). */
export const claimsStats = (): ClaimsStats => ({ ...state.stats });
/** Test aid. */
export function resetClaimsCheck(): void { state.cache.clear(); state.stats = { checked: 0, changed: 0, timeouts: 0, failures: 0, cached: 0 }; }

function remember(key: string, edits: ClaimsEdit[]): void {
	state.cache.delete(key);
	state.cache.set(key, edits);
	for (const k of state.cache.keys()) { if (state.cache.size <= CACHE_MAX) break; state.cache.delete(k); }
}

/** Is the check on? OFF by default (11 Nov: on the Claude CLI route Haiku thinks 2-5 s even at low effort, p50 ~5 s, so at the
 *  3 s cap ~80% of checks time out: the learner waited and nothing was checked; see the review notes).
 *  Settings agent.claimsCheck.enabled = true turns it on; LH_CLAIMS_CHECK=1 forces it on, =0 forces it off; tests need =1. */
export function claimsCheckEnabled(): boolean {
	if (process.env.LH_CLAIMS_CHECK === "0") return false;
	if (process.env.LH_CLAIMS_CHECK === "1") return true;
	if (process.env.NODE_ENV === "test") return false;
	try { return stores.settingsStore.readSettings()?.agent?.claimsCheck?.enabled === true; } catch { return false; }
}

/** The judge's verdict for one draft: edits (possibly none), or null when there is no verdict (timeout, error, unreadable). */
export async function judgeDraft(input: ClaimsInput, judge: ClaimsJudge, opts: { timeoutMs?: number; signal?: AbortSignal; chatId?: string } = {}): Promise<{ edits: ClaimsEdit[] | null; ms: number; why?: string }> {
	const started = Date.now();
	const key = claimsKey(input);
	const hit = state.cache.get(key);
	if (hit) { state.stats.cached++; return { edits: hit, ms: 0 }; }
	const ctrl = new AbortController();
	const onOuter = () => ctrl.abort();
	opts.signal?.addEventListener("abort", onOuter, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), opts.timeoutMs ?? timeoutMs()); });
	try {
		const call = judge(CLAIMS_SYSTEM, claimsPrompt(input), ctrl.signal).then((raw) => ({ raw }), (error: unknown) => ({ error }));
		const r = await Promise.race([call, timeout]);
		if (r === "timeout") { ctrl.abort(); state.stats.timeouts++; return { edits: null, ms: Date.now() - started, why: "timeout" }; }
		if ("error" in r) { state.stats.failures++; return { edits: null, ms: Date.now() - started, why: r.error instanceof Error ? r.error.message : String(r.error) }; }
		const edits = parseClaimsEdits(r.raw);
		if (!edits) { state.stats.failures++; return { edits: null, ms: Date.now() - started, why: `unreadable answer: ${r.raw.slice(0, 200)}` }; }
		remember(key, edits);
		return { edits, ms: Date.now() - started };
	} finally {
		if (timer) clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onOuter);
	}
}

/** The seam pi/ui-stream.ts calls at every message end of a learner-facing turn. Never throws, never rejects. */
export interface ClaimsGate {
	/** An assistant message began: start the judge's CLI now so it is up when the message ends (server/claims-warm.ts). */
	warm?(): void;
	settle(message: AgentMessage, messages: readonly AgentMessage[], signal?: AbortSignal): Promise<void>;
}

/** One line per check in <data>/debug/claims-latency.jsonl: how long the judge took and what came of it (the sandbox's --claims run reads it). */
export const CLAIMS_LATENCY_FILE = (dataDir: string = PATHS.data) => path.join(dataDir, "debug", "claims-latency.jsonl");
export function logClaimsLatency(entry: { chatId: string; ms: number; outcome: "passed" | "edited" | "timed out" | "failed"; why?: string }, dataDir?: string): void {
	try {
		const file = CLAIMS_LATENCY_FILE(dataDir);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
	} catch { /* a log must never touch the turn */ }
}

type Block = { type?: string; text?: string; id?: string; arguments?: Record<string, unknown> };

/**
 * The gate for one turn. The tutor's session context is read from `systemPrompt()` past the session mark (exactly what
 * the model saw). Returns undefined when the check is off or no model is set up.
 */
export function createClaimsGate(opts: { chatId: string; systemPrompt: () => string | undefined; judge?: ClaimsJudge; engine?: PiEngine; timeoutMs?: number }): ClaimsGate | undefined {
	if (!opts.judge && !claimsCheckEnabled()) return undefined;
	let judge = opts.judge;
	let warmJudge: WarmJudge | undefined;
	if (!judge) {
		const engine = opts.engine;
		if (!engine) return undefined;
		warmJudge = createWarmJudge(engine, CLAIMS_SYSTEM);
		const w = warmJudge;
		judge = w ? (system, prompt, signal) => w.judge(system, prompt, signal) : liveJudge(engine, opts.chatId);
	}
	const j = judge;
	/** send_to_user calls whose message was changed: their tool result tells the model what the learner was shown. */
	const changed = new Map<string, ClaimsEdit[]>();
	return {
		warm() { warmJudge?.warm(); },
		async settle(message, messages, signal) {
			try {
				const m = message as { role?: string; toolName?: string; toolCallId?: string; content?: unknown; isError?: boolean };
				if (m.role === "toolResult") {
					const edits = m.toolName === SEND_TO_USER_TOOL && !m.isError ? changed.get(m.toolCallId ?? "") : undefined;
					if (edits && Array.isArray(m.content)) (m.content as Block[]).push({ type: "text", text: changedNote(edits) });
					return;
				}
				// The message is already the record's last entry at its end; what came before it is the conversation.
				const at = messages.lastIndexOf(message);
				const before = (at >= 0 ? messages.slice(0, at) : [...messages]).filter((x) => (x as { role?: string }).role !== "system");
				const parts = visibleParts(message, before);
				if (!parts.length) return;
				const draft = parts.map((p) => p.text).join("\n\n");
				const sources = claimsSources(before, splitSessionContext(opts.systemPrompt() ?? "").context);
				const input: ClaimsInput = { draft, sources, opensReply: opensReply(before) };
				state.stats.checked++;
				const { edits, ms, why } = await judgeDraft(input, j, { ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), ...(signal ? { signal } : {}), chatId: opts.chatId });
				if (!edits) { logClaimsLatency({ chatId: opts.chatId, ms, outcome: why === "timeout" ? "timed out" : "failed", ...(why ? { why } : {}) }); console.warn(`[claims] ${opts.chatId}: no verdict after ${ms} ms (${why}); delivered unchanged`); return; }
				if (!edits.length) { logClaimsLatency({ chatId: opts.chatId, ms, outcome: "passed" }); console.info(`[claims] ${opts.chatId}: clean (${ms} ms)`); return; }
				const { texts, applied, rejected } = applyClaimsEdits(parts.map((p) => p.text), edits, `${sources.context}\n${sources.lookups}\n${sources.transcript}`);
				for (const r of rejected) console.warn(`[claims] ${opts.chatId}: edit skipped (${r.reason}): ${JSON.stringify(r.edit)}`);
				logClaimsLatency({ chatId: opts.chatId, ms, outcome: applied.length ? "edited" : "passed" });
				if (!applied.length) return;
				const blocks = (message as { content: Block[] }).content;
				parts.forEach((p, i) => {
					if (texts[i] === p.text) return;
					const b = blocks[p.at]!;
					if (p.kind === "text") b.text = texts[i]!;
					else { (b.arguments ??= {}).message = texts[i]!; if (b.id) changed.set(b.id, applied); }
				});
				state.stats.changed++;
				console.info(`[claims] ${opts.chatId}: ${applied.length} change(s) in ${ms} ms: ${applied.map((a) => `${a.why}: ${JSON.stringify(a.find)} -> ${JSON.stringify(a.replace)}`).join("; ")}`);
			} catch (e) {
				console.error(`[claims] ${opts.chatId}: check failed; delivered unchanged:`, e);
			}
		},
	};
}
