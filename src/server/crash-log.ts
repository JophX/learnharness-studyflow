/**
 * Process-level crash capture (7 Nov: a server exited with code 1 during course setup and nothing was left to read).
 * Every uncaught exception, unhandled rejection and process exit is appended, with its stack, to
 * <LH_DATA_DIR>/logs/server-errors.log (rotated to server-errors.log.1 at 1 MB). Nothing here exits the process: Next
 * already keeps running on both events, and this only adds the record.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export const MAX_LOG_BYTES = 1_000_000;

export const errorLogPath = (dataDir: string): string => path.join(dataDir, "logs", "server-errors.log");

const describe = (e: unknown): string => (e instanceof Error ? e.stack ?? `${e.name}: ${e.message}` : (() => { try { return typeof e === "string" ? e : JSON.stringify(e) ?? String(e); } catch { return String(e); } })());

/** Appends one timestamped entry; rotates first when the file is at the limit. Never throws. */
export function logServerError(dataDir: string, kind: string, error: unknown, now: Date = new Date()): void {
	try {
		const file = errorLogPath(dataDir);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		try {
			if (fs.statSync(file).size >= MAX_LOG_BYTES) fs.renameSync(file, `${file}.1`);
		} catch { /* no file yet */ }
		fs.appendFileSync(file, `[${now.toISOString()}] ${kind} (pid ${process.pid})\n${describe(error)}\n\n`);
	} catch { /* a failing log must never become the next crash */ }
}

/** Registers the handlers once per process. They only log; the process keeps running. */
export function installCrashLog(dataDir: string): void {
	const g = globalThis as { __lhCrashLog?: boolean };
	if (g.__lhCrashLog) return;
	g.__lhCrashLog = true;
	process.on("uncaughtException", (e) => logServerError(dataDir, "uncaughtException", e));
	process.on("unhandledRejection", (e) => logServerError(dataDir, "unhandledRejection", e));
	process.on("exit", (code) => { if (code !== 0) logServerError(dataDir, "exit", `process exiting with code ${code}`); });
}
