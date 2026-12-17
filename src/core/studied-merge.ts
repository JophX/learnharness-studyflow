/**
 * Minutes studied, from both sides, counted once. StudyFlow's ledger (get_progress: per day, per course) holds what its own
 * Focus/pomodoro, ticks and logs credited AND what this app sent. This app's own sessions are listed one by one; so what
 * StudyFlow adds is, per day and course, its minutes minus the minutes this app sent for that day and course. Pure.
 */
export interface LedgerDay { dayMs: number; byCourse: Record<string, number> }
export interface AppSession { at: string; minutes: number; course?: string; sent: boolean }
export interface ElsewhereMinutes { dayMs: number; course: string; minutes: number }

const dayStart = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function studiedElsewhere(days: readonly LedgerDay[], sessions: readonly AppSession[]): ElsewhereMinutes[] {
	const ours = new Map<string, number>();
	for (const s of sessions) {
		if (!s.sent || !s.course) continue;
		const k = `${dayStart(Date.parse(s.at))}|${s.course.toUpperCase()}`;
		ours.set(k, (ours.get(k) ?? 0) + s.minutes);
	}
	const out: ElsewhereMinutes[] = [];
	for (const d of days) {
		const day = dayStart(d.dayMs);
		for (const [course, raw] of Object.entries(d.byCourse ?? {})) {
			const minutes = Math.round((Number(raw) || 0) - (ours.get(`${day}|${course.toUpperCase()}`) ?? 0));
			if (minutes >= 1) out.push({ dayMs: day, course: course.toUpperCase() === "GENERAL" ? "General" : course, minutes });
		}
	}
	return out.sort((a, b) => a.dayMs - b.dayMs || a.course.localeCompare(b.course));
}
