/**
 * B05: engaged time (DESIGN 3.3). The actual time of a session comes from its own events, an answer or a section shown,
 * with any gap over 10 minutes cut to 10. A timer left running adds nothing. Pure.
 */

export const GAP_CAP_MIN = 10;
const MIN = 60_000;

function sortedMs(times: readonly (number | string)[]): number[] {
	return times.map((t) => (typeof t === "number" ? t : Date.parse(t))).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
}

/** Minutes between the first and last event, each gap counted at most 10 minutes. One event, or none, is no time. */
export function engagedMinutes(times: readonly (number | string)[]): number {
	const ms = sortedMs(times);
	let total = 0;
	for (let i = 1; i < ms.length; i++) total += Math.min(ms[i]! - ms[i - 1]!, GAP_CAP_MIN * MIN);
	return total / MIN;
}

/** Minutes that the cap cut away: the sign of a session left idle. */
export function idleMinutes(times: readonly (number | string)[]): number {
	const ms = sortedMs(times);
	let total = 0;
	for (let i = 1; i < ms.length; i++) total += Math.max(0, ms[i]! - ms[i - 1]! - GAP_CAP_MIN * MIN);
	return total / MIN;
}

/** The event times of a transcript: every message carries one. */
export function sessionTimes(messages: readonly unknown[]): number[] {
	return (messages as { timestamp?: unknown }[]).map((m) => m.timestamp).filter((t): t is number => typeof t === "number");
}

/** Silence longer than this ends a study session: the next message starts another. */
export const SESSION_QUIET_MIN = 30;

export interface TimeSegment { startMs: number; endMs: number; engagedMin: number }

/** One conversation's events split into study sessions (a gap over SESSION_QUIET_MIN splits), each with its engaged minutes. */
export function timeSegments(times: readonly (number | string)[]): TimeSegment[] {
	const ms = sortedMs(times);
	const out: number[][] = [];
	for (const t of ms) {
		const cur = out[out.length - 1];
		if (cur && t - cur[cur.length - 1]! <= SESSION_QUIET_MIN * MIN) cur.push(t);
		else out.push([t]);
	}
	return out.map((g) => ({ startMs: g[0]!, endMs: g[g.length - 1]!, engagedMin: engagedMinutes(g) }));
}
