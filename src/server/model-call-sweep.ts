/**
 * No model call outlives its purpose (7 Nov: the user saw model processes that kept running). Every 60 s any CLI child
 * older than the guard's longest call (TURN_MAX_MS) is killed (whole tree) and logged to <data>/logs/server-errors.log;
 * on server exit or SIGINT/SIGTERM every CLI child is killed.
 */
import { TURN_MAX_MS } from "../agent/call-guard.ts";
import { killAllProcesses, killProcessesOlderThan } from "../agent/claude-code/live-processes.ts";
import { logServerError } from "./crash-log.ts";

export const SWEEP_INTERVAL_MS = 60_000;

/** One pass; returns how many were killed. */
export function sweepModelCalls(dataDir: string, maxMs: number = TURN_MAX_MS, now: number = Date.now()): number {
	const killed = killProcessesOlderThan(maxMs, now);
	for (const k of killed) logServerError(dataDir, "model-call-sweep", `killed a model CLI process running ${Math.round(k.ageMs / 1000)} s (limit ${Math.round(maxMs / 1000)} s), session ${k.sessionId ?? "none"}`);
	return killed.length;
}

export function startModelCallSweep(dataDir: string, intervalMs: number = SWEEP_INTERVAL_MS): void {
	const g = globalThis as { __lhModelCallSweep?: boolean };
	if (g.__lhModelCallSweep) return;
	g.__lhModelCallSweep = true;
	const timer = setInterval(() => { try { sweepModelCalls(dataDir); } catch { /* the sweep must never crash the server */ } }, intervalMs);
	timer.unref();
	process.on("exit", () => { try { killAllProcesses(); } catch { /* exiting */ } });
	for (const sig of ["SIGINT", "SIGTERM"] as const) {
		process.on(sig, () => {
			try { killAllProcesses(); } catch { /* exiting */ }
			if (process.listenerCount(sig) === 1) process.exit(0);
		});
	}
}
