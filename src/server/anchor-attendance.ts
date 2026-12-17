/**
 * D02: the attended tap. Kept in its own small file, apart from the evidence ledger: attending is not evidence of
 * knowing, so no unit's record, p or memory changes. The first tap stays.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

const FILE = () => path.join(PATHS.data, "learner", "attended.json");
const read = (): Record<string, string> => { try { return JSON.parse(fs.readFileSync(FILE(), "utf8")) as Record<string, string>; } catch { return {}; } };
const key = (folder: string, unit: string) => `${folder}:${unit}`;

export function recordAttended(folder: string, unit: string, at: Date = new Date()): string {
	const all = read();
	const k = key(folder, unit);
	if (!all[k]) {
		all[k] = at.toISOString();
		fs.mkdirSync(path.dirname(FILE()), { recursive: true });
		const tmp = `${FILE()}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(all, null, 1) + "\n");
		fs.renameSync(tmp, FILE());
	}
	// StudyFlow owns attendance: the tap goes there too (now, or once StudyFlow is connected: pushAttendedTaps).
	void pushAttendedTaps().catch(() => undefined);
	return all[k]!;
}
export const attendedAt = (folder: string, unit: string): string | undefined => read()[key(folder, unit)];

/** Where a tap goes in StudyFlow: the anchor's calendar event, and the folder's course. */
export interface TapTarget { eventId: string; course: string; title: string }
export type TapResolver = (folder: string, unit: string) => TapTarget | null | Promise<TapTarget | null>;
type Enqueue = (item: { id: string; action: string; params: Record<string, unknown>; label: string }) => boolean;

const resolveTap: TapResolver = async (folder, unit) => {
	// Lazy import: this file stays importable without the stores (anchor-relations tests).
	const { getFolder, getPlan } = await import("../store/folders.ts");
	const f = getFolder(folder);
	const code = f?.studyflowCode ?? f?.studyflowCourse;
	const a = getPlan(folder)?.lectures.find((x) => x.unit === unit);
	return code && a?.eventId ? { eventId: a.eventId, course: code, title: a.title } : null;
};

/**
 * Every attended tap kept here goes to StudyFlow as mark_lecture "attended", once each (the outbox remembers what it sent).
 * Taps made while StudyFlow was not connected are pushed when it is (the relay pump calls this). Returns how many were queued.
 */
export async function pushAttendedTaps(o: { resolve?: TapResolver; enqueue?: Enqueue; connected?: boolean } = {}): Promise<number> {
	const sf = o.enqueue && o.connected !== undefined ? null : await import("./studyflow.ts");
	const connected = o.connected ?? Boolean(sf?.studyflowSettings().execUrl);
	if (!connected) return 0;
	const enqueue = o.enqueue ?? sf!.enqueueOutbox;
	const resolve = o.resolve ?? resolveTap;
	let n = 0;
	for (const k of Object.keys(read())) {
		const i = k.indexOf(":");
		const t = await resolve(k.slice(0, i), k.slice(i + 1));
		if (t && enqueue({ id: `attended-${t.eventId}`, action: "mark_lecture", label: `${t.title}: attended`, params: { eventId: t.eventId, status: "attended", course: t.course, title: t.title } })) n++;
	}
	if (n && sf) void sf.flushOutbox().catch(() => undefined);
	return n;
}

/** What StudyFlow knows about a course's attendance: its lecture mode and the sessions still owed (not marked attended or learned). */
export interface AttendanceFacts { mode: "attend" | "self"; owed: ReadonlySet<string> }
type Call = (action: string, params?: Record<string, string | number | undefined>) => Promise<Record<string, unknown>>;

/** Reads the lecture mode (get_course_policy) and the catch-up list (catch_up_list) through the port. Null when StudyFlow is not connected or does not answer. */
export async function studyflowFacts(code: string, call?: Call): Promise<AttendanceFacts | null> {
	try {
		const c = call ?? (await import("./studyflow.ts")).studyflowCall;
		const [policy, list] = await Promise.all([c("get_course_policy", { courseId: code }), c("catch_up_list")]);
		const items = Array.isArray(list.items) ? (list.items as { id?: unknown; course?: unknown }[]) : [];
		const owed = new Set(items.filter((x) => String(x.course ?? "").toUpperCase() === code.toUpperCase()).map((x) => String(x.id)));
		return { mode: policy.effectiveLectureMode === "attend" ? "attend" : "self", owed };
	} catch {
		return null;
	}
}

/**
 * The `attendedAt` and `policy` that `relationOf` takes. StudyFlow is the source: a past session it does not list as owed
 * was attended (or learned); one it lists is not. The study app's own tap is the fallback when StudyFlow is not
 * connected. The time of attending is not known from StudyFlow, so the end of the session's day stands for it.
 */
export function relationInputs(folder: string, a: { unit: string; eventId?: string; date?: string }, facts: AttendanceFacts | null, now: Date): { attendedAt?: string; policy?: "attend" | "self" } {
	if (facts && a.eventId) {
		const past = !!a.date && a.date.slice(0, 10) < localDay(now);
		const attended = past && !facts.owed.has(a.eventId);
		return { policy: facts.mode, ...(attended ? { attendedAt: new Date(`${a.date!.slice(0, 10)}T23:59:00`).toISOString() } : {}) };
	}
	const tap = attendedAt(folder, a.unit);
	return tap ? { attendedAt: tap } : {};
}
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
