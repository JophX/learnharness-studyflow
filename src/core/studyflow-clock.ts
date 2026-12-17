/**
 * Time-derived StudyFlow state, computed from the clock at the moment it is served, never read back from a cache.
 * A read made at 08:00 says nothing true about 11:40: its blocks have ended, its "1.4 days left" has moved on.
 * Every path that hands a cached StudyFlow read to a consumer passes it through here with the current time.
 */
export interface ClockBlock { startMs: number; endMs: number; isPast: boolean; isActive: boolean }
export interface ClockWork { daysLeft?: number; dueAtMs?: number }

/** A block against the clock. A block with no real span (no end) keeps the flags it came with. */
export function blockClock<B extends ClockBlock>(b: B, nowMs: number): B {
	if (!(b.endMs > 0) || !(b.startMs > 0)) return b;
	const isPast = b.endMs <= nowMs;
	const isActive = !isPast && b.startMs <= nowMs;
	return b.isPast === isPast && b.isActive === isActive ? b : { ...b, isPast, isActive };
}

/** daysLeft is StudyFlow's fractional figure at read time; with the real due time it is recomputed (one decimal, as StudyFlow gives it). */
export function workClock<W extends ClockWork>(w: W, nowMs: number): W {
	if (!(typeof w.dueAtMs === "number" && w.dueAtMs > 0)) return w;
	const daysLeft = Math.round(((w.dueAtMs - nowMs) / 86_400_000) * 10) / 10;
	return w.daysLeft === daysLeft ? w : { ...w, daysLeft };
}

/** A StudyFlow read (or any object with blocks/work) with its time-derived fields true at `nowMs`. */
export function withClock<T extends { blocks: ClockBlock[]; work: ClockWork[] }>(v: T, nowMs: number): T {
	return { ...v, blocks: v.blocks.map((b) => blockClock(b, nowMs)), work: v.work.map((w) => workClock(w, nowMs)) };
}
