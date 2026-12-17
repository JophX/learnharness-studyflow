/**
 * The StudyFlow bridge. StudyFlow (the student's Apps Script planner) plans the
 * work; this app is where it is studied. Two seams, both plain GET calls to
 * StudyFlow's own /exec endpoint, server-side (no browser CORS), using only
 * actions StudyFlow's own screens use (docs/STUDYFLOW_MERGE.md):
 *   read   get_cockpit_state  today's blocks (dayStream), open work (flightPlan, openTasks), exams
 *          get_courses        the course codes
 *   write  log_focus_session  minutes studied on a task/block (what StudyFlow's Focus finish sends)
 *          passport_record_step  a step done
 * Writes go through an outbox: a failed call waits and is retried, never lost.
 *   studyflow/settings.json   { execUrl }
 *   studyflow/outbox.json     calls not yet accepted
 *   studyflow/sent.jsonl      calls StudyFlow accepted, with its reply message
 *   study/sessions.jsonl      every study session finished here (also without StudyFlow)
 * StudyFlow's courses become folders here by themselves, so there is nothing to tie by hand.
 * "Studying now" is shared through study_now_set / study_now_clear / study_now_get: either app
 * shows what the other has running. It is a live signal, so a failed call is simply dropped.
 */

import { isCalendarLabel } from "../core/folder-role.ts";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import { ensureFolder, getFolder, getPlan, listFolders, updateFolderMeta } from "../store/folders.ts";
import { chatStore } from "../store/chats.ts";
import { catchUpItemOf } from "../core/catch-up.ts";
import { listDocs } from "../store/library.ts";
import { matchWorkDoc } from "../core/work-doc.ts";
import { partsOfPassport } from "../core/passport-patch.ts";
import { createQueue, type DeadItem, type FlushResult, type Queue, type QueueItem } from "./studyflow-outbox.ts";
import { relayKindOf } from "./studyflow-relay.ts";
import { matchSession, resolveTie } from "../core/session-match.ts";
import { REPLANNING } from "./studyflow-primer.ts";
import { blockClock, withClock } from "../core/studyflow-clock.ts";
import { studyflowCodeOf } from "../core/studyflow-tie.ts";

const DIR = () => path.join(PATHS.data, "studyflow");
const SETTINGS = () => path.join(DIR(), "settings.json");
const OUTBOX = () => path.join(DIR(), "outbox.json");
const SENT = () => path.join(DIR(), "sent.jsonl");
const DEAD = () => path.join(DIR(), "dead.json");
const DONE = () => path.join(DIR(), "outbox-done.json");
const SESSIONS = () => path.join(PATHS.data, "study", "sessions.jsonl");

export interface StudyflowSettings {
	execUrl?: string;
}

function readJson<T>(file: string, fallback: T): T {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return fallback;
	}
}
function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
	fs.renameSync(tmp, file);
}

export function studyflowSettings(): StudyflowSettings {
	return readJson<StudyflowSettings>(SETTINGS(), {});
}

/** Only a Google Apps Script web-app URL (or a local test server) is accepted. */
export function validExecUrl(url: string): boolean {
	try {
		const u = new URL(url);
		if (u.protocol === "https:" && u.hostname === "script.google.com" && /\/macros\/s\/[\w-]+\/exec$/.test(u.pathname)) return true;
		return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
	} catch {
		return false;
	}
}

export function saveStudyflowSettings(next: StudyflowSettings): StudyflowSettings {
	const execUrl = next.execUrl?.trim();
	if (execUrl && !validExecUrl(execUrl)) throw new Error("That is not a StudyFlow web-app address (https://script.google.com/macros/s/…/exec).");
	const value: StudyflowSettings = execUrl ? { execUrl } : {};
	writeJson(SETTINGS(), value);
	dropStudyflowCaches();
	emit("chats-changed", {});
	return value;
}

/**
 * Whether StudyFlow answers, from every call this app makes (F-F-09): when it last answered (a refusal is an answer too), and
 * since when calls fail to get one. A chat's context says "StudyFlow isn't answering" from this, not only from the plan read.
 */
const reach: { okAt?: number; failingSince?: number } = ((globalThis as typeof globalThis & { __lhSfReach?: { okAt?: number; failingSince?: number } }).__lhSfReach ??= {});
function reached<T>(p: Promise<T>): Promise<T> {
	return p.then((r) => { reach.okAt = Date.now(); reach.failingSince = undefined; return r; }, (e: unknown) => {
		if (e instanceof StudyflowRefusal || e instanceof StudyflowBusy) { reach.okAt = Date.now(); reach.failingSince = undefined; } else reach.failingSince ??= Date.now();
		throw e;
	});
}
/** StudyFlow is not answering now: its last call failed with no answer since. `lastOkAt`: when it last answered, else `fallback`. */
export function studyflowNotAnswering(fallback?: string): { lastOkAt: string } | null {
	if (reach.failingSince === undefined) return null;
	const at = reach.okAt !== undefined ? new Date(reach.okAt).toISOString() : fallback;
	return at ? { lastOkAt: at } : null;
}
/** Test seam: forget what was seen of StudyFlow's reachability. */
export function resetStudyflowReach(): void { reach.okAt = undefined; reach.failingSince = undefined; }

/** One GET to StudyFlow. Apps Script answers with a redirect to googleusercontent; fetch follows it. */
function call(action: string, params: Record<string, string | number | undefined> = {}, timeoutMs = 45_000): Promise<Record<string, unknown>> {
	return reached(callOnce(action, params, timeoutMs));
}
async function callOnce(action: string, params: Record<string, string | number | undefined>, timeoutMs: number): Promise<Record<string, unknown>> {
	const execUrl = studyflowSettings().execUrl;
	if (!execUrl) throw new Error("StudyFlow is not connected.");
	const url = new URL(execUrl);
	url.searchParams.set("action", action);
	for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
	const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
	const text = await res.text();
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new Error(`StudyFlow did not answer with data (HTTP ${res.status}). Is the address right and the web app deployed for "Anyone"?`);
	}
	if (!res.ok) throw new Error(`StudyFlow answered HTTP ${res.status}.`);
	if (body.status === "forbidden") throw new StudyflowForbidden(String(body.message ?? body.error ?? "StudyFlow refused the call."));
	if (body.status === "error") throw refusal(String(body.message ?? body.error ?? "StudyFlow refused the call."));
	throwIfBusy(body);
	return body;
}

/** An error StudyFlow itself answered (as opposed to a network failure): retrying the same call cannot help. */
export class StudyflowRefusal extends Error {}
/**
 * StudyFlow answered "busy, nothing was changed": its one script lock was held (a replan holds it 30-60 s). Not a refusal
 * and not a lost answer: the call certainly did not run, so it is sent again later, with no read-back first (S11,
 * 2026-11-11: such an answer used to pass as a success, and the outbox counted the write as sent).
 */
export class StudyflowBusy extends Error {}
/** A busy answer, at the top (passport writes, _runLocked) or inside `result` (reflect_session's older envelope). */
export function isBusyAnswer(body: Record<string, unknown> | null | undefined): boolean {
	if (!body || typeof body !== "object") return false;
	if (body.status === "busy" || body.busy === true) return true;
	const inner = body.result as Record<string, unknown> | null | undefined;
	return Boolean(inner && typeof inner === "object" && (inner.status === "busy" || inner.busy === true));
}
function throwIfBusy(body: Record<string, unknown>): void {
	if (!isBusyAnswer(body)) return;
	const inner = body.result as Record<string, unknown> | undefined;
	throw new StudyflowBusy(String(body.message ?? inner?.message ?? "StudyFlow was busy; nothing was changed."));
}
/** StudyFlow answered "forbidden": it does not take this call over HTTP (an admin action, or a version not deployed yet). */
export class StudyflowForbidden extends StudyflowRefusal {}
const refusal = (m: string) => new StudyflowRefusal(m);

/** Forget every cached read, so the next one asks StudyFlow (after any write, or when its data changed). */
/** Bumped with every cache drop, so a reader that keeps its own cache of StudyFlow facts (course-facts.ts) can tell when to read again. */
export function studyflowGeneration(): number { return gen.n; }
/** `droppedAt`: when the caches were last dropped. A snapshot on disk older than that predates a write or a change and is never served as the plan. */
const gen: { n: number; droppedAt?: number } = ((globalThis as typeof globalThis & { __lhSfGen?: { n: number; droppedAt?: number } }).__lhSfGen ??= { n: 0 });
/** The sitting each folder is aiming at (ms), set from the course facts. Without one the sync takes the earliest upcoming exam. */
const aimed: Map<string, number> = ((globalThis as typeof globalThis & { __lhSfAim?: Map<string, number> }).__lhSfAim ??= new Map());
export function setAimedSitting(slug: string, ms: number | null): void { if (ms === null) aimed.delete(slug); else aimed.set(slug, ms); }

export function dropStudyflowCaches(): void {
	gen.n++;
	gen.droppedAt = Date.now();
	sfMem.cache = null;
	sfMem.nowCache = null;
	// A read already on its way started before the change: it is not waited on, and it does not refill the caches (generation check).
	sfMem.refreshing = null;
	rangeCache = null;
	rangeReads.clear();
}

/** A disk snapshot written at `mtimeMs` still stands: no write or change happened in this process since it was taken. */
const snapshotStands = (mtimeMs: number): boolean => !gen.droppedAt || mtimeMs > gen.droppedAt;

/** The same call, for the modules that read more of StudyFlow (attendance, lecture mode, the day stream). */
export const studyflowCall = call;

// ─── Reading the plan ───────────────────────────────────────────────────

export interface StudyflowBlock {
	id: string;
	title: string;
	course: string;
	startMs: number;
	endMs: number;
	durationMin: number;
	taskId?: string;
	status?: string;
	kind: "study" | "lecture" | "exam" | "deadline" | "event" | "other";
	isPast: boolean;
	isActive: boolean;
	folder?: string;
	/** Its work is completed in StudyFlow. */
	done?: boolean;
	/** The folder's document the work is about ("Övning 1" -> "RT1101 Övning 1 - …"), when the titles say so. */
	doc?: { id: string; title: string };
	/** How the block went, as told in either app (StudyFlow's reflect_session: "flow", "stuck", "done"). */
	reflection?: string;
}

export interface StudyflowWork {
	taskId: string;
	course: string;
	title: string;
	remainingHours?: number;
	daysLeft?: number;
	/** The real due timestamp (openTasks.dueAtMs); daysLeft is a rounded, drifting view of it. */
	dueAtMs?: number;
	kind?: string;
	status?: string;
	/** The passport step behind the task, to tick when it is done here. */
	passport?: { courseId: string; nodeId: string; label?: string };
	folder?: string;
	doc?: { id: string; title: string };
}

export interface StudyflowToday {
	connected: boolean;
	ok: boolean;
	error?: string;
	fetchedAt?: string;
	/** The newest read failed, so these blocks are the last good ones (read at lastOkAt): never shown as a plain, current plan or as "nothing here". */
	stale?: { error: string; lastOkAt: string };
	/** The answer is the last good read (from the snapshot on disk) while a newer read is under way: ask again in a few seconds. */
	refreshing?: boolean;
	/** The local date (YYYY-MM-DD) these blocks are "today" for. A read for another date is never served as today. */
	day?: string;
	blocks: StudyflowBlock[];
	work: StudyflowWork[];
	exams: StudyflowBlock[];
	courses: string[];
	/** Course code -> folder slug, as matched now. */
	courseFolders: Record<string, string>;
	outbox: number;
}

// StudyFlow's caches live on globalThis (like the other server registries): the instrumentation prewarm and the routes are
// separate module instances in Next, and must read one cache.
type SfMem = { cache: { at: number; value: StudyflowToday } | null; nowCache: { at: number; value: StudyNow | null } | null; refreshing: Promise<unknown> | null; nowRefreshing: Promise<unknown> | null };
const sfMem: SfMem = ((globalThis as typeof globalThis & { __lhStudyflow?: SfMem }).__lhStudyflow ??= { cache: null, nowCache: null, refreshing: null, nowRefreshing: null });

const cleanTitle = (t: string) => t.replace(/^[^\p{L}\p{N}[]+/u, "").replace(/^\[[A-Z]+\]\s*/, "").trim();

/** Course codes matched to folders: the folder's own tie first, then by name. */
export function courseFolderMap(codes: readonly string[]): Record<string, string> {
	const folders = listFolders();
	const out: Record<string, string> = {};
	for (const code of codes) {
		const tied = folders.find((f) => f.studyflowCode?.toUpperCase() === code.toUpperCase())
			?? folders.find((f) => f.studyflowCourse?.toUpperCase() === code.toUpperCase());
		const named = folders.find((f) => {
			const t = f.title.toUpperCase();
			const c = code.toUpperCase();
			return t === c || t.split(/[^A-ZÅÄÖ0-9]+/).includes(c) || t.replace(/[^A-ZÅÄÖ0-9]/g, "").startsWith(c);
		});
		const hit = tied ?? named;
		if (hit) out[code] = hit.slug;
	}
	return out;
}

/** The names StudyFlow may give a course's code in a course row; `code` first. */
const CODE_FIELDS = ["code", "courseCode", "courseId"] as const;
const NAME_FIELDS = ["name", "displayName", "course", "title"] as const;

/**
 * Course rows from StudyFlow ({code, name}): a folder without a `studyflowCode` that matches a row by name (its
 * studyflowCourse or title) or by the code itself gets the code, so the passport write can find its course.
 * Returns the slugs stamped. Rows that are plain strings carry no separate code and stamp nothing.
 */
export function stampCourseCodes(rows: readonly unknown[]): string[] {
	const stamped: string[] = [];
	for (const row of rows) {
		if (!row || typeof row !== "object") continue;
		const r = row as Record<string, unknown>;
		const code = CODE_FIELDS.map((k) => r[k]).find((v): v is string => typeof v === "string" && v.trim() !== "")?.trim();
		if (!code) continue;
		const names = NAME_FIELDS.map((k) => r[k]).filter((v): v is string => typeof v === "string" && v.trim() !== "");
		const hit = listFolders().find((f) => !f.studyflowCode && [code, ...names].some((n) => sameName(f.studyflowCourse, n) || sameName(f.title, n)));
		if (!hit) continue;
		updateFolderMeta(hit.slug, { studyflowCode: code });
		stamped.push(hit.slug);
	}
	return stamped;
}

export interface CourseRename { courseCode: string; from: string; to: string; atMs: number }

const sameName = (a: string | undefined, b: string) => Boolean(a) && a!.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * StudyFlow renamed courses: the course CODE stays, the name changes. A folder follows its course by code
 * (stored on the folder); an old folder without a code is found by the old name once and gets the code.
 * studyflowCourse becomes the new name, and so does the display title when it was the old name.
 * Per code only the latest rename counts, so replaying an old list never undoes a newer rename.
 * Returns the slugs changed.
 */
export function applyCourseRenames(renames: readonly CourseRename[]): string[] {
	const latest = new Map<string, CourseRename>();
	for (const r of renames) {
		if (!r.courseCode || !r.to) continue;
		const key = r.courseCode.toUpperCase();
		if (!latest.has(key) || r.atMs >= latest.get(key)!.atMs) latest.set(key, r);
	}
	const changed: string[] = [];
	for (const r of latest.values()) {
		const folders = listFolders();
		const hit = folders.find((f) => sameName(f.studyflowCode, r.courseCode)) ?? folders.find((f) => !f.studyflowCode && sameName(f.studyflowCourse, r.from));
		if (!hit) continue;
		const retitle = sameName(hit.title, r.from) || sameName(hit.title, hit.studyflowCourse ?? "");
		// A rename asked for here is done once StudyFlow has it: the waiting marker goes, the title follows StudyFlow.
		const settled = Boolean(hit.pendingRename) && sameName(hit.pendingRename!.to, r.to);
		if (!settled && sameName(hit.studyflowCode, r.courseCode) && sameName(hit.studyflowCourse, r.to) && (!retitle || sameName(hit.title, r.to))) continue;
		updateFolderMeta(hit.slug, { studyflowCode: r.courseCode, studyflowCourse: r.to, ...(retitle || settled ? { title: r.to } : {}), ...(settled ? { pendingRename: null } : {}) });
		changed.push(hit.slug);
	}
	return changed;
}

/** Ask StudyFlow for its course renames and apply them. A StudyFlow without the read, or offline, changes nothing. */
export async function syncCourseRenames(): Promise<string[]> {
	if (!studyflowSettings().execUrl) return [];
	try {
		const reply = await call("course_renames_get");
		const list = Array.isArray(reply.renames) ? (reply.renames as Record<string, unknown>[]) : [];
		const changed = applyCourseRenames(list.map((r) => ({ courseCode: String(r.courseCode ?? ""), from: String(r.from ?? ""), to: String(r.to ?? ""), atMs: Number(r.atMs ?? 0) })));
		if (changed.length) dropStudyflowCaches();
		renameReadError = null;
		return changed;
	} catch (e) {
		// Not silent: the relay status shows it (a StudyFlow without the read answers "Unknown action", which is no error here).
		const m = e instanceof Error ? e.message : String(e);
		renameReadError = /unknown action/i.test(m) ? null : m;
		return [];
	}
}
let renameReadError: string | null = null;
/** Why the last read of StudyFlow's course renames failed, if it did. */
export function courseRenameReadError(): string | null { return renameReadError; }

/** Every StudyFlow course has a folder here: one that matches is tied to it, a missing one is made. */
export function ensureCourseFolders(codes: readonly string[]): boolean {
	const known = courseFolderMap(codes);
	let made = false;
	for (const code of codes) {
		if (known[code]) continue;
		updateFolderMeta(ensureFolder(code), { studyflowCourse: code });
		made = true;
	}
	return made;
}

function kindOf(type: unknown, sfKind: unknown): StudyflowBlock["kind"] {
	if (type === "study_block") return "study";
	if (type === "lecture" || type === "handledning") return "lecture";
	if (type === "exam") return "exam";
	if (type === "assignment" || sfKind === "deadline") return "deadline";
	return "other";
}

/**
 * StudyFlow is the calendar: the sitting the learner is aiming at becomes the tied folder's exam date (review puts that
 * course first as it gets close). It is the only source of the date. The sitting aimed at is the one course-facts.ts read from
 * the passport (next open attempt: the resit once the first chance is past, failed or missed); without that, the date already
 * kept while it is still upcoming, else the earliest upcoming exam.
 */
export function syncExamDates(exams: readonly { course: string; startMs: number; folder?: string }[]): string[] {
	const changed: string[] = [];
	const next = new Map<string, number>();
	for (const e of exams) if (e.folder && (!next.has(e.folder) || e.startMs < next.get(e.folder)!)) next.set(e.folder, e.startMs);
	const folders = new Map(listFolders().map((f) => [f.slug, f]));
	const dayOfMs = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
	for (const [slug, ms] of aimed) { if (folders.has(slug) && ms >= Date.now() - 12 * 3_600_000) next.set(slug, ms); }
	for (const e of exams) {
		const f = e.folder ? folders.get(e.folder) : undefined;
		// Keep a date already chosen while it is still one of the upcoming exams: a restart must not swap it for an earlier sitting.
		if (f && e.folder && !aimed.has(e.folder) && f.examSource === "studyflow" && f.examDate === dayOfMs(e.startMs)) next.set(e.folder, e.startMs);
	}
	for (const [slug, ms] of next) {
		const f = folders.get(slug);
		if (!f) continue;
		const d = new Date(ms);
		const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
		if (f.examDate === date && f.examSource === "studyflow") continue;
		if (updateFolderMeta(slug, { examDate: date, examSource: "studyflow" })) changed.push(slug);
	}
	if (changed.length) emit("chats-changed", {});
	return changed;
}

/**
 * A day-stream entry as a block, the learner's own timed events included: StudyFlow types them "personal", which toBlock files
 * as "other" (not studyable), and they come out as kind "event" so Today shows them as fixed items and the assistant plans around
 * them. Shared by the day read and the range read, so the two can never disagree about what the day holds (class C12).
 */
export function streamBlock(raw: Record<string, unknown>): StudyflowBlock {
	const b = toBlock(raw);
	return b.kind === "other" && raw.type === "personal" && !raw.isAllDay && !raw.allDay ? { ...b, kind: "event" } : b;
}

export const toBlock = (b: Record<string, unknown>): StudyflowBlock => ({
	id: String(b.id ?? ""),
	title: cleanTitle(String(b.title ?? "")),
	course: String(b.course ?? ""),
	startMs: Number(b.startMs ?? 0),
	endMs: Number(b.endMs ?? 0),
	durationMin: Number(b.durationMin ?? Math.round((Number(b.endMs ?? 0) - Number(b.startMs ?? 0)) / 60000)),
	...(b.taskId ? { taskId: String(b.taskId) } : {}),
	...(b.status ? { status: String(b.status) } : {}),
	...(typeof b.reflection === "string" && b.reflection ? { reflection: b.reflection } : {}),
	kind: kindOf(b.type, b.sfKind),
	isPast: Boolean(b.isPast),
	isActive: Boolean(b.isActive),
});

/** Today with nothing read from StudyFlow: folders tied to a course still map when it is offline, so a /study link opens the right folder. */
function emptyToday(): StudyflowToday {
	const execUrl = studyflowSettings().execUrl;
	const tiedCodes = listFolders().map((f) => studyflowCodeOf(f)).filter((c): c is string => Boolean(c));
	return { connected: Boolean(execUrl), ok: false, blocks: [], work: [], exams: [], courses: [], courseFolders: courseFolderMap(tiedCodes), outbox: readOutbox().length };
}

/**
 * Stale-while-revalidate (TTL 120 s): a fresh cache answers at once; an expired one answers at once too while ONE background
 * refresh runs (concurrent callers share it); only a missing cache waits, and `force` (the refresh button, ?fresh=1) always waits for a read.
 */
export async function studyflowToday(force = false, now = new Date()): Promise<StudyflowToday> {
	// Whatever path answered (memory, disk, a fresh read), its time-derived fields are true at this moment (core/studyflow-clock.ts).
	return withClock(await readToday(force, now), now.getTime());
}

async function readToday(force: boolean, now: Date): Promise<StudyflowToday> {
	const execUrl = studyflowSettings().execUrl;
	// Reading StudyFlow again ("refresh") is also the retry for what waits to be sent.
	if (force && execUrl && readOutbox().length) await flushOutbox();
	const outbox = readOutbox().length;
	if (!execUrl) return emptyToday();
	if (!force && sfMem.cache && isForDay(sfMem.cache.value, now)) {
		if (Date.now() - sfMem.cache.at >= TODAY_TTL_MS) void refreshToday(now);
		return { ...sfMem.cache.value, outbox };
	}
	// Cold memory (a restart) but today's last good read is on disk: show it at once and read again in the background,
	// never a 20 s wait for a plan the learner already has (F-A-14). A forced read still waits.
	if (!force) {
		const last = lastGoodToday(now);
		if (last) { void refreshToday(now).catch(() => undefined); return { ...last, outbox, refreshing: true }; }
	}
	return refreshToday(now);
}

/** Today's last good read from the snapshot on disk, when it is for today and no write or change happened since it was taken. */
function lastGoodToday(now: Date): StudyflowToday | null {
	const disk = readJson<StudyflowToday | null>(SNAPSHOT(), null);
	if (!disk?.ok || !isForDay(disk, now)) return null;
	let at = 0;
	try { at = fs.statSync(SNAPSHOT()).mtimeMs; } catch { return null; }
	if (!snapshotStands(at)) return null;
	return withClock(disk, now.getTime());
}

const TODAY_TTL_MS = 120_000;

/** The local calendar date of `d`, YYYY-MM-DD. */
export function localDay(d: Date): string {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Was this read made for the local date of `now`? Old snapshots without a stamp use their fetch time. */
export function isForDay(v: StudyflowToday, now: Date): boolean {
	const day = v.day ?? (v.fetchedAt ? localDay(new Date(v.fetchedAt)) : "");
	return day === localDay(now);
}

/** One StudyFlow read at a time: callers share the in-flight one. */
function refreshToday(now: Date): Promise<StudyflowToday> {
	if (sfMem.refreshing) return sfMem.refreshing as Promise<StudyflowToday>;
	const p: Promise<StudyflowToday> = loadToday(now).finally(() => { if (sfMem.refreshing === p) sfMem.refreshing = null; });
	sfMem.refreshing = p;
	return p;
}

async function loadToday(now: Date): Promise<StudyflowToday> {
	const startedGen = gen.n;
	const execUrl = studyflowSettings().execUrl;
	const outbox = readOutbox().length;
	const empty = emptyToday();
	try {
		const [cockpit, coursesReply] = await Promise.all([call("get_cockpit_state"), call("get_courses").catch(() => ({ courses: [] }))]);
		const start = new Date(now); start.setHours(0, 0, 0, 0);
		const end = new Date(start); end.setDate(end.getDate() + 1);
		const stream = Array.isArray(cockpit.dayStream) ? (cockpit.dayStream as Record<string, unknown>[]) : [];
		const all = stream.map(streamBlock).filter((b) => b.kind !== "other");
		const blocks = all.filter((b) => b.startMs >= start.getTime() && b.startMs < end.getTime());
		const exams = stream.filter((b) => b.type === "exam" && Number(b.startMs) >= now.getTime()).map(toBlock).sort((a, b) => a.startMs - b.startMs);
		const tasks = Array.isArray(cockpit.openTasks) ? (cockpit.openTasks as Record<string, unknown>[]) : [];
		const dueOf = new Map(tasks.map((t) => [String(t.id), Number(t.dueAtMs)]));
		const passportOf = new Map(tasks.map((t) => [String(t.id), t.passport as { courseId?: string; nodeId?: string; label?: string } | undefined]));
		const flight = Array.isArray(cockpit.flightPlan) ? (cockpit.flightPlan as Record<string, unknown>[]) : [];
		const completed = new Set(flight.filter((w) => w.isCompleted).map((w) => String(w.taskId)));
		const work: StudyflowWork[] = flight.filter((w) => !w.isCompleted).map((w) => {
			const p = passportOf.get(String(w.taskId));
			return {
				taskId: String(w.taskId ?? ""), course: String(w.course ?? ""), title: cleanTitle(String(w.title ?? "")),
				...(w.remainingHours !== undefined ? { remainingHours: Number(w.remainingHours) } : {}),
				...(w.daysLeft !== undefined ? { daysLeft: Number(w.daysLeft) } : {}),
				...(Number.isFinite(dueOf.get(String(w.taskId))) && dueOf.get(String(w.taskId))! > 0 ? { dueAtMs: dueOf.get(String(w.taskId))! } : {}),
				...(w.kind ? { kind: String(w.kind) } : {}),
				...(w.status ? { status: String(w.status) } : {}),
				...(p?.courseId && p.nodeId ? { passport: { courseId: p.courseId, nodeId: p.nodeId, ...(p.label ? { label: p.label } : {}) } } : {}),
			};
		});
		// Codes: get_courses `courseRows` [{code, name}] (newer StudyFlow) and the cockpit's `containers[]` {courseCode, displayName} (live now).
		stampCourseCodes([
			...(Array.isArray((coursesReply as Record<string, unknown>).courseRows) ? ((coursesReply as Record<string, unknown>).courseRows as unknown[]) : []),
			...(Array.isArray(cockpit.containers) ? (cockpit.containers as unknown[]) : []),
			...(Array.isArray(coursesReply.courses) ? coursesReply.courses : []),
		]);
		const codes = [...new Set([
			...((Array.isArray(coursesReply.courses) ? coursesReply.courses : []) as unknown[]).map((c) => (typeof c === "string" ? c : String((c as { code?: string; id?: string }).code ?? (c as { id?: string }).id ?? ""))),
			// A personal calendar event (sleep, a meeting) names a calendar, not a course: it never makes a course or a folder.
			...blocks.filter((b) => b.kind !== "event").map((b) => b.course), ...work.map((w) => w.course), ...exams.map((e) => e.course),
		].filter((c) => c && c !== "General" && !isCalendarLabel(c)))];
		const renamed = (await syncCourseRenames()).length > 0;
		const madeFolders = ensureCourseFolders(codes) || renamed;
		const courseFolders = courseFolderMap(codes);
		const docs = listDocs();
		const withFolder = <T extends { course: string; title: string }>(x: T): T & { folder?: string; doc?: { id: string; title: string } } => {
			const folder = courseFolders[x.course];
			if (!folder) return x;
			const doc = matchWorkDoc(x.title, docs.filter((d) => d.folder === folder));
			return { ...x, folder, ...(doc ? { doc: { id: doc.id, title: doc.title } } : {}) };
		};
		// A block that names no task belongs to the course's most urgent open work.
		for (const b of all) {
			if ((b.taskId && completed.has(b.taskId)) || /^(done|completed)$/i.test(b.status ?? "")) b.done = true;
			if (!b.taskId && b.kind === "study") {
				const w = work.filter((x) => x.course === b.course).sort((x, y) => (x.daysLeft ?? 999) - (y.daysLeft ?? 999))[0];
				if (w && cleanTitle(b.title).includes(w.title)) b.taskId = w.taskId;
			}
		}
		const value: StudyflowToday = {
			connected: true, ok: true, fetchedAt: new Date().toISOString(), day: localDay(start),
			blocks: blocks.map(withFolder).sort((a, b) => a.startMs - b.startMs), work: work.map(withFolder), exams: exams.map(withFolder),
			courses: codes, courseFolders, outbox,
		};
		syncExamDates(value.exams);
		// The caches were dropped while this read ran (a write, a change): it may hold the plan from before, so it fills nothing.
		if (gen.n !== startedGen) return value;
		sfMem.cache = { at: Date.now(), value };
		// T2 (docs 3.2) is not run from here: a view read (Today's start) never starts the planner. The quiet pump does (studyflow-pump.ts).
		// The snapshot of today's stream, kept beside the day's snapshot, same rules (other ranges: studyflowRangeFor).
		rangeCache = { at: Date.now(), blocks: all.map(withFolder).sort((a, b) => a.startMs - b.startMs) };
		try { writeJson(SNAPSHOT(), value); writeJson(RANGE_SNAPSHOT(), rangeCache.blocks); } catch { /* the snapshot only speeds the next start */ }
		if (madeFolders) emit("chats-changed", {});
		return value;
	} catch (e) {
		const error = e instanceof Error ? e.message : String(e);
		// A failed read never turns the last good plan into a false empty: it is kept, marked stale with when it was read.
		const last = sfMem.cache?.value ?? readJson<StudyflowToday | null>(SNAPSHOT(), null);
		if (last?.ok && isForDay(last, now)) {
			const kept: StudyflowToday = { ...last, outbox, stale: { error, lastOkAt: last.stale?.lastOkAt ?? last.fetchedAt ?? new Date().toISOString() } };
			if (gen.n === startedGen) sfMem.cache = { at: Date.now(), value: kept };
			return kept;
		}
		return { ...empty, error };
	}
}

const SNAPSHOT = () => path.join(DIR(), "last-today.json");
const RANGE_SNAPSHOT = () => path.join(DIR(), "last-range.json");
let rangeCache: { at: number; blocks: StudyflowBlock[] } | null = null;

/**
 * A calendar read on an earlier day still tells what happened (blocks before today), but its plan for today and after is out of date
 * (StudyFlow re-plans every day): those blocks are dropped until a read of today lands.
 */
export function rangeForDay<T extends { startMs: number }>(blocks: readonly T[], readAtMs: number, now: Date): T[] {
	if (localDay(new Date(readAtMs)) === localDay(now)) return [...blocks];
	const today0 = new Date(now); today0.setHours(0, 0, 0, 0);
	return blocks.filter((b) => b.startMs < today0.getTime());
}


/**
 * The calendar around today (what the plain get_cockpit_state read holds: TODAY's stream only; any other range is
 * studyflowRangeFor), without waiting for StudyFlow:
 * the last good read, blocks over since then marked past, while a refresh runs. `waitMs` lets a first read finish when
 * there is none yet. `covers` is what the stream actually spans, so a reader can tell "nothing planned" from "not read".
 */
export async function studyflowRange(now = new Date(), waitMs = 0): Promise<{ blocks: StudyflowBlock[]; stale: boolean; connected: boolean; fetchedAt?: string; down?: { lastOkAt: string } }> {
	const connected = Boolean(studyflowSettings().execUrl);
	if (!connected) return { blocks: [], stale: false, connected };
	let quick = studyflowQuick(now);
	// A chat is about to answer from this read. A refresh under way, or else one cheap look (its data epoch) when StudyFlow has
	// not answered in the last 10 s, gets a short wait: a dead server fails at once, so the first reply after StudyFlow went
	// down already says so (F-C-05; F-F-09: the plan read was under 2 minutes old, so nothing asked and the reply gave the
	// plan with no warning). Never longer than 1.5 s; a live StudyFlow's answer just lands in the background.
	if (waitMs > 0 && !quick.value?.stale && !studyflowNotAnswering()) {
		const look = quick.stale && sfMem.refreshing ? sfMem.refreshing : Date.now() - (reach.okAt ?? 0) > 10_000 ? checkStudyflowEpoch() : null;
		if (look) {
			await Promise.race([look.catch(() => undefined), new Promise((r) => setTimeout(r, Math.min(waitMs, 1500)))]);
			quick = studyflowQuick(now);
		}
	}
	const downAt = quick.value?.stale?.lastOkAt ?? studyflowNotAnswering(quick.value?.fetchedAt ?? undefined)?.lastOkAt;
	const down = downAt ? { down: { lastOkAt: downAt } } : {};
	const read = (): StudyflowBlock[] | null => {
		if (rangeCache) return rangeForDay(rangeCache.blocks, rangeCache.at, now);
		const disk = readJson<StudyflowBlock[] | null>(RANGE_SNAPSHOT(), null);
		if (!disk) return null;
		let at = 0;
		try { at = fs.statSync(RANGE_SNAPSHOT()).mtimeMs; } catch { /* unknown age: treated as an old read */ }
		// Taken before a write or a change made since: it would show moved blocks in their old places (or both), so it is not used.
		if (!snapshotStands(at)) return null;
		return rangeForDay(disk, at, now);
	};
	let blocks = read();
	if (!blocks && waitMs > 0 && sfMem.refreshing) {
		await Promise.race([sfMem.refreshing, new Promise((r) => setTimeout(r, waitMs))]);
		blocks = read();
	}
	return { blocks: (blocks ?? []).map((b) => blockClock(b, now.getTime())), stale: quick.stale || !rangeCache || Date.now() - rangeCache.at >= 120_000, connected, ...(quick.value?.fetchedAt ? { fetchedAt: quick.value.fetchedAt } : {}), ...down };
}

/**
 * StudyFlow's day without waiting for it (Apps Script takes about 7 s): the fresh cache, else the last good read
 * (memory or disk, blocks over since then marked past) while a refresh runs in the background. null: never read yet.
 */
export function studyflowQuick(now = new Date()): { value: StudyflowToday | null; stale: boolean } {
	if (!studyflowSettings().execUrl) return { value: null, stale: false };
	if (sfMem.cache && isForDay(sfMem.cache.value, now) && Date.now() - sfMem.cache.at < 120_000) return { value: withClock({ ...sfMem.cache.value, outbox: readOutbox().length }, now.getTime()), stale: false };
	void refreshToday(now);
	const last = sfMem.cache?.value ?? readJson<StudyflowToday | null>(SNAPSHOT(), null);
	// A read from another day is not today's plan: nothing until the new read lands.
	if (!last?.ok || !isForDay(last, now)) return { value: null, stale: true };
	return { value: withClock(last, now.getTime()), stale: true };
}

// ─── Writing progress back ──────────────────────────────────────────────

/** One write waiting for StudyFlow (studyflow-outbox.ts). */
export type OutboxItem = QueueItem;
export type { DeadItem, FlushResult };

type OutboxMem = { dir: string; q: Queue } | null;
const outboxMem: { v: OutboxMem } = ((globalThis as typeof globalThis & { __lhSfOutbox?: { v: OutboxMem } }).__lhSfOutbox ??= { v: null });

/** Params as a GET carries them: structures as JSON text, booleans as words, nothing empty. */
const wireParams = (p: Record<string, unknown>): Record<string, string | number> => Object.fromEntries(Object.entries(p).flatMap(([k, v]) =>
	v === undefined || v === null || v === "" ? [] : [[k, typeof v === "number" ? v : typeof v === "object" ? JSON.stringify(v) : String(v)]]));

/** Every item this outbox sent, oldest first (the sent log). */
export function sentItems(): QueueItem[] {
	try { return fs.readFileSync(SENT(), "utf8").split(/\r?\n/).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as QueueItem]; } catch { return []; } }); } catch { return []; }
}

/** The request certainly never got to be run (nothing was listening, the name did not resolve) or StudyFlow answered with an HTTP error: not an unanswered attempt. */
export function neverLeft(e: unknown): boolean {
	if (e instanceof StudyflowBusy) return true; // answered, and nothing was changed
	const code = (e as { cause?: { code?: string }; code?: string } | null)?.cause?.code ?? (e as { code?: string } | null)?.code;
	return code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ERR_INVALID_URL" || /not connected|answered HTTP \d{3}|\(HTTP \d{3}\)/i.test(String((e as Error | null)?.message ?? ""));
}

async function sendQueued(item: QueueItem): Promise<Record<string, unknown>> {
	// A stable requestId per item (its id) when StudyFlow's catalog takes one, so StudyFlow itself dedupes a repeat.
	if (item.params.requestId === undefined && (await (await import("./studyflow-landed.ts")).acceptsRequestId(item.action))) item = { ...item, params: { ...item.params, requestId: item.id } };
	// `admin` is only what older queued items carry: they were POSTs, and StudyFlow no longer asks the app for a key.
	const reply = item.admin || item.method === "post"
		? await post(item.action, item.params, REPLANNING.has(item.action) ? 90_000 : 60_000)
		: await call(item.action, wireParams(item.params), REPLANNING.has(item.action) ? 90_000 : 45_000); // a write that replans takes 30-60 s on StudyFlow's side
	if (reply.ok === false) throw new StudyflowRefusal(String(reply.message ?? `StudyFlow did not do ${item.action}.`));
	return reply;
}

/**
 * The one outbox: every app write to StudyFlow (a finished session's minutes and ticks, a lesson's passport step, an exam
 * date, a rename, the assistant's idempotent writes, course-page work) waits here until StudyFlow takes it. Retried on the
 * relay timer (studyflow-pump.ts), on every refresh and when StudyFlow's data changes; a refusal is dead-lettered and shown.
 */
export function studyflowOutbox(): Queue {
	if (outboxMem.v?.dir === DIR()) return outboxMem.v.q;
	// Items queued before groups existed: a session's minutes and step ("<id>-log", "<id>-step") stay one ordered group.
	const legacy = readJson<unknown>(OUTBOX(), null);
	if (Array.isArray(legacy) && legacy.some((x) => x && typeof x === "object" && !("group" in x) && /-(log|step)$/.test(String((x as { id?: unknown }).id)))) {
		writeJson(OUTBOX(), legacy.map((x: Record<string, unknown>) => ("group" in x || !/-(log|step)$/.test(String(x.id)) ? x : { ...x, group: String(x.id).replace(/-(log|step)$/, "") })));
	}
	const q = createQueue({
		file: OUTBOX(), deadFile: DEAD(), sentFile: SENT(), doneFile: DONE(),
		connected: () => Boolean(studyflowSettings().execUrl),
		send: sendQueued,
		isRefusal: (e) => e instanceof StudyflowRefusal,
		notSent: neverLeft,
		verify: async (item) => (await import("./studyflow-landed.ts")).landedState(item),
		holdOff: (e) => e instanceof StudyflowForbidden,
		revive: (d) => /forbidden|unauthori[sz]ed|owner key|admin key/i.test(`${d.reason} ${d.lastError ?? ""}`),
		// Our own write moved StudyFlow's epoch: remember it, so it is not taken for a change made elsewhere.
		afterSend: (_item, reply) => adoptEpoch(reply),
		afterFlush: (results) => {
			dropStudyflowCaches();
			// Pages listing sessions ("waiting for StudyFlow") refresh when something got through or stopped for good.
			if (results.some((r) => r.ok || r.dead)) emit("chats-changed", {});
		},
	});
	outboxMem.v = { dir: DIR(), q };
	return q;
}

const readOutbox = (): OutboxItem[] => studyflowOutbox().items();

export interface StudySession {
	id: string;
	at: string;
	minutes: number;
	folder?: string;
	label: string;
	doc?: string;
	chat?: string;
	/** Measured by the server from the conversation: the study session (a stretch of the chat) these minutes belong to. */
	seg?: string;
	studyflow?: {
		taskId?: string; blockId?: string; course?: string; stepDone?: { courseId: string; nodeId: string };
		/** The block was done: tick it in StudyFlow. */
		blockDone?: boolean;
		/** The whole piece of work is finished: complete the task in StudyFlow. */
		taskDone?: boolean;
		/** How it went, for the block. */
		reflection?: "flow" | "stuck";
		/** The tie was found by course and time, not chosen. */
		matched?: true;
	};
	/** Set by studySessions: some of this session's StudyFlow writes still wait in the outbox. */
	waiting?: boolean;
}

export interface SessionProgress {
	/** Lessons touched in this chat: done, or still being worked on. */
	lessons: { id: string; title: string; status: "doing" | "done"; hours: number }[];
	/** Planned hours of the lessons finished, against the minutes given. */
	earnedHours: number;
	minutes: number;
	/** Earned hours per hour spent (1 = on plan, above 1 = faster than planned). */
	ratio: number | null;
	/** Everything advanced is done, so the passport step can be preselected. */
	stepSuggested: boolean;
}

/** What a session got done: the folder's lessons marked in this chat, their planned hours against the minutes spent. */
export function sessionProgress(folder: string | undefined, chat: string | undefined, minutes: number): SessionProgress {
	const f = folder && chat ? getFolder(folder) : null;
	const lessons = (f?.lessons ?? []).filter((l) => l.chatId === chat && (l.status === "done" || l.status === "doing")).map((l) => ({
		id: l.id, title: l.title, status: l.status as "doing" | "done", hours: Number.parseFloat(l.hours.replace(",", ".")) || 0,
	}));
	const earnedHours = lessons.filter((l) => l.status === "done").reduce((a, l) => a + l.hours, 0);
	return { lessons, earnedHours, minutes, ratio: minutes > 0 && earnedHours > 0 ? Math.round((earnedHours * 600) / minutes) / 10 : null, stepSuggested: lessons.length > 0 && lessons.every((l) => l.status === "done") };
}

/** Today's read without asking StudyFlow (memory, else the snapshot on disk); null when none is for today. */
function peekToday(now: Date): StudyflowToday | null {
	const v = sfMem.cache?.value ?? readJson<StudyflowToday | null>(SNAPSHOT(), null);
	return v?.ok && isForDay(v, now) ? withClock(v, now.getTime()) : null;
}

/**
 * The StudyFlow tie of a finished session. A chosen tie stands. A session without one is never skipped: in a course folder
 * it is matched to the block it ran in (same course, overlapping time), else it is logged to the course itself. It is not
 * guessed onto a task: minutes on a task move that task's progress, so only a block the time actually overlaps names one.
 */
export function sessionTie(input: Pick<StudySession, "folder" | "minutes" | "studyflow">, now = new Date()): StudySession["studyflow"] | undefined {
	const sf = input.studyflow;
	if (sf && (sf.taskId || sf.blockId || sf.course)) return sf;
	const f = input.folder ? getFolder(input.folder) : null;
	const code = f?.studyflowCode ?? f?.studyflowCourse;
	if (!code) return sf;
	const today = peekToday(now);
	const m = matchSession({ code, startMs: now.getTime() - input.minutes * 60_000, endMs: now.getTime(), blocks: today?.blocks ?? [] });
	return { ...(sf ?? {}), ...m, matched: true };
}

/** Queue a finished session's writes, in order, as one group: minutes, how it went, the block tick, the task, the step, the catch-up. */
function queueSessionRelays(s: StudySession): number {
	const sf = s.studyflow;
	if (!sf || !(sf.taskId || sf.blockId || sf.course)) return 0;
	const q = studyflowOutbox();
	const g = s.id;
	const ids = { ...(sf.taskId ? { taskId: sf.taskId } : {}), ...(sf.course ? { course: sf.course } : {}) };
	const add = (id: string, action: string, label: string, params: Record<string, unknown>, extra: Partial<QueueItem> = {}) =>
		q.enqueue({ id, action, label, params, group: g, ...(relayKindOf(action) ? { kind: relayKindOf(action)! } : {}), ...extra });
	let n = 0;
	// atMs: when the minutes ran, so a send delayed by the queue still counts on the right day.
	if (s.minutes > 0 && add(`${g}-log`, "log_focus_session", `${s.minutes} min on ${s.label}`, { minutes: s.minutes, ...(sf.taskId ? { taskId: sf.taskId } : {}), ...(sf.blockId ? { blockId: sf.blockId } : {}), ...(sf.course ? { course: sf.course } : {}), atMs: Date.parse(s.at) })) n++;
	if (sf.blockId && sf.reflection && add(`${g}-note`, "reflect_session", `${s.label}: ${sf.reflection === "flow" ? "went well" : "got stuck"}`, { sessionId: sf.blockId, eventId: sf.blockId, reflection: sf.reflection, ...ids, title: s.label })) n++;
	if (sf.blockId && sf.blockDone && add(`${g}-tick`, "reflect_session", `${s.label}: done`, { sessionId: sf.blockId, eventId: sf.blockId, reflection: "done", ...ids, title: s.label })) n++;
	if (sf.taskId && sf.taskDone && add(`${g}-task`, "update_task", `${s.label}: finished`, { taskId: sf.taskId, completed: true })) n++;
	if (sf.stepDone && add(`${g}-step`, "passport_record_step", `${s.label}: done`, { courseId: sf.stepDone.courseId, nodeId: sf.stepDone.nodeId, step: "done" })) n++;
	// A catch-up session for a lecture or a skipped block, finished as done, takes the item off StudyFlow's catch-up list.
	const cu = s.chat && sf.blockDone ? (chatStore.getChat(s.chat)?.catchUp as Parameters<typeof catchUpItemOf>[0] | undefined) : undefined;
	const item = cu ? catchUpItemOf(cu) : null;
	if (item?.id && (item.kind === "lecture" || item.kind === "block") && add(`${g}-seen`, "catch_up_seen", `${item.title || s.label}: caught up`, { id: item.id, kind: item.kind, ...(sf.course ? { course: sf.course } : {}) }, { method: "post" })) n++;
	return n;
}

/** How long a learner-facing relay (an exam date, a rename) waits for StudyFlow before answering "on its way". */
const RELAY_WAIT_MS = 4_000;

/** Wait for a flush at most `ms` (undefined: until it ends); the flush itself goes on in the background. */
async function upTo<T>(p: Promise<T[]>, ms: number | undefined): Promise<T[]> {
	if (ms === undefined) return p;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<T[]>((r) => { timer = setTimeout(() => r([]), ms); });
	try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}

/**
 * Finish a study session: kept here, and its writes queued for StudyFlow (minutes always when it is tied or matched; the
 * tick, the task, the step and how it went when the learner said so). `waitMs` bounds how long the caller waits for
 * StudyFlow (the Finish dialog waits a moment, never the 45 s a slow StudyFlow can take); the rest is sent in the background.
 */
export async function finishStudySession(input: Omit<StudySession, "id" | "at">, opts: { waitMs?: number } = {}): Promise<{ session: StudySession; sent: FlushResult[]; queued: number; summary: SessionProgress }> {
	let minutes = Math.round(input.minutes);
	let seg: string | undefined;
	// A session of a conversation is measured by the server from the conversation's own events, never from a browser clock:
	// the figure sent can be lower than the learner's (they may take time off), never higher, and a stretch is credited once.
	if (input.chat) {
		const m = (await import("./study-time.ts")).measureOpenSession(input.chat);
		if (m) { seg = m.seg; minutes = Math.min(minutes, m.uncreditedMin); }
		else minutes = 0;
		if (minutes < 1 && !(input.studyflow && (input.studyflow.blockDone || input.studyflow.taskDone || input.studyflow.stepDone))) throw new Error("Nothing new to count here: the conversation shows no study time that is not already counted.");
	} else if (!(minutes > 0) || minutes > 600) throw new Error("Minutes must be between 1 and 600.");
	minutes = Math.max(0, minutes);
	const now = new Date();
	let studied = input.studyflow;
	// The block the session was started on may have been moved or re-created under a new id since (a replan): look it up again.
	if (studyflowSettings().execUrl && studied?.blockId) {
		const fresh = await upTo(refreshToday(now).then((t) => [t]).catch(() => []), 5_000);
		const blocks = (fresh[0] ?? peekToday(now))?.blocks;
		if (blocks) studied = resolveTie(studied, blocks, now.getTime());
	}
	const tie = studyflowSettings().execUrl ? sessionTie({ ...input, studyflow: studied, minutes }, now) : studied;
	const session: StudySession = { ...input, ...(tie ? { studyflow: tie } : {}), ...(seg ? { seg } : {}), minutes, id: crypto.randomBytes(5).toString("hex"), at: now.toISOString() };
	fs.mkdirSync(path.dirname(SESSIONS()), { recursive: true });
	fs.appendFileSync(SESSIONS(), JSON.stringify(session) + "\n");
	if (studyflowSettings().execUrl) queueSessionRelays(session);
	const sent = await upTo(flushOutbox(), opts.waitMs);
	emit("chats-changed", {});
	return { session, sent, queued: readOutbox().length, summary: sessionProgress(input.folder, input.chat, minutes) };
}

/**
 * Credit a stretch of a conversation that has gone quiet (study-time.ts). Idempotent: `id` is derived from the conversation and
 * the stretch, the queue never takes the same id twice (nor again once sent), and a recorded id is skipped. Queued first, recorded
 * after, so a crash between the two repeats nothing. Returns the session, or null when it was recorded already.
 */
export function recordEngagedSession(input: { id: string; minutes: number; label: string; folder: string; chat: string; seg: string; atMs: number }): StudySession | null {
	if (studySessions().some((x) => x.id === input.id)) return null;
	const at = new Date(input.atMs);
	const base: StudySession = { id: input.id, at: at.toISOString(), minutes: Math.round(input.minutes), label: input.label, folder: input.folder, chat: input.chat, seg: input.seg };
	const tie = studyflowSettings().execUrl ? sessionTie(base, at) : undefined;
	const session: StudySession = { ...base, ...(tie ? { studyflow: tie } : {}) };
	if (studyflowSettings().execUrl) queueSessionRelays(session);
	fs.mkdirSync(path.dirname(SESSIONS()), { recursive: true });
	fs.appendFileSync(SESSIONS(), JSON.stringify(session) + "\n");
	void flushOutbox().catch(() => undefined);
	emit("chats-changed", {});
	return session;
}

/** Take back a finished session's tick and task completion (the Finish card's Undo). Minutes stay: they were studied. */
export async function undoSessionTicks(sessionId: string): Promise<boolean> {
	const s = studySessions().find((x) => x.id === sessionId);
	const sf = s?.studyflow;
	if (!s || !sf || !(sf.blockDone || sf.taskDone)) return false;
	const q = studyflowOutbox();
	if (sf.blockId && sf.blockDone) q.enqueue({ id: `${s.id}-untick`, action: "reflect_session", group: s.id, kind: "block-done", label: `${s.label}: not done after all`, params: { sessionId: sf.blockId, eventId: sf.blockId, reflection: "undone", ...(sf.taskId ? { taskId: sf.taskId } : {}) } });
	if (sf.taskId && sf.taskDone) q.enqueue({ id: `${s.id}-untask`, action: "update_task", group: s.id, kind: "tasks", label: `${s.label}: not finished after all`, params: { taskId: sf.taskId, completed: false } });
	await flushOutbox();
	return true;
}

/** Send what waits: every group's oldest first, in order within a group; a failing group never holds another back. */
export function flushOutbox(opts: { due?: boolean; force?: boolean } = {}): Promise<FlushResult[]> {
	return studyflowOutbox().flush(opts);
}

/** Queue a write for retry. The same `id` is never queued twice, nor again once sent (a retry of the same intent changes nothing). */
export function enqueueOutbox(item: { id: string; action: string; params: Record<string, unknown>; label: string; group?: string; admin?: boolean; method?: "get" | "post" }): boolean {
	const kind = relayKindOf(item.action);
	return studyflowOutbox().enqueue({ ...item, ...(kind ? { kind } : {}) });
}

export function outboxItems(): OutboxItem[] {
	return readOutbox();
}
/** Writes StudyFlow refused for good (or that could not be read): shown with Try again and Drop. */
export function deadUpdates(): DeadItem[] {
	return studyflowOutbox().dead();
}

export function studySessions(sinceIso?: string): StudySession[] {
	if (!fs.existsSync(SESSIONS())) return [];
	const box = readOutbox();
	const waiting = new Set([...box.map((o) => o.group ?? ""), ...box.map((o) => o.id.replace(/-(log|step)$/, ""))]);
	return fs.readFileSync(SESSIONS(), "utf8").split("\n").filter(Boolean).flatMap((l) => {
		try {
			const s = JSON.parse(l) as StudySession;
			if (waiting.has(s.id)) s.waiting = true;
			return !sinceIso || s.at >= sinceIso ? [s] : [];
		} catch {
			return [];
		}
	});
}

/**
 * A lesson marked done (course_mark): when it completes its module, the module's passport step is done in StudyFlow; when
 * the session runs in a StudyFlow block, the block is ticked. Idempotent per step and per block. Returns what was queued.
 */
export function relayLessonDone(slug: string, lessonId: string, chat?: { studyflow?: { blockId?: string; taskId?: string; course?: string } }): string[] {
	if (!studyflowSettings().execUrl) return [];
	const queued: string[] = [];
	const f = getFolder(slug);
	const plan = getPlan(slug);
	const mod = plan?.modules.find((m) => m.id === lessonId || (m.lessons ?? []).some((l) => l.id === lessonId));
	if (f && mod?.studyflow?.nodeId) {
		const ids = new Set(mod.lessons?.length ? mod.lessons.map((l) => l.id) : [mod.id]);
		const lessons = f.lessons.filter((l) => ids.has(l.id));
		if (lessons.length && lessons.every((l) => l.status === "done")) {
			const courseId = mod.studyflow.courseId || f.studyflowCode || "";
			if (courseId && enqueueOutbox({ id: `step-${courseId}-${mod.studyflow.nodeId}`, action: "passport_record_step", group: `lesson-${slug}`, label: `${mod.title}: done`, params: { courseId, nodeId: mod.studyflow.nodeId, step: "done" } })) queued.push("passport_record_step");
		}
	}
	const block = chat?.studyflow?.blockId;
	if (block && enqueueOutbox({ id: `tick-${block}`, action: "reflect_session", group: `lesson-${slug}`, label: `${f?.title ?? slug}: done`, params: { sessionId: block, eventId: block, reflection: "done", ...(chat?.studyflow?.taskId ? { taskId: chat.studyflow.taskId } : {}), ...(chat?.studyflow?.course ? { course: chat.studyflow.course } : {}) } })) queued.push("reflect_session");
	if (queued.length) void flushOutbox().catch(() => undefined);
	return queued;
}

/**
 * An exam date the learner gives here goes INTO StudyFlow (rule 45: StudyFlow owns dates; the folder shows it once StudyFlow
 * has it). An exam StudyFlow already has that day changes nothing. `time` HH:MM, default 08:00; four hours.
 */
export async function relayExamDate(slug: string, date: string, time = "08:00"): Promise<{ status: "sent" | "waiting" | "already-there"; message: string }> {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00`))) throw new Error("The date must be a day (YYYY-MM-DD).");
	if (!/^\d{2}:\d{2}$/.test(time)) throw new Error("The time must be HH:MM.");
	const f = getFolder(slug);
	if (!f) throw new Error("That folder is gone.");
	if (!studyflowSettings().execUrl) throw new Error("StudyFlow is not connected, so the date has nowhere to go. Connect StudyFlow in Settings first.");
	const code = f.studyflowCode ?? (await ensureStudyflowCourse(slug)).code;
	if (!code) throw new Error("This course is not in StudyFlow yet.");
	const today = peekToday(new Date());
	if (today?.exams.some((e) => e.course.toUpperCase() === code.toUpperCase() && localDay(new Date(e.startMs)) === date)) return { status: "already-there", message: "StudyFlow already has that exam." };
	const start = new Date(`${date}T${time}:00`);
	const end = new Date(start.getTime() + 4 * 3_600_000);
	const id = `exam-${code}-${date}`;
	if (studyflowOutbox().wasSent(id)) return { status: "already-there", message: "StudyFlow already has that exam." };
	enqueueOutbox({ id, action: "create_event", label: `${f.title} exam on ${date}`, params: { title: `${f.title} exam`, category: "exam", course: code, startTime: start.toISOString(), endTime: end.toISOString() } });
	const r = (await upTo(flushOutbox(), RELAY_WAIT_MS)).find((x) => x.id === id);
	if (r?.ok) { void studyflowToday(true).catch(() => undefined); return { status: "sent", message: "Added to StudyFlow." }; }
	return { status: "waiting", message: "Saved; it reaches StudyFlow as soon as StudyFlow answers." };
}

/** What a rename still waiting for StudyFlow says, on the folder page and in the assistant's reply: one wording. */
export function pendingRenameText(p: { to: string }): string {
	return `Rename to ${p.to} waits for StudyFlow`;
}

/**
 * Rename a course from here. A course linked to StudyFlow keeps StudyFlow's name until StudyFlow confirms the rename (it owns
 * the name): the rename goes through the outbox, and while it waits the folder shows "Rename to X
 * waits for StudyFlow", never a second name (F-C-11: MB renamed MR here while StudyFlow kept MB). Once StudyFlow
 * has it, the course-rename sync retitles the folder. A folder that is not linked (or no StudyFlow) is just renamed.
 */
export async function relayCourseRename(slug: string, name: string): Promise<{ status: "local" | "sent" | "waiting"; message: string }> {
	const f = getFolder(slug);
	const to = name.trim();
	if (!f || !to) throw new Error("Nothing to rename.");
	const code = f.studyflowCode ?? f.studyflowCourse;
	if (!code || !studyflowSettings().execUrl) { updateFolderMeta(slug, { title: to }); return { status: "local", message: "Renamed." }; }
	if (sameName(f.studyflowCourse ?? "", to)) { updateFolderMeta(slug, { title: to, pendingRename: null }); return { status: "local", message: "Renamed." }; }
	const id = `rename-${code}-${crypto.createHash("sha1").update(to).digest("hex").slice(0, 10)}`;
	enqueueOutbox({ id, action: "rename_course", label: `Rename ${f.studyflowCourse ?? code} to ${to}`, group: `rename-${code}`, method: "post", params: { courseCode: code, name: to } });
	const r = (await upTo(flushOutbox(), RELAY_WAIT_MS)).find((x) => x.id === id);
	if (r?.ok) {
		await syncCourseRenames();
		updateFolderMeta(slug, { title: to, pendingRename: null }); // StudyFlow confirmed it
		return { status: "sent", message: `Renamed in StudyFlow and here: the course is now "${to}".` };
	}
	const pending = { to, at: new Date().toISOString() };
	updateFolderMeta(slug, { pendingRename: pending });
	return { status: "waiting", message: `Not renamed yet: ${pendingRenameText(pending)}. StudyFlow owns the name, so "${f.title}" stays until StudyFlow has the new one; it is sent by itself as soon as StudyFlow answers. Call the course "${f.title}" until then.` };
}

// ─── Studying now, shared with StudyFlow ────────────────────────────────

export interface StudyNow {
	source: "harness" | "studyflow";
	label: string;
	course?: string;
	taskId?: string;
	blockId?: string;
	startedMs: number;
	folder?: string;
}


/**
 * Tell StudyFlow what the timer here is on, or (null) that it stopped. A heartbeat that fails is simply dropped (the next one
 * says it again), but the CLEAR is durable: when StudyFlow does not take it, it is queued in the outbox and sent again until it
 * does, so StudyFlow never keeps showing "studying now" for a timer that stopped (class C13). A newer set replaces a queued clear.
 */
export async function announceStudyNow(target: { label: string; course?: string; taskId?: string; blockId?: string; startedMs: number } | null): Promise<boolean> {
	if (!studyflowSettings().execUrl) return false;
	sfMem.nowCache = null;
	const q = studyflowOutbox();
	try {
		// Our own heartbeat moves StudyFlow's epoch: remember it, so the views do not drop everything every 5 minutes as if
		// StudyFlow had changed elsewhere (nothing else they read changed, so the caches stay).
		adoptEpoch(target ? await call("study_now_set", { source: "harness", ...target }) : await call("study_now_clear", { source: "harness" }));
		q.discard((x) => x.action === "study_now_clear");
		return true;
	} catch {
		if (!target) {
			q.discard((x) => x.action === "study_now_clear");
			q.enqueue({ id: `now-clear-${Date.now()}`, action: "study_now_clear", group: "now", label: "Stop the timer in StudyFlow", params: { source: "harness" }, ...(relayKindOf("study_now_clear") ? { kind: relayKindOf("study_now_clear")! } : {}) });
		} else q.discard((x) => x.action === "study_now_clear");
		return false;
	}
}

/** What StudyFlow says is being studied right now, in either app. */
/**
 * Stale-while-revalidate (TTL 20 s), as studyflowToday: an expired read answers at once while one background read runs.
 * Only a missing read waits. A StudyFlow without these actions, or offline, simply shows nothing.
 */
export async function readStudyNow(): Promise<StudyNow | null> {
	if (!studyflowSettings().execUrl) return null;
	if (sfMem.nowCache) {
		if (Date.now() - sfMem.nowCache.at >= NOW_TTL_MS) void refreshNow();
		return sfMem.nowCache.value;
	}
	return refreshNow();
}

const NOW_TTL_MS = 10_000;

function refreshNow(): Promise<StudyNow | null> {
	sfMem.nowRefreshing ??= loadNow().finally(() => { sfMem.nowRefreshing = null; });
	return sfMem.nowRefreshing as Promise<StudyNow | null>;
}

async function loadNow(): Promise<StudyNow | null> {
	let value: StudyNow | null = null;
	try {
		const body = await call("study_now_get", {}, 20_000);
		const now = body.now as StudyNow | null | undefined;
		if (now?.label) {
			const folder = now.course ? courseFolderMap([now.course])[now.course] : undefined;
			value = { ...now, ...(folder ? { folder } : {}) };
		}
	} catch {
		// see readStudyNow
	}
	sfMem.nowCache = { at: Date.now(), value };
	return value;
}

// ─── C10: writing a course passport (POST; needs StudyFlow's S01 doPost and S02 refs deployed) ─────────

export function post(action: string, params: Record<string, unknown>, timeoutMs = 60_000): Promise<Record<string, unknown>> {
	return reached(postOnce(action, params, timeoutMs));
}
async function postOnce(action: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
	const execUrl = studyflowSettings().execUrl;
	if (!execUrl) throw new Error("StudyFlow is not connected.");
	const res = await fetch(execUrl, { method: "POST", redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action, params }) });
	const text = await res.text();
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new Error(`StudyFlow did not answer the write with data (HTTP ${res.status}). Is the newest version deployed?`);
	}
	if (body.status === "forbidden") throw new StudyflowForbidden(String(body.message ?? body.error ?? "StudyFlow refused the call (not authorised)."));
	if (body.status === "error") throw refusal(String(body.message ?? body.error ?? `StudyFlow refused the write (HTTP ${res.status}).`));
	if (!res.ok) throw new Error(`StudyFlow answered HTTP ${res.status}.`);
	throwIfBusy(body);
	return body;
}

type SfNode = { id?: unknown; ref?: unknown; name?: unknown; origin?: unknown; children?: unknown };
/**
 * StudyFlow refuses passport_refine under an item that already has an AI blueprint (origin "ai"/"ingest" parts,
 * passport_model.js applyRefine) and points to "Update with AI" = passport_update. An update is the WHOLE item
 * corrected: parts left out are removed, so every existing part goes back by id (name only; StudyFlow keeps the rest
 * of each part) and the new ones follow without an id.
 */
const hasAiParts = (root: SfNode): boolean => Array.isArray(root.children) && (root.children as SfNode[]).some((c) => c.origin === "ai" || c.origin === "ingest");
const keepTree = (n: SfNode): Record<string, unknown> => ({ id: n.id, name: n.name, ...(Array.isArray(n.children) && n.children.length ? { children: (n.children as SfNode[]).map(keepTree) } : {}) });
const refsOf = (n: SfNode, into: Map<string, string> = new Map()): Map<string, string> => {
	if (typeof n.ref === "string" && typeof n.id === "string") into.set(n.ref, n.id);
	if (Array.isArray(n.children)) for (const c of n.children as SfNode[]) refsOf(c, into);
	return into;
};

/** StudyFlow's item spec (passport_model _PP_ITEM_FIELDS): `after` names siblings, `ref` is the opaque tie (S02, at most 64 characters). */
function specsOf(patch: import("../core/passport-patch.ts").PassportPatch, skip: ReadonlySet<string>) {
	const nameOf = new Map(patch.items.map((i) => [i.ref, i.name]));
	return patch.items.filter((i) => !skip.has(i.ref)).map((i) => ({
		ref: i.ref.slice(0, 64),
		name: i.name,
		...(i.hours ? { hours: i.hours } : {}),
		...(i.due ? { due: i.due } : {}),
		...(i.after?.length ? { after: i.after.flatMap((r) => (nameOf.get(r) ? [nameOf.get(r)!] : [])) } : {}),
	}));
}

/**
 * The real port, in StudyFlow's own shapes (doPost body {action, params}): no passport yet -> passport_create with the
 * items as requirements; a passport -> passport_apply_patch passport_refine under its root, only for refs it lacks, so a
 * repeat writes nothing (the ref is the idempotency, StudyFlow has no key). Dry runs answer status "preview".
 */
export function studyflowPort(): import("../core/passport-patch.ts").StudyflowPort {
	const existing = async (courseId: string): Promise<{ rootId: string; refs: Map<string, string>; update: Record<string, unknown> | null } | null> => {
		const r = await post("get_passports", { courseId });
		const root = (Array.isArray(r.passports) ? (r.passports as { passport?: SfNode }[]) : [])[0]?.passport;
		return root && typeof root.id === "string" ? { rootId: root.id, refs: refsOf(root), update: hasAiParts(root) ? keepTree(root) : null } : null;
	};
	const write = async (patch: import("../core/passport-patch.ts").PassportPatch, dryRun: boolean) => {
		if (!patch.courseId) throw new Error("This folder is not tied to a StudyFlow course code yet. Open Today once with StudyFlow connected so the course list is read (it needs the newest StudyFlow version, which lists each course's code), then try again.");
		const have = await existing(patch.courseId);
		const specs = specsOf(patch, new Set(have?.refs.keys() ?? []));
		if (have && !specs.length) return null;
		if (!have) return post("passport_create", { courseId: patch.courseId, requirements: specs, dryRun });
		if (have.update) {
			const tree = { ...have.update, children: [...((have.update.children as unknown[]) ?? []), ...specs] };
			return post("passport_apply_patch", { courseId: patch.courseId, dryRun, patch: { type: "passport_update", nodeId: have.rootId, tree } });
		}
		return post("passport_apply_patch", { courseId: patch.courseId, dryRun, patch: { type: "passport_refine", parentNodeId: have.rootId, children: specs } });
	};
	return {
		/** A pure read (get_passports): the parts the course already holds, null without a passport. */
		async parts(courseId) {
			const r = await post("get_passports", { courseId });
			const root = (Array.isArray(r.passports) ? (r.passports as { passport?: SfNode }[]) : [])[0]?.passport;
			return root ? partsOfPassport(root) : null;
		},
		async dryRun(patch) {
			if (!patch.items.length) return { ok: true, summary: "Nothing to add: every module is linked to a part StudyFlow already holds.", warnings: [] };
			const r = await write(patch, true);
			if (!r) return { ok: true, summary: "Everything is already in StudyFlow; nothing would change.", warnings: [] };
			const extra = (r.extra ?? {}) as { notes?: unknown };
			const removed = ((r.extra ?? {}) as { diff?: { removed?: unknown[] } }).diff?.removed ?? [];
			if (removed.length) return { ok: false, summary: `An update of StudyFlow's plan would remove ${removed.length} part(s) of it; nothing is written.`, warnings: [] };
			return { ok: r.status === "preview", summary: String(r.message ?? "StudyFlow accepted the preview."), warnings: Array.isArray(extra.notes) ? extra.notes.map(String) : [] };
		},
		async apply(patch) {
			if (!patch.items.length) return { courseId: patch.courseId!, nodes: [] };
			await write(patch, false);
			const have = await existing(patch.courseId!);
			const nodes = patch.items.flatMap((i) => (have?.refs.has(i.ref.slice(0, 64)) ? [{ ref: i.ref, nodeId: have.refs.get(i.ref.slice(0, 64))! }] : []));
			return { courseId: patch.courseId!, nodes };
		},
	};
}


// ─── Any range of the calendar ──────────────────────────────────────────

const rangeReads = new Map<string, { at: number; blocks: StudyflowBlock[]; refreshing?: Promise<unknown> }>();
const RANGE_TTL_MS = 120_000;

async function loadRange(fromMs: number, toMs: number): Promise<StudyflowBlock[]> {
	const cockpit = await call("get_cockpit_state", { startDateMs: fromMs, endDateMs: toMs });
	const stream = Array.isArray(cockpit.dayStream) ? (cockpit.dayStream as Record<string, unknown>[]) : [];
	const flight = Array.isArray(cockpit.flightPlan) ? (cockpit.flightPlan as Record<string, unknown>[]) : [];
	const completed = new Set(flight.filter((w) => w.isCompleted).map((w) => String(w.taskId)));
	// The learner's own timed events (type personal: "MB: ROS with mate") are part of the calendar the assistant reads: blocks are
	// planned around them, and a write that adds one must be seen.
	const all = stream.map(streamBlock).filter((b) => b.kind !== "other");
	const folders = courseFolderMap([...new Set(all.map((b) => b.course).filter((c) => c && c !== "General"))]);
	for (const b of all) {
		if ((b.taskId && completed.has(b.taskId)) || /^(done|completed)$/i.test(b.status ?? "")) b.done = true;
		if (folders[b.course]) b.folder = folders[b.course]!;
	}
	return all.filter((b) => b.startMs < toMs && b.endMs > fromMs).sort((a, b) => a.startMs - b.startMs);
}

/**
 * Blocks of any range [fromMs, toMs) from StudyFlow (get_cockpit_state with startDateMs/endDateMs), cached per range with the
 * same stale-while-revalidate rule as today's read: a fresh entry answers, an expired one answers while ONE refresh runs, only a
 * missing one waits. Today's own read answers a range inside today without a second call.
 */
export async function studyflowRangeFor(fromMs: number, toMs: number, opts: { fresh?: boolean } = {}): Promise<{ blocks: StudyflowBlock[]; connected: boolean; stale: boolean; error?: string }> {
	if (!studyflowSettings().execUrl) return { blocks: [], connected: false, stale: false };
	const key = `${fromMs}-${toMs}`;
	const hit = rangeReads.get(key);
	let got: StudyflowBlock[] | null = null;
	const refresh = (): Promise<unknown> => {
		const cur = rangeReads.get(key);
		if (cur?.refreshing) return cur.refreshing;
		const startedGen = gen.n;
		// A read that started before a cache drop answers its own caller but never refills the cache with the plan from before.
		const p = loadRange(fromMs, toMs).then((blocks) => { got = blocks; if (gen.n === startedGen) rangeReads.set(key, { at: Date.now(), blocks }); }).finally(() => { const e = rangeReads.get(key); if (e?.refreshing === p) delete e.refreshing; });
		rangeReads.set(key, { ...(cur ?? { at: 0, blocks: [] }), refreshing: p });
		return p;
	};
	// fresh (the assistant's calendar reads): an expired entry is not served while it refreshes; the fresh read is waited for.
	if (hit && hit.at > 0 && !(opts.fresh && Date.now() - hit.at >= RANGE_TTL_MS)) {
		const stale = Date.now() - hit.at >= RANGE_TTL_MS;
		if (stale) void refresh().catch(() => undefined);
		return { blocks: hit.blocks, connected: true, stale };
	}
	try {
		await refresh();
		return { blocks: (got as StudyflowBlock[] | null) ?? rangeReads.get(key)?.blocks ?? [], connected: true, stale: false };
	} catch (e) {
		rangeReads.delete(key);
		return { blocks: [], connected: true, stale: true, error: e instanceof Error ? e.message : String(e) };
	}
}

// ─── Change watching ────────────────────────────────────────────────────

let seenEpoch: string | null = null;
let epochCheckedAt = 0;
let epochInflight: Promise<boolean> | null = null;
const EPOCH_MIN_GAP_MS = 10_000;

/** What else follows a StudyFlow change (the relay pump registers the sync queue and the minutes read). Keyed, so a reload never doubles one. */
const changeHooks: Map<string, () => void> = ((globalThis as typeof globalThis & { __lhSfHooks?: Map<string, () => void> }).__lhSfHooks ??= new Map());
export function onStudyflowChange(name: string, fn: () => void): void { changeHooks.set(name, fn); }

/** StudyFlow changed (or this is the first look since the server started): course renames are read, what waits is sent, the hooks run. */
function followChange(): void {
	void syncCourseRenames().catch(() => undefined);
	void flushOutbox().catch(() => undefined);
	for (const fn of changeHooks.values()) { try { fn(); } catch { /* one follower never stops the others */ } }
}

/**
 * Has StudyFlow changed since the last look? Reads data_epoch (a StudyFlow without it: the dataEpoch stamped on study_now_get),
 * at most once per 10 s however many pages ask. A different epoch drops the caches, tells open views to refetch and follows the
 * change (renames, the outbox, the registered readers). Returns whether it changed. The first look after a start cannot know what
 * changed while the app was down: it follows too and lets the next read refresh in the background, without telling views.
 */
export function checkStudyflowEpoch(): Promise<boolean> {
	if (!studyflowSettings().execUrl) return Promise.resolve(false);
	if (epochInflight) return epochInflight;
	if (Date.now() - epochCheckedAt < EPOCH_MIN_GAP_MS) return Promise.resolve(false);
	epochCheckedAt = Date.now();
	epochInflight = (async () => {
		try {
			let r: Record<string, unknown>;
			try { r = await call("data_epoch", {}, 20_000); } catch (e) { if (!(e instanceof StudyflowRefusal)) throw e; r = await call("study_now_get", {}, 20_000); }
			const epoch = r.dataEpoch === undefined || r.dataEpoch === null ? null : String(r.dataEpoch);
			if (epoch === null) return false;
			const first = seenEpoch === null;
			const changed = !first && seenEpoch !== epoch;
			seenEpoch = epoch;
			// Renames are applied BEFORE views are told to refetch, so a course renamed in StudyFlow shows its new name on that very refetch (not a poll later).
			if (changed) { dropStudyflowCaches(); await syncCourseRenames().catch(() => []); emit("chats-changed", {}); followChange(); }
			else if (first) { if (sfMem.cache) sfMem.cache.at = 0; followChange(); }
			return changed;
		} catch { return false; } finally { epochInflight = null; }
	})();
	return epochInflight;
}

/** Our own write moved StudyFlow's epoch: remember the new one, so the next look does not take it for a change made elsewhere. */
export function adoptEpoch(reply: Record<string, unknown> | null | undefined): void {
	if (reply && reply.dataEpoch !== undefined && reply.dataEpoch !== null) seenEpoch = String(reply.dataEpoch);
}

/** After the app's own write: the epoch moved because of us, so remember the new one without calling it a foreign change. */
export function noteOwnWrite(reply: Record<string, unknown>): void {
	adoptEpoch(reply);
	dropStudyflowCaches();
	emit("chats-changed", {});
}

/** A StudyFlow course code from a folder's name: letters and digits (space . - _ inside), at most 24 characters. */
export function courseCodeFor(title: string): string {
	const t = title.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+/u, "").trim().slice(0, 24).trim();
	return t;
}

/**
 * A course made here exists in StudyFlow too: a course folder with no StudyFlow code is registered there
 * (update_course_policy {courseCode, alias}, the call StudyFlow's own Add course sheet makes; ungated) and the folder is tied to it.
 * Does nothing without a connection or when the folder is already tied. Only course setup calls it, so the folder is a course whatever its kind says yet.
 */
export async function ensureStudyflowCourse(slug: string): Promise<{ code?: string; created: boolean }> {
	const f = getFolder(slug);
	if (!studyflowSettings().execUrl || !f) return { created: false, ...(f?.studyflowCode ? { code: f.studyflowCode } : {}) };
	if (f.studyflowCode) return { code: f.studyflowCode, created: false };
	const candidate = f.studyflowCourse && courseCodeFor(f.studyflowCourse) ? courseCodeFor(f.studyflowCourse) : courseCodeFor(f.title);
	if (!candidate) throw new Error(`"${f.title}" has no letters or digits to make a StudyFlow course code from. Give the course a name first.`);
	// The call StudyFlow's own AddCourseSheet makes (ungated): it creates the course's policy record, the course exists from then on.
	const r = await call("update_course_policy", { courseCode: candidate, alias: f.title }, 30_000);
	if (r.ok === false) throw new StudyflowRefusal(String(r.message ?? "StudyFlow did not create the course."));
	const code = candidate.toUpperCase();
	updateFolderMeta(slug, { studyflowCode: code, studyflowCourse: f.studyflowCourse ?? code, studyflowOrigin: "app" });
	dropStudyflowCaches();
	emit("chats-changed", {});
	return { code, created: true };
}

/** Rename a StudyFlow course through StudyFlow. The app follows via syncCourseRenames. */
export async function renameStudyflowCourse(courseCode: string, name: string): Promise<{ from?: string; to: string }> {
	const r = await post("rename_course", { courseCode, name }, 45_000);
	await syncCourseRenames();
	noteOwnWrite(r);
	return { ...(typeof r.from === "string" ? { from: r.from } : {}), to: String(r.name ?? r.to ?? name) };
}
