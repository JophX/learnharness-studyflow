/**
 * Whole calendar days from today to a date ("2026-11-15"): 0 on the day itself, 1 tomorrow.
 * Counted on the local calendar, so the hour of the day never shifts it by one.
 */
export function daysUntil(isoDate: string, now: Date = new Date()): number {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
	if (!m) return Number.NaN;
	const target = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
	return Math.round((target - today) / 86_400_000);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-11" -> "11 Dec", the plan's style of date. */
export function shortDate(isoDate: string): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
	return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : isoDate;
}
