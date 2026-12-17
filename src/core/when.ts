/** Times and dates the way the user reads them: 24 h always; a US browser locale reads as en-GB (day first). */
export function pickLocale(languages: readonly string[]): string {
	const first = languages[0];
	return !first || first === "en-US" || first === "en" ? "en-GB" : first;
}
const browserLanguages = (): readonly string[] => (typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : []);

export function fmtTime(ms: number, languages: readonly string[] = browserLanguages()): string {
	return new Date(ms).toLocaleTimeString(pickLocale(languages), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}
export function fmtDate(ms: number, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }, languages: readonly string[] = browserLanguages()): string {
	return new Date(ms).toLocaleDateString(pickLocale(languages), opts);
}

/** A due time in words, from StudyFlow's real dueAtMs: "Fri 13 Nov · in 6 days", "today", "tomorrow", "was due Fri 6 Nov". `daysLeft` (StudyFlow's rounded, drifting figure) is used only when no timestamp exists. */
export function fmtDue(dueAtMs: number | undefined, daysLeft: number | undefined, now: number = Date.now(), languages: readonly string[] = browserLanguages()): string | undefined {
	const real = dueAtMs !== undefined && Number.isFinite(dueAtMs) && dueAtMs > 0;
	if (!real && (daysLeft === undefined || !Number.isFinite(daysLeft))) return undefined;
	const at = real ? dueAtMs! : now + Math.round(daysLeft!) * 86400000;
	const day = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
	const n = Math.round((day(at) - day(now)) / 86400000);
	const date = new Date(at).toLocaleDateString(pickLocale(languages), { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
	if (n < 0) return `was due ${date}`;
	if (n === 0) return "due today";
	if (n === 1) return `due tomorrow (${date})`;
	return `due ${date}, in ${n} days`;
}

/** The same due time in two parts, for a row that leads with the day: { date: "Fri 20 Nov", when: "in 8 days" | "due today" | "due tomorrow" | "overdue" }. */
export function fmtDueParts(dueAtMs: number | undefined, daysLeft: number | undefined, now: number = Date.now(), languages: readonly string[] = browserLanguages()): { date: string; when: string } | undefined {
	const real = dueAtMs !== undefined && Number.isFinite(dueAtMs) && dueAtMs > 0;
	if (!real && (daysLeft === undefined || !Number.isFinite(daysLeft))) return undefined;
	const at = real ? dueAtMs! : now + Math.round(daysLeft!) * 86400000;
	const day = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
	const n = Math.round((day(at) - day(now)) / 86400000);
	const date = new Date(at).toLocaleDateString(pickLocale(languages), { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
	return { date, when: n < 0 ? "overdue" : n === 0 ? "due today" : n === 1 ? "due tomorrow" : `in ${n} days` };
}

/** Hours of work left, as a person says them: "about 44 h", "about 2.5 h", "about 40 min". StudyFlow's raw figure (44.33) is never shown. */
export function fmtHours(hours: number | undefined): string | undefined {
	if (hours === undefined || !Number.isFinite(hours) || hours <= 0) return undefined;
	if (hours < 1) return `about ${Math.max(5, Math.round((hours * 60) / 5) * 5)} min`;
	return `about ${hours < 10 ? Math.round(hours * 2) / 2 : Math.round(hours)} h`;
}

/**
 * An exam whose day has gone by is not work left to do: it was sat (or missed), and the course's passport holds what came of it
 * (a failed sitting, a result still awaited). StudyFlow keeps the task open until its result is entered; here it is never listed as open work.
 */
export function isSatExam(w: { kind?: string; dueAtMs?: number }, now: number = Date.now()): boolean {
	if (w.kind !== "exam" || w.dueAtMs === undefined || !Number.isFinite(w.dueAtMs) || w.dueAtMs <= 0) return false;
	const today = new Date(now); today.setHours(0, 0, 0, 0);
	return w.dueAtMs < today.getTime();
}

/** A YYYY-MM-DD day in words ("Tuesday 3 November"), for anything written to the model or the learner. Anything else comes back unchanged. */
export function fmtDay(iso: string, languages: readonly string[] = browserLanguages()): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
	if (!m) return iso;
	return fmtDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime(), { weekday: "long", day: "numeric", month: "long" }, languages).replace(",", "");
}

// ─── Labels for a model's context: code-computed relative time, so the model never does date arithmetic ───
/**
 * Every date or time the code puts in front of a model carries a label computed here from the real current time (local time of
 * the machine, which is the learner's), so the model reads "today, this afternoon, starts in 14 h" instead of doing date and
 * time-of-day arithmetic itself and slipping. Pure: `now` is always passed in.
 */
const DAY = 86_400_000;
const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MO = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** "Wed 11 Nov" */
export const shortDay = (ms: number): string => { const d = new Date(ms); return `${WD[d.getDay()]!.slice(0, 3)} ${d.getDate()} ${MO[d.getMonth()]!.slice(0, 3)}`; };

/** Part of the day by hour: night 00-05, morning 05-12, afternoon 12-17, evening 17-22, night 22-24. */
export function dayPart(hour: number): "night" | "morning" | "afternoon" | "evening" {
	return hour < 5 || hour >= 22 ? "night" : hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
}

/** Calendar days from `now`'s day to `ms`'s day: 0 today, 1 tomorrow, -1 yesterday. */
export function dayDiff(ms: number, now: Date): number {
	return Math.round((startOfDay(ms) - startOfDay(now.getTime())) / DAY);
}

/** "today" / "tomorrow" / "yesterday" / "in 3 days" / "3 days ago". */
export function relDays(n: number): string {
	return n === 0 ? "today" : n === 1 ? "tomorrow" : n === -1 ? "yesterday" : n > 0 ? `in ${n} days` : `${-n} days ago`;
}

function span(minutes: number): string {
	const m = Math.max(0, Math.round(minutes));
	if (m < 60) return `${m} min`;
	if (m < 1440) return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
	return `${Math.round(m / 60)} h`;
}

/** The part-of-day words that go with a day: "this afternoon", "tonight", "tomorrow morning". */
function partWords(startMs: number, diff: number): string | undefined {
	const h = new Date(startMs).getHours(), p = dayPart(h);
	if (diff === 0) return p === "night" ? (h < 5 ? "in the small hours" : "tonight") : `this ${p}`;
	if (diff === 1) return `tomorrow ${p === "night" ? (h < 5 ? "in the small hours" : "night") : p}`;
	return undefined;
}

/**
 * "Wed 11 Nov 15:15–19:05 (today, this afternoon, starts in 14 h)". With no end: "Wed 11 Nov 15:15 (...)". A day without a time
 * ("2026-11-13") goes through `dateLabel`. A span over midnight shows both days.
 */
export function whenLabel(startMs: number, endMs: number | undefined, now: Date): string {
	const t = now.getTime(), s = new Date(startMs), diff = dayDiff(startMs, now);
	const multi = endMs !== undefined && dayDiff(endMs, now) !== diff;
	const text = endMs === undefined ? `${shortDay(startMs)} ${hm(s)}`
		: multi ? `${shortDay(startMs)} ${hm(s)} – ${shortDay(endMs)} ${hm(new Date(endMs))}`
		: `${shortDay(startMs)} ${hm(s)}–${hm(new Date(endMs))}`;
	const bits: string[] = [diff === 0 ? "today" : diff === 1 ? "tomorrow" : diff === -1 ? "yesterday" : relDays(diff)];
	const part = partWords(startMs, diff);
	if (part && (diff !== 0 || endMs === undefined || endMs >= t)) { if (diff === 1) bits[0] = part; else bits.push(part); }
	if (startMs > t) bits.push(`starts in ${span((startMs - t) / 60_000)}`);
	else if (endMs !== undefined && endMs > t) bits.push(`in progress, ends in ${span((endMs - t) / 60_000)}`);
	else if (endMs !== undefined) bits.push(`ended ${span((t - endMs) / 60_000)} ago`);
	else bits.push(`started ${span((t - startMs) / 60_000)} ago`);
	return `${text} (${bits.join(", ")})`;
}

/** A date without a time ("2026-11-13"): "Fri 13 Nov (in 2 days)". Unparseable input comes back unchanged. */
export function dateLabel(isoDate: string, now: Date): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
	if (!m) return isoDate;
	const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
	return `${shortDay(ms)} (${relDays(dayDiff(ms, now))})`;
}

/** The "now" sentence of a context header: weekday, date, time, day part, and a note after midnight. */
export function nowHeader(now: Date): string {
	const h = now.getHours();
	return `Today is ${WD[now.getDay()]} ${now.getDate()} ${MO[now.getMonth()]} ${now.getFullYear()}, ${hm(now)} (${dayPart(h)}).${h < 5 ? " It is after midnight, so today is the new calendar day." : ""} Every date below carries a label worked out by code (today, this afternoon, tomorrow, in N days): use it as given.`;
}

// ─── The one date formatter in plain words (round 2, 12 Nov: an ISO date or a bare calendar label is never on a page) ───
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Any date input (a "2027-01-11" day, a full ISO time, a time in ms, a Date) as a local Date; a bare day is read at noon so no zone moves it. undefined when it is none of them. */
function asDate(input: string | number | Date): Date | undefined {
	if (input instanceof Date) return Number.isNaN(input.getTime()) ? undefined : input;
	if (typeof input === "number") return Number.isFinite(input) ? new Date(input) : undefined;
	const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
	if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 12);
	const t = Date.parse(input);
	return Number.isNaN(t) ? undefined : new Date(t);
}
/** "11 January" (with the year only when it is far from now: "11 January 2028"). Unreadable input comes back unchanged. */
export function plainDate(input: string | number | Date, now: number = Date.now()): string {
	const d = asDate(input);
	if (!d) return String(input);
	const far = d.getFullYear() !== new Date(now).getFullYear() && Math.abs(d.getTime() - now) > 200 * 86_400_000;
	return `${d.getDate()} ${MONTHS_LONG[d.getMonth()]}${far ? ` ${d.getFullYear()}` : ""}`;
}
/** "today", "yesterday", "3 days ago", "tomorrow", "in 5 days"; beyond two weeks the date itself ("11 January"). Unreadable input comes back unchanged. */
export function plainWhen(input: string | number | Date, now: number = Date.now()): string {
	const d = asDate(input);
	if (!d) return String(input);
	const n = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
	return Math.abs(n) > 14 ? plainDate(d, now) : relDays(n);
}
