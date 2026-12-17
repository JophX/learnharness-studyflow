/**
 * D03 inputs for `chooseMove` (need-by.ts), computed from StudyFlow's day stream and a piece of work, pure.
 *   room:  per date, the free minutes inside the waking window (07:20-23:20, StudyFlow's inviolable sleep), capped per
 *          day by the anti-cramming limit, plus the minutes of blocks StudyFlow already gave to exam preparation
 *          (`exam: true`: the teaching order may use them).
 *   slack: the days the work's start can slip and still finish by its due date at a steady pace.
 * The limits are constants to tune from data.
 */
import type { Room } from "./need-by.ts";

export const WINDOW_START_MIN = 7 * 60 + 20;
export const WINDOW_END_MIN = 23 * 60 + 20;
/** The most a day can take in extra preparation: 2-3 chunks (anti-cramming). */
export const MAX_FREE_PER_DAY = 120;
/** A steady pace on one piece of work. */
export const DAILY_WORK_MIN = 120;

export interface StreamBlock { startMs: number; endMs: number; kind: "study" | "lecture" | "exam" | "deadline" | "other"; examPrep?: boolean }

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function roomFromStream(blocks: readonly StreamBlock[], now: Date, o: { days?: number } = {}): Room[] {
	const out: Room[] = [];
	for (let i = 0; i < (o.days ?? 14); i++) {
		const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
		const from = Math.max(base.getTime() + WINDOW_START_MIN * 60_000, i === 0 ? now.getTime() : 0);
		const to = base.getTime() + WINDOW_END_MIN * 60_000;
		if (to <= from) continue;
		const spans = blocks
			.map((b) => [Math.max(b.startMs, from), Math.min(b.endMs, to), b] as const)
			.filter(([s, e]) => e > s)
			.sort((a, b) => a[0] - b[0]);
		let busy = 0, edge = from, exam = 0;
		for (const [s, e, b] of spans) {
			if (b.examPrep) exam += (e - s) / 60_000;
			const s2 = Math.max(s, edge);
			if (e > s2) { busy += e - s2; edge = e; }
		}
		const free = Math.min(MAX_FREE_PER_DAY, Math.round((to - from) / 60_000 - busy / 60_000));
		if (free > 0) out.push({ date: isoDay(base), minutes: free, exam: false });
		if (exam > 0) out.push({ date: isoDay(base), minutes: Math.round(exam), exam: true });
	}
	return out;
}

/** Days the start can slip: the days to the due date, less the days to the start and the days the remaining hours take. */
export function slackDays(work: { remainingHours?: number; daysLeft?: number }, startInDays: number): number {
	if (work.daysLeft === undefined) return 0;
	const need = work.remainingHours ? Math.ceil((work.remainingHours * 60) / DAILY_WORK_MIN) : 0;
	return Math.max(0, work.daysLeft - startInDays - need);
}
