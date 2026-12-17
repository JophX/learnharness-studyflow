export type LiveProcess = { readonly owner: symbol; readonly sessionId: string | undefined; toolCallIds: string[]; kill(): void };

// Tools usually call back within seconds, but a question tool holds its call until the learner
// answers. Past this, the process is killed and the answer starts a fresh one with a full replay.
// It stays under MCP_TOOL_TIMEOUT so the process is killed before the CLI gives up on its own.
export const LIVE_PROCESS_IDLE_TIMEOUT_MS = 10 * 60_000;

/** Test seam (runner.ts's pdfModelOverride idiom). */
export const liveProcessIdleTimeoutMs = { current: LIVE_PROCESS_IDLE_TIMEOUT_MS };

// Hard cap on processes waiting for a tool result (each is a ~240 MB claude.exe). A chat needs one;
// a few more cover chats left open in several tabs. Past the cap the oldest waiter is killed: its
// learner's next message just starts a fresh process with a full replay.
export const LIVE_PROCESS_CAP = 4;
export const liveProcessCap = { current: LIVE_PROCESS_CAP };

// Next compiles each route as its own entry, so a module-level Map can exist once per route. The
// registry lives on globalThis so the cap and releaseSession see every process of the server.
interface LiveRegistry {
	/** Processes waiting for a tool result, each with the timer that kills it if pi never calls back. */
	live: Map<LiveProcess, NodeJS.Timeout>;
	/** Every process not yet closed, waiting or mid-turn. */
	started: Set<LiveProcess>;
}
function registry(): LiveRegistry {
	const g = globalThis as typeof globalThis & { __lhClaudeProcesses?: LiveRegistry };
	return (g.__lhClaudeProcesses ??= { live: new Map(), started: new Set() });
}

export function addLiveProcess(process: LiveProcess): void {
	removeLiveProcess(process);
	const { live } = registry();
	const timer = setTimeout(() => {
		removeLiveProcess(process);
		process.kill();
	}, liveProcessIdleTimeoutMs.current);

	timer.unref();

	live.set(process, timer);
	// Map order is the order the processes started waiting: the first keys are the oldest.
	for (const oldest of [...live.keys()]) {
		if (live.size <= liveProcessCap.current) break;
		if (oldest === process) continue;
		removeLiveProcess(oldest);
		oldest.kill();
	}
}

function hasSameIds(ids: string[], otherIds: string[]): boolean {
	return ids.length === otherIds.length && new Set(otherIds).size === otherIds.length && ids.every((id) => otherIds.includes(id));
}

export function getLiveProcess(toolCallIds: string[], owner: symbol, sessionId: string | undefined): LiveProcess | null {
	if (!sessionId || toolCallIds.length === 0) return null;

	for (const process of registry().live.keys()) {
		if (process.owner === owner && process.sessionId === sessionId && hasSameIds(process.toolCallIds, toolCallIds)) return process;
	}

	return null;
}

export function removeLiveProcess(process: LiveProcess): void {
	const { live } = registry();
	clearTimeout(live.get(process));
	live.delete(process);
}

/** A process exists from spawn until it closes, so a session's whole run can be released at once. */
export function trackProcess(process: LiveProcess): void {
	registry().started.add(process);
	startedAt.set(process, Date.now());
}

const startedAt = new WeakMap<LiveProcess, number>();

/** Every model CLI process alive right now (waiting for a tool or mid-turn). */
export function startedProcessCount(): number {
	return registry().started.size;
}

/** Kills every process older than maxMs (the guard's longest allowed call); returns what it killed, for the log. */
export function killProcessesOlderThan(maxMs: number, now: number = Date.now()): Array<{ sessionId: string | undefined; ageMs: number }> {
	const { started, live } = registry();
	const killed: Array<{ sessionId: string | undefined; ageMs: number }> = [];
	for (const process of new Set([...started, ...live.keys()])) {
		const ageMs = now - (startedAt.get(process) ?? now);
		if (ageMs <= maxMs) continue;
		killed.push({ sessionId: process.sessionId, ageMs });
		process.kill();
	}
	return killed;
}

/** Server shutdown: no CLI may outlive the server. */
export function killAllProcesses(): number {
	const { started, live } = registry();
	const all = new Set([...started, ...live.keys()]);
	for (const process of all) process.kill();
	return all.size;
}

export function untrackProcess(process: LiveProcess): void {
	registry().started.delete(process);
}

/** Processes waiting for tool results right now. */
export function liveProcessCount(): number {
	return registry().live.size;
}

/**
 * Ends every claude process of a session. A headless run (runSubagent) calls this when it finishes, however it
 * finishes: its last model call ends on a tool call that pi runs but never answers with another request, so the
 * process would otherwise wait for the idle timeout while keeping its parent script alive.
 */
export function releaseSession(sessionId: string): void {
	const { started, live } = registry();
	for (const process of new Set([...started, ...live.keys()])) {
		if (process.sessionId === sessionId) process.kill();
	}
}
