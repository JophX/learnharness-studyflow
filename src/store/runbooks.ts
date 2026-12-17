/**
 * Runbooks on disk (docs/LESSON_ARCHITECTURE.md 3.7): data/runbooks/<course>/<lesson>.json, the course's index.json
 * (lesson -> version, inputKey, status, time) and <lesson>.log.jsonl, one line per planner model turn. Only file access
 * and the input key live here. Files are written whole through a temporary file, as store/plans.ts does.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { Runbook, RunbookIndex, RunbookIndexEntry, RunbookState, RunbookStatus } from "../core/contracts/runbook.ts";

const ROOT = () => path.join(PATHS.data, "runbooks");

function segment(name: string, what: string): string {
	if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) throw new Error(`Invalid ${what}: ${name}`);
	return name;
}

const courseDir = (course: string) => path.join(ROOT(), segment(course, "course"));
const runbookFile = (course: string, lesson: string) => path.join(courseDir(course), `${segment(lesson, "lesson")}.json`);
const indexFile = (course: string) => path.join(courseDir(course), "index.json");
const logFile = (course: string, lesson: string) => path.join(courseDir(course), `${segment(lesson, "lesson")}.log.jsonl`);

function writeAtomic(file: string, text: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, text);
	fs.renameSync(tmp, file);
}

/** "cg/t-gl-pipeline" -> { course: "cg", lesson: "t-gl-pipeline" }; undefined for any other shape. */
export function splitKey(key: string): { course: string; lesson: string } | undefined {
	const m = /^([a-z0-9][a-z0-9_-]*)\/([a-z0-9][a-z0-9_-]*)$/i.exec(key);
	return m ? { course: m[1]!, lesson: m[2]! } : undefined;
}

export function readRunbook(course: string, lesson: string): Runbook | null {
	try {
		return JSON.parse(fs.readFileSync(runbookFile(course, lesson), "utf8")) as Runbook;
	} catch {
		return null;
	}
}

export function readRunbookByKey(key: string): Runbook | null {
	const k = splitKey(key);
	return k ? readRunbook(k.course, k.lesson) : null;
}

export function readRunbookIndex(course: string): RunbookIndex {
	try {
		return JSON.parse(fs.readFileSync(indexFile(course), "utf8")) as RunbookIndex;
	} catch {
		return {};
	}
}

export function setRunbookStatus(course: string, lesson: string, patch: Partial<RunbookIndexEntry> & { status: RunbookStatus }, now: Date = new Date()): RunbookIndexEntry {
	const index = readRunbookIndex(course);
	const prev = index[lesson];
	const next: RunbookIndexEntry = { version: prev?.version ?? 1, inputKey: prev?.inputKey ?? "", ...prev, ...patch, at: now.toISOString() };
	index[lesson] = next;
	writeAtomic(indexFile(course), JSON.stringify(index, null, 1) + "\n");
	return next;
}

/** Saves the runbook and records it in the course index (status "ready" unless told otherwise). A saved runbook ends the
 *  run that wrote it: the entry's run and any earlier failure are cleared. */
export function writeRunbook(rb: Runbook, status: RunbookStatus = "ready", now: Date = new Date()): void {
	const k = splitKey(rb.key);
	if (!k) throw new Error(`Invalid runbook key: ${rb.key}`);
	writeAtomic(runbookFile(k.course, k.lesson), JSON.stringify(rb, null, 1) + "\n");
	setRunbookStatus(k.course, k.lesson, { status, version: rb.version, inputKey: rb.provenance?.inputKey ?? "", error: undefined, run: undefined, ...(rb.kind ? { kind: rb.kind } : {}) }, now);
}

/** Is this lesson's plan an exam session's? The index entry says so; an older plan, written before kinds were recorded, is read by its runbook. */
export function isExamPlan(course: string, lesson: string): boolean {
	const e = readRunbookIndex(course)[lesson];
	if (e?.kind === "exam" || readRunbook(course, lesson)?.kind === "exam") return true;
	try { // written before kinds were recorded: the evidence the planner was given says what it was asked for
		return (JSON.parse(fs.readFileSync(path.join(courseDir(course), `${segment(lesson, "lesson")}.evidence`, "lesson.json"), "utf8")) as { kind?: string }).kind === "exam";
	} catch {
		return false;
	}
}

/** The courses that hold runbooks (the folders under data/runbooks). */
export function runbookCourses(): string[] {
	try {
		return fs.readdirSync(ROOT(), { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-z0-9][a-z0-9_-]*$/i.test(d.name)).map((d) => d.name);
	} catch {
		return [];
	}
}

/** An index entry with the position a learner left the lesson at (RunbookIndexEntry itself is the planner's record). */
type EntryWithResume = RunbookIndexEntry & { resume?: RunbookState };

/** The position a learner left a lesson at (docs/LESSON_ARCHITECTURE.md 10.1): kept in the course index beside the lesson's entry, used when they come back. */
export function saveResume(state: RunbookState, now: Date = new Date()): boolean {
	const k = splitKey(state.key);
	const index: Record<string, EntryWithResume> = k ? readRunbookIndex(k.course) : {};
	const prev = k ? index[k.lesson] : undefined;
	if (!k || !prev) return false; // no entry, no runbook behind this state
	index[k.lesson] = { ...prev, resume: state, at: now.toISOString() };
	writeAtomic(indexFile(k.course), JSON.stringify(index, null, 1) + "\n");
	return true;
}

export function readResume(course: string, lesson: string): RunbookState | null {
	return (readRunbookIndex(course)[lesson] as EntryWithResume | undefined)?.resume ?? null;
}

/** The runbook a lesson can be taught from now: its status is opening-ready or ready. */
export function usableRunbook(course: string, lesson: string): Runbook | null {
	const status = readRunbookIndex(course)[lesson]?.status;
	return status === "ready" || status === "opening-ready" ? readRunbook(course, lesson) : null;
}

/** One line per planner model turn, like course setup's run log. */
export function appendRunbookLog(course: string, lesson: string, entry: Record<string, unknown>, now: Date = new Date()): void {
	const file = logFile(course, lesson);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, JSON.stringify({ at: now.toISOString(), ...entry }) + "\n");
}

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
	: v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]))
	: v;

/** sha256 of canonical JSON (keys sorted). The inputs hold no dates on purpose: a block moved in StudyFlow never regenerates a runbook. */
export function inputKey(input: {
	promptVersion: number;
	kitVersion: number;
	module?: unknown;
	topic?: string;
	materialDigest: unknown;
	learnerBands: Record<string, "low" | "mid" | "high">;
	openMisconceptions: string[];
	/** Prerequisites with no evidence (docs 10.5): a new answer changes which items probe. */
	unprobed?: string[];
	machineDigest: string;
	minutesBucket: 30 | 45 | 60 | 90;
}): string {
	return createHash("sha256").update(JSON.stringify(canonical({ ...input, openMisconceptions: [...input.openMisconceptions].sort() }))).digest("hex");
}

/** The learner band for a skill's p(known): below 0.3, 0.3 to 0.6, above 0.6. */
export const learnerBand = (p: number): "low" | "mid" | "high" => (p < 0.3 ? "low" : p <= 0.6 ? "mid" : "high");

/** The block's minutes rounded to the bucket the key uses (30, 45, 60, 90). */
export const minutesBucket = (minutes: number): 30 | 45 | 60 | 90 => (minutes <= 37 ? 30 : minutes <= 52 ? 45 : minutes <= 75 ? 60 : 90);
