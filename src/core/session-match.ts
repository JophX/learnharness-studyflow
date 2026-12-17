/**
 * A finished study session that was not started from StudyFlow work still belongs somewhere in StudyFlow: the block of its
 * course it ran in (the time overlaps), else the course itself. Pure.
 */
export interface MatchBlock { id: string; course: string; startMs: number; endMs: number; taskId?: string; kind: string }

/** At least this much of the session must fall inside the block (or the block inside the session) for a time match. */
const MIN_OVERLAP_MS = 10 * 60_000;

export function matchSession(o: { code: string; startMs: number; endMs: number; blocks: readonly MatchBlock[] }): { course: string; blockId?: string; taskId?: string } {
	const code = o.code.toUpperCase();
	const sessionMs = Math.max(0, o.endMs - o.startMs);
	let best: { b: MatchBlock; overlap: number } | null = null;
	for (const b of o.blocks) {
		if (b.course.toUpperCase() !== code || b.kind !== "study") continue;
		const overlap = Math.min(o.endMs, b.endMs) - Math.max(o.startMs, b.startMs);
		if (overlap < Math.min(MIN_OVERLAP_MS, sessionMs / 2, Math.max(0, b.endMs - b.startMs) / 2) || overlap <= 0) continue;
		if (!best || overlap > best.overlap) best = { b, overlap };
	}
	if (!best) return { course: o.code };
	return { course: best.b.course, blockId: best.b.id, ...(best.b.taskId ? { taskId: best.b.taskId } : {}) };
}

export interface TieBlock { id: string; course: string; startMs: number; endMs: number; taskId?: string; kind: string; done?: boolean }
export interface Tie { blockId?: string; taskId?: string; course?: string }

/**
 * A session keeps the block it was started on, matched by stable identity, not by the id it had: StudyFlow re-creates a
 * moved or replanned block under a NEW id with the same task. So at finish the block is looked up again:
 *   - the same id is still there: kept;
 *   - else the block of the same task (and course) that is not done: the nearest one to where the old one was, else to now;
 *   - else the tie is left as it was (the day list may simply not hold that block; StudyFlow decides), never a different task's block. Pure.
 */
export function resolveTie<T extends Tie>(tie: T, blocks: readonly TieBlock[], nowMs = Date.now()): T {
	if (!tie.blockId) return tie;
	if (blocks.some((b) => b.id === tie.blockId)) return tie;
	const course = (tie.course ?? "").toUpperCase();
	const same = blocks.filter((b) => b.kind === "study" && !b.done && tie.taskId && b.taskId === tie.taskId && (!course || b.course.toUpperCase() === course));
	const near = [...same].sort((a, b) => Math.abs(a.startMs - nowMs) - Math.abs(b.startMs - nowMs))[0];
	return (near ? { ...tie, blockId: near.id } : tie) as T;
}
