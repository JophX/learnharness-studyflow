/**
 * What a StudyFlow write really did, found out by reading StudyFlow again (never guessed). Used by the bridge
 * (studyflow-actions.ts) around every assistant write:
 *   before   the affected day(s) read fresh just before the write (uncached: inspect_calendar_events, the raw calendar)
 *   after    the same window read fresh after it: what moved, what was added or removed, what still overlaps
 *   landed   after a timeout or an unclear reply: is the intended effect there (the event exists, the block moved, the task
 *            is ticked)? A bounded number of reads, no model calls.
 * The reads go straight to StudyFlow (studyflowCall), never through the app's caches, so a replan is seen as it is.
 */
import { studyflowCall } from "./studyflow.ts";

export interface Ev { id: string; title: string; startMs: number; endMs: number; allDay: boolean; /** The start of the event's notes, when StudyFlow's read gives it (inspect_calendar_events: the first 100 characters). */ description?: string }
export interface DayRead { events: Ev[]; epoch: string | null; fromMs: number; toMs: number }
type Params = Record<string, string | number | boolean>;

const DAY = 86_400_000;
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const pad = (n: number) => String(n).padStart(2, "0");
const hm = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayLabel = (ms: number) => { const d = new Date(ms); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const span = (e: Pick<Ev, "startMs" | "endMs">) => `${hm(e.startMs)}–${hm(e.endMs)}`;
/** "🎯 Deep Work · CG: Project" -> "CG: Project": the scheduler's decoration off, the words kept. */
export const cleanTitle = (t: string) => t.replace(/^[^\p{L}\p{N}[]+/u, "").replace(/^\[[A-Z]+\]\s*/, "").replace(/^Deep Work\s*·\s*/i, "").trim();
const norm = (t: string) => cleanTitle(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A time a parameter gives: ms numbers, or a date / local date-time text ("2026-11-09T13:00" is local time). */
function timeOf(v: unknown): number | null {
	if (typeof v === "number" && v > 1e11) return v;
	if (typeof v === "string") {
		if (/^\d{12,}$/.test(v)) return Number(v);
		if (/^\d{4}-\d{2}-\d{2}/.test(v)) { const t = Date.parse(v.length === 10 ? `${v}T12:00:00` : v); return Number.isFinite(t) ? t : null; }
	}
	return null;
}
const TIME_KEYS = ["startTime", "endTime", "start", "end", "due", "dueEnd", "startMs", "endMs", "dueAtMs", "targetDateMs", "startDateMs", "endDateMs", "until", "untilMs", "toDate", "date"];

/**
 * The days a write touches: the days its parameters name, and today (and tomorrow, where a block can be sent) for a write
 * that replans or names no day. At most a week: a far date alone is read, without today.
 */
export function windowOf(action: string, params: Params, replans: boolean, now = Date.now()): { fromMs: number; toMs: number } {
	const named = TIME_KEYS.map((k) => timeOf(params[k])).filter((t): t is number => t !== null);
	const today = startOfDay(now);
	const days = new Set(named.map(startOfDay));
	if (!named.length || replans) days.add(today);
	if (!named.length && /defer|push|momentum|do_now|work_now|release/.test(action)) days.add(today + DAY);
	let from = Math.min(...days), to = Math.max(...days) + DAY;
	if (to - from > 7 * DAY) { const far = named.map(startOfDay); from = Math.min(...far); to = Math.min(Math.max(...far) + DAY, from + 7 * DAY); }
	return { fromMs: from, toMs: to };
}

/** The window read fresh from StudyFlow: the raw calendar when StudyFlow offers it, else its day stream. */
export async function readWindow(fromMs: number, toMs: number, hasRaw: boolean, timeoutMs = 20_000): Promise<DayRead> {
	if (hasRaw) {
		const r = await studyflowCall("inspect_calendar_events", { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() }, timeoutMs);
		const events = (Array.isArray(r.events) ? (r.events as Record<string, unknown>[]) : []).map((e) => ({
			id: String(e.id ?? ""), title: String(e.title ?? ""), startMs: Date.parse(String(e.start)), endMs: Date.parse(String(e.end)), allDay: Boolean(e.isAllDay),
			...(typeof e.description === "string" ? { description: e.description } : {}),
		})).filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs));
		return { events, epoch: r.dataEpoch == null ? null : String(r.dataEpoch), fromMs, toMs };
	}
	const r = await studyflowCall("get_cockpit_state", { startDateMs: fromMs, endDateMs: toMs }, timeoutMs);
	const events = (Array.isArray(r.dayStream) ? (r.dayStream as Record<string, unknown>[]) : []).map((e) => ({
		id: String(e.id ?? ""), title: String(e.title ?? ""), startMs: Number(e.startMs), endMs: Number(e.endMs), allDay: Boolean(e.isAllDay ?? e.allDay),
	})).filter((e) => Number.isFinite(e.startMs) && e.startMs < toMs && e.endMs > fromMs);
	return { events, epoch: r.dataEpoch == null ? null : String(r.dataEpoch), fromMs, toMs };
}

const timed = (r: DayRead) => r.events.filter((e) => !e.allDay && e.endMs > r.fromMs && e.startMs < r.toMs);

/** One change, filed under the day it lands on (a move across days names both days). */
export interface Change { dayMs: number; text: string }

/**
 * What changed between two reads of the same window, in plain words. A replan re-creates blocks under new ids, so a block
 * gone and a block come with the same title is one block moved. `own` (a title) is the write's own item: not repeated.
 */
export function describeDiff(before: DayRead, after: DayRead, own?: string): Change[] {
	const b = timed(before), a = timed(after);
	const aById = new Map(a.map((e) => [e.id, e]));
	const bIds = new Set(b.map((e) => e.id));
	const out: Change[] = [];
	const moved = (from: Ev, to: Ev) => {
		const same = startOfDay(from.startMs) === startOfDay(to.startMs);
		out.push({ dayMs: startOfDay(to.startMs), text: `${cleanTitle(to.title)} moved ${same ? span(from) : `${dayLabel(from.startMs)} ${span(from)}`} → ${same ? span(to) : `${dayLabel(to.startMs)} ${span(to)}`}` });
	};
	const gone: Ev[] = [];
	for (const e of b) {
		const now = aById.get(e.id);
		if (!now) { gone.push(e); continue; }
		if (now.startMs !== e.startMs || now.endMs !== e.endMs) moved(e, now);
		if (norm(now.title) !== norm(e.title)) out.push({ dayMs: startOfDay(now.startMs), text: `"${cleanTitle(e.title)}" renamed "${cleanTitle(now.title)}"` });
	}
	const come = a.filter((e) => !bIds.has(e.id));
	for (const e of gone) {
		const i = come.findIndex((c) => norm(c.title) === norm(e.title));
		if (i >= 0) { const c = come.splice(i, 1)[0]!; if (c.startMs !== e.startMs || c.endMs !== e.endMs) moved(e, c); }
		else out.push({ dayMs: startOfDay(e.startMs), text: `${cleanTitle(e.title)} (${span(e)}) removed from the day` });
	}
	const mine = own ? norm(own) : "";
	for (const c of come) if (!mine || !norm(c.title).includes(mine)) out.push({ dayMs: startOfDay(c.startMs), text: `added ${cleanTitle(c.title)} ${span(c)}` });
	return out;
}

/** Pairs in the window that overlap now, each with its day. */
export function overlapsIn(r: DayRead): Change[] {
	const t = timed(r).sort((x, y) => x.startMs - y.startMs);
	const out: Change[] = [];
	for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) {
		const x = t[i]!, y = t[j]!;
		if (y.startMs < x.endMs && x.startMs < y.endMs) out.push({ dayMs: startOfDay(y.startMs), text: `${cleanTitle(x.title)} ${span(x)} and ${cleanTitle(y.title)} ${span(y)}` });
	}
	return out;
}

/** "Mon 9 Nov: a; b. Tue 10 Nov: c" (the day left out when the window is one day). */
const byDay = (items: Change[], oneDay: boolean): string => {
	const days = [...new Set(items.map((c) => c.dayMs))].sort((x, y) => x - y);
	return days.map((d) => `${oneDay ? "" : `${dayLabel(d)}: `}${items.filter((c) => c.dayMs === d).map((c) => c.text).join("; ")}`).join(". ");
};

/** The before/after report the tool answers with after any write. `own`: the title of the item the write itself added. */
export function changeReport(before: DayRead | null, after: DayRead | null, replans: boolean, own?: string): string {
	if (!after) return "StudyFlow could not be read again just now, so what it moved is not known yet; calendar_range shows it in a moment.";
	const oneDay = after.toMs - after.fromMs <= DAY;
	const days = oneDay ? dayLabel(after.fromMs) : `${dayLabel(after.fromMs)}–${dayLabel(after.toMs - 1)}`;
	const lap = overlapsIn(after);
	const laps = lap.length ? `Still overlapping: ${byDay(lap, oneDay)}.` : `No overlaps left (${days}).`;
	if (!before) return `${laps} (No reading from just before the write, so moves are not listed.)`;
	const diff = describeDiff(before, after, own);
	if (!diff.length) return `Nothing else moved (${days}). ${laps}`;
	return `${replans ? "StudyFlow replanned" : "Also changed"}${oneDay ? ` ${days}` : ""}: ${byDay(diff, oneDay)}. ${laps}`;
}

/** `id`: the item the read-back found for the write (create_event: the new event), so its undo can name exactly that item. */
export type Landed = { landed: true; how: string; id?: string } | { landed: false; how: string } | { landed: null; how: string };

/**
 * Is the write's intended effect in StudyFlow now? Specific checks where the action says what to look for; otherwise
 * StudyFlow's data version (every write moves it) against the one read before. null: cannot tell from what was read.
 */
export function landedIn(action: string, params: Params, before: DayRead | null, after: DayRead): Landed {
	const id = String(params.eventId ?? params.sessionId ?? params.id ?? "");
	if (action === "create_event" && typeof params.title === "string") {
		const want = norm(params.title.replace(/^\[(?:DEADLINE|EXAM)\]\s*/i, ""));
		const at = timeOf(params.startTime);
		const hit = after.events.find((e) => norm(e.title).includes(want) && (at === null || Math.abs(e.startMs - at) <= 60_000) && !before?.events.some((b) => b.id === e.id));
		const was = before?.events.find((e) => norm(e.title).includes(want) && (at === null || Math.abs(e.startMs - at) <= 60_000));
		if (hit) return { landed: true, how: `"${cleanTitle(hit.title)}" is on the calendar, ${dayLabel(hit.startMs)} ${span(hit)}`, ...(hit.id ? { id: hit.id } : {}) };
		if (was) return { landed: null, how: `"${cleanTitle(was.title)}" was already on the calendar before this write` };
		return { landed: false, how: `no "${params.title}"${at !== null ? ` at ${dayLabel(at)} ${hm(at)}` : ""} on the calendar` };
	}
	if (id && before?.events.some((e) => e.id === id)) {
		const was = before.events.find((e) => e.id === id)!;
		const now = after.events.find((e) => e.id === id);
		if (action === "release_block") return now ? { landed: false, how: `${cleanTitle(was.title)} is still there` } : { landed: true, how: `${cleanTitle(was.title)} is gone from the calendar` };
		if (action === "defer_session" || action === "do_now") {
			if (now && now.startMs !== was.startMs) return { landed: true, how: `${cleanTitle(now.title)} now ${dayLabel(now.startMs)} ${span(now)}` };
			if (!now) return { landed: null, how: `${cleanTitle(was.title)} left its slot` };
			return { landed: false, how: `${cleanTitle(was.title)} is still at ${span(was)}` };
		}
		if (action === "edit_block" && typeof params.title === "string" && now) return norm(now.title) === norm(params.title) ? { landed: true, how: `the block is titled "${now.title}"` } : { landed: false, how: `the block is still titled "${now.title}"` };
		// The notes: StudyFlow's read gives only their start, so only a hit is proof; a miss cannot tell (the epoch decides).
		if (action === "edit_block" && typeof params.description === "string" && now?.description !== undefined) {
			const want = norm(params.description).slice(0, 40);
			if (want && norm(now.description).includes(want)) return { landed: true, how: "the block's notes now hold the new text" };
		}
	}
	if (before?.epoch && after.epoch) return before.epoch === after.epoch ? { landed: false, how: "StudyFlow's data has not changed since just before the write" } : { landed: true, how: "StudyFlow's data changed after the write (its version moved)" };
	return { landed: null, how: "nothing read tells whether it went through" };
}
