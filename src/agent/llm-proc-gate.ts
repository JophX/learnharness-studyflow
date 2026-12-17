/**
 * A cap on BACKGROUND `claude` processes (env LH_MAX_BG_LLM_PROCS; unset or 0 = unlimited, the live app unchanged).
 * Each CLI process is ~470 MB; the sandbox server sets the cap to 1 so a test copy never fans out next to RL training.
 *
 * Process-wide FIFO gate on globalThis, same discipline as subagents/bg-llm-semaphore.ts: fresh takers increment `active`
 * themselves, a handed-off permit does not (the releaser left `active` untouched for the inheritor), a queued caller that
 * aborts marks its ticket dead and the handoff skips it. The permit is held for the child process's whole life.
 *
 * Which spawns are gated: the ones started inside runSubagent (every background agent runs there: it opens a
 * background context, below) and the claims-check judge's CLI. The FOREGROUND teacher/companion stream is never gated: a tool
 * inside a foreground turn may await a headless subagent, and gating both would deadlock. Inside a background run a nested
 * runSubagent (a tool that awaits another agent while its own process is alive) is not gated either, for the same reason.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { currentFeature } from "./call-guard.ts";

interface Ticket { resolve: () => void; dead: boolean; high: boolean }
interface Gate { active: number; queue: Ticket[]; timer?: ReturnType<typeof setInterval> }

export function llmProcLimit(env: NodeJS.ProcessEnv = process.env): number {
	const n = Number(env.LH_MAX_BG_LLM_PROCS);
	return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 0;
}

/** The process's single gate (globalThis: Next compiles route entries as separate module instances). */
export function llmProcGate(): Gate {
	const g = globalThis as typeof globalThis & { __lhLlmProcGate?: Gate };
	return (g.__lhLlmProcGate ??= { active: 0, queue: [] });
}

const noop = () => {};

/** Short judge calls: they jump ahead of queued long runs (planner, extraction, summaries). FIFO within each lane. They never preempt a running holder. */
const HIGH_FEATURES = new Set(["step-advance", "claims-check"]);
const COMMIT_TTL_MS = 5_000;

/** Windows commit charge in percent ((Total-Free)/Total of virtual memory), or null when it cannot be read. */
export type CommitReader = () => Promise<number | null>;
const windowsCommitPct: CommitReader = () => new Promise((resolve) => {
	if (process.platform !== "win32") return resolve(null);
	try {
		execFile("powershell", ["-NoProfile", "-Command", "$o=Get-CimInstance Win32_OperatingSystem; \"$($o.TotalVirtualMemorySize) $($o.FreeVirtualMemory)\""], { timeout: 10_000, windowsHide: true }, (e, so) => {
			if (e) return resolve(null);
			const [t, f] = String(so).trim().split(/\s+/).map(Number);
			resolve(t && f !== undefined && Number.isFinite(f) ? (100 * (t - f)) / t : null);
		});
	} catch { resolve(null); }
});
const commit: { read: CommitReader; ttl: number; at: number; pct: number | null; pending?: Promise<void> } = { read: windowsCommitPct, ttl: COMMIT_TTL_MS, at: 0, pct: null };
/** Test hook: inject the commit reader (null restores the real one) and reset the cache. */
export function setCommitReader(read: CommitReader | null, ttlMs = COMMIT_TTL_MS): void { commit.read = read ?? windowsCommitPct; commit.ttl = ttlMs; commit.at = 0; commit.pct = null; delete commit.pending; }
const refreshCommit = (): Promise<void> => {
	if (commit.at && Date.now() - commit.at < commit.ttl) return Promise.resolve();
	return (commit.pending ??= commit.read().then((v) => { commit.pct = v; }, () => { commit.pct = null; }).then(() => { commit.at = Date.now(); delete commit.pending; }));
};
/** The Windows commit charge in percent (cached a few seconds, the same reader the gate uses), or null when it cannot be read. For background work that waits for room before it starts. */
export async function commitChargePct(): Promise<number | null> {
	await refreshCommit();
	return commit.pct;
}
const secondLimitPct = (): number => (Number(process.env.LH_BG_LLM_COMMIT_SECOND) > 0 ? Number(process.env.LH_BG_LLM_COMMIT_SECOND) : 72);
/** Permits that may be GRANTED now: a cap above 1 is honoured only while the commit charge is under the limit (unreadable counts as high). */
function allowed(limit: number): number {
	if (limit <= 1) return limit;
	return commit.pct !== null && commit.pct < secondLimitPct() ? limit : 1;
}

/** Hand permits to queued tickets while any are allowed; `active` is incremented here for each grant (the acquirer never increments after a wait). */
function pump(gate: Gate, limit: number): void {
	while (gate.active < allowed(limit)) {
		const next = gate.queue.shift();
		if (!next) break;
		if (next.dead) continue;
		gate.active++;
		next.resolve();
	}
	if (limit > 1 && gate.queue.some((t) => !t.dead)) {
		// Commit can fall while a holder runs long: look again every few seconds.
		gate.timer ??= setInterval(() => { void refreshCommit().then(() => pump(gate, limit)); }, commit.ttl);
		gate.timer.unref?.();
	} else if (gate.timer) { clearInterval(gate.timer); delete gate.timer; }
}

/**
 * Take one permit (waiting while `limit` are out; judge calls first, FIFO within a lane); resolves to a release function that frees it exactly once.
 * A cap above 1 grants its extra permits only while the commit charge is under LH_BG_LLM_COMMIT_SECOND (default 72%).
 * Rejects AbortError if `signal` aborts while queued (no permit is taken or leaked).
 */
export async function acquireLlmProc(signal?: AbortSignal, limit: number = llmProcLimit(), high: boolean = HIGH_FEATURES.has(currentFeature() ?? "")): Promise<() => void> {
	if (limit <= 0) return noop;
	const gate = llmProcGate();
	const aborted = () => { const e = new Error("background LLM process aborted while queued for a permit"); e.name = "AbortError"; return e; };
	if (signal?.aborted) throw aborted();
	if (limit > 1 && gate.active >= 1) await refreshCommit();
	if (signal?.aborted) throw aborted();
	if (gate.active < allowed(limit)) gate.active++;
	else {
		await new Promise<void>((resolve, reject) => {
			const die = () => { ticket.dead = true; reject(aborted()); };
			const ticket: Ticket = { resolve: () => { signal?.removeEventListener("abort", die); resolve(); }, dead: false, high };
			let at = gate.queue.length;
			if (high) { at = gate.queue.findIndex((t) => !t.high); if (at < 0) at = gate.queue.length; }
			gate.queue.splice(at, 0, ticket);
			if (limit > 1) pump(gate, limit);
			if (!signal) return;
			if (signal.aborted) die();
			else signal.addEventListener("abort", die, { once: true });
		});
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		gate.active--;
		pump(gate, limit);
	};
}

/** Run a child's life under a permit: `start` spawns it (a ChildProcess-like with once/on); released on exit, error or a failed spawn, once. */
export async function gatedSpawn<C extends { once(ev: "exit" | "error" | "close", cb: () => void): unknown }>(signal: AbortSignal | undefined, start: () => C | Promise<C>, limit?: number): Promise<C> {
	const release = await acquireLlmProc(signal, limit);
	try {
		const child = await start();
		child.once("exit", release);
		child.once("error", release);
		child.once("close", release);
		return child;
	} catch (e) {
		release();
		throw e;
	}
}

interface BgContext { holds: boolean; nested: boolean }
const als = new AsyncLocalStorage<BgContext>();

/** Everything started inside `fn` (the awaits it makes, the model streams it drives) is a background LLM call. */
export function runAsBackgroundLlm<T>(fn: () => Promise<T>): Promise<T> {
	const parent = als.getStore();
	return als.run({ holds: false, nested: Boolean(parent?.holds) }, fn);
}

/** True when a CLI process started now is background and should take a permit (not nested under a run whose process is alive). */
export function mustGateNow(): boolean {
	const c = als.getStore();
	return Boolean(c && !c.nested);
}

/** Mark the current background run as holding a permit (so a nested run inside one of its tools is not gated). */
export function markHolding(): void {
	const c = als.getStore();
	if (c) c.holds = true;
}
