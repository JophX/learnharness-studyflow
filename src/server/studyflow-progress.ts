/**
 * StudyFlow's minutes ledger read into this app (relay "focus-minutes", sfToApp): get_progress, the per-day study log up to
 * 90 days back, so Studied today and the assistant see time studied in StudyFlow's own Focus/pomodoro, ticks and logs, not
 * only this app's sessions. Counted once against this app's own sessions (core/studied-merge.ts).
 *
 * Stale-while-revalidate like the other reads: an answer at once from what was read, one background read when it is older
 * than ten minutes or StudyFlow changed (the cache generation moves on every epoch change and every own write).
 */
import { studiedElsewhere, type ElsewhereMinutes, type LedgerDay } from "../core/studied-merge.ts";
import { getFolder } from "../store/folders.ts";
import { courseFolderMap, studyflowCall, studyflowGeneration, studyflowSettings, studySessions, type StudySession } from "./studyflow.ts";

const TTL_MS = 10 * 60_000;
export const PROGRESS_DAYS = 90;

type Mem = { at: number; gen: number; days: LedgerDay[] } | null;
const mem: { v: Mem; refreshing: Promise<void> | null } = ((globalThis as typeof globalThis & { __lhSfProgress?: { v: Mem; refreshing: Promise<void> | null } }).__lhSfProgress ??= { v: null, refreshing: null });

/** Tests and the relay pump: forget the read. */
export function dropProgressCache(): void { mem.v = null; }

function refresh(): Promise<void> {
	mem.refreshing ??= (async () => {
		try {
			const gen = studyflowGeneration();
			const r = await studyflowCall("get_progress", { days: PROGRESS_DAYS }, 60_000);
			const days = (Array.isArray(r.days) ? (r.days as Record<string, unknown>[]) : []).map((d) => ({
				dayMs: Number(d.dayMs) || 0,
				byCourse: d.byCourse && typeof d.byCourse === "object" ? Object.fromEntries(Object.entries(d.byCourse as Record<string, unknown>).map(([k, v]) => [k, Number(v) || 0])) : {},
			})).filter((d) => d.dayMs > 0);
			mem.v = { at: Date.now(), gen, days };
		} catch { /* the last read stands; the next ask tries again */ }
	})().finally(() => { mem.refreshing = null; });
	return mem.refreshing;
}

/** StudyFlow's ledger days. `waitMs`: how long a caller with no read yet may wait for the first one. */
export async function studyflowLedger(waitMs = 0): Promise<{ days: LedgerDay[]; connected: boolean; stale: boolean }> {
	if (!studyflowSettings().execUrl) return { days: [], connected: false, stale: false };
	const fresh = mem.v && mem.v.gen === studyflowGeneration() && Date.now() - mem.v.at < TTL_MS;
	if (!fresh) {
		const p = refresh();
		if (!mem.v && waitMs > 0) await Promise.race([p, new Promise((r) => { setTimeout(r, waitMs); })]);
	}
	return { days: mem.v?.days ?? [], connected: true, stale: !fresh };
}

/** The course a session's minutes went to in StudyFlow (its tie, else its folder's course), and whether they were sent. */
export function sessionCourse(s: StudySession): { course?: string; sent: boolean } {
	const course = s.studyflow?.course ?? (s.folder ? (getFolder(s.folder)?.studyflowCode ?? getFolder(s.folder)?.studyflowCourse) : undefined);
	return { ...(course ? { course } : {}), sent: Boolean(s.studyflow && (s.studyflow.taskId || s.studyflow.blockId || s.studyflow.course)) };
}

/** Minutes studied in StudyFlow (not here) since a time, per day and course, with the course's folder here. */
export async function studiedInStudyflow(sinceIso: string, waitMs = 0): Promise<(ElsewhereMinutes & { folder?: string })[]> {
	const { days } = await studyflowLedger(waitMs);
	const since = Date.parse(sinceIso);
	const dayOf = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
	const mine = studySessions(new Date(dayOf(since)).toISOString()).map((s) => ({ at: s.at, minutes: s.minutes, ...sessionCourse(s) }));
	const rows = studiedElsewhere(days.filter((d) => d.dayMs >= dayOf(since)), mine);
	const folders = courseFolderMap([...new Set(rows.map((r) => r.course))]);
	return rows.map((r) => (folders[r.course] ? { ...r, folder: folders[r.course]! } : r));
}
