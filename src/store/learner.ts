/**
 * What is recorded about the learner beyond notes and cards. For now: lesson reports (E04).
 *   learner/lesson-reports.jsonl   one report per line, oldest first
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { LessonReport } from "../core/lesson-report.ts";

const REPORTS = () => path.join(PATHS.data, "learner", "lesson-reports.jsonl");

export function saveLessonReport(report: LessonReport): void {
	fs.mkdirSync(path.dirname(REPORTS()), { recursive: true });
	fs.appendFileSync(REPORTS(), JSON.stringify(report) + "\n");
}

export function lessonReports(): LessonReport[] {
	if (!fs.existsSync(REPORTS())) return [];
	return fs.readFileSync(REPORTS(), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as LessonReport]; } catch { return []; } });
}

/** The newest report from this folder that is not for `exceptLesson`. */
export function latestLessonReport(folder: string, exceptLesson?: string): LessonReport | undefined {
	return lessonReports().filter((r) => r.folder === folder && r.lesson !== exceptLesson).pop();
}

// E03: the profile the learner can read and edit. learner/profile.md, seeded on first read from their own words.
import { checkProfile, SEED_PROFILE } from "../core/profile.ts";
const PROFILE = () => path.join(PATHS.data, "learner", "profile.md");

export function getProfile(): string {
	if (!fs.existsSync(PROFILE())) {
		fs.mkdirSync(path.dirname(PROFILE()), { recursive: true });
		fs.writeFileSync(PROFILE(), SEED_PROFILE + "\n");
	}
	return fs.readFileSync(PROFILE(), "utf8").trim();
}

/** Refuses an empty or over-long profile with the reason; the file is left as it was. */
export function saveProfile(text: string): { ok: true; tokens: number } | { ok: false; reason: string } {
	const check = checkProfile(text);
	if (!check.ok) return check;
	fs.mkdirSync(path.dirname(PROFILE()), { recursive: true });
	fs.writeFileSync(PROFILE(), text.trim() + "\n");
	return check;
}

// C08: the course entry probe's result. learner/assessments/<slug>.json, one per course folder.
import type { CourseAssessment } from "../core/probe-select.ts";
const assessmentPath = (folder: string) => path.join(PATHS.data, "learner", "assessments", `${folder.replace(/[^\p{L}\p{N}_-]+/gu, "-")}.json`);

export function saveAssessment(a: CourseAssessment): void {
	const file = assessmentPath(a.folder);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(a, null, 1) + "\n");
	fs.renameSync(tmp, file);
}

export function readAssessment(folder: string): CourseAssessment | null {
	try {
		return JSON.parse(fs.readFileSync(assessmentPath(folder), "utf8")) as CourseAssessment;
	} catch {
		return null;
	}
}

// B03: mastery from evidence. learner/skills.json, one record per skill of a course, keyed "<folder>:<skill id>".
// Every retention method (quizzes, the teacher's own judgement, cards, bridges, old exams, Listen, check-ins) appends
// to the same evidence list of the same record. Flashcards are not a memory of their own: when they get skill-level
// cards (E05) they call recordEvidence with source "card".
import { BKT, evidenceFromTranscript, issuesOf, traceSkill, type Condition, type Evidence, type HelpLevel, type Level, type Issue, type IssueKind, type ItemKind, type SkillState } from "../core/bkt.ts";
import { allSkills, type CoursePlan } from "../core/contracts/course-plan.ts";
import type { Basis } from "../core/learner-basis.ts";
import { conceptName } from "./concepts.ts";
import { getPlan } from "./folders.ts";
import { observationLog, observe, type Target } from "./observe.ts";
import { statMemo } from "./stat-memo.ts";
import { foldMemory, memoryRecall, stepMemory, type Mem } from "./unit-memory.ts";

const SKILLS = () => path.join(PATHS.data, "learner", "skills.json");
const MAX_EVIDENCE = 300;

export interface SkillRecord {
	/** P(known) now. */
	p: number;
	/** P(known) before any evidence: the probe's belief, else the default. */
	p0: number;
	state: SkillState;
	evidence: Evidence[];
	lastAt: string;
	masteredAt?: string;
	/** U02b: the unit's FSRS memory, a fold of the same evidence (store/unit-memory.ts). */
	mem?: Mem;
}
export interface EvidenceInput {
	source: string;
	item: string;
	correct: boolean;
	hinted?: boolean;
	kind?: ItemKind;
	weight?: number;
	at?: string;
	ref?: string;
	/** A wrong idea or something missing that this answer showed. */
	issue?: { kind: IssueKind; text: string };
	/** U02a: see Evidence. */
	level?: Level;
	conditions?: Condition[];
	minutes?: number;
	predicted?: number;
	grade?: 1 | 2 | 3 | 4;
	/** How much help the step took (a closed lesson step): see Evidence.help. */
	help?: HelpLevel;
	/** How the app came to know it (core/learner-basis.ts), stamped by observe(). */
	basis?: Basis;
}

function readSkills(): Record<string, SkillRecord> {
	try {
		return JSON.parse(fs.readFileSync(SKILLS(), "utf8")) as Record<string, SkillRecord>;
	} catch {
		return {};
	}
}
function writeSkills(all: Record<string, SkillRecord>): void {
	const file = SKILLS();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(all, null, 1) + "\n");
	fs.renameSync(tmp, file);
}
const keyOf = (folder: string, skill: string) => `${folder}:${skill}`;

export function skillRecord(folder: string, skill: string): SkillRecord | undefined {
	return statMemo(SKILLS(), readSkills)[keyOf(folder, skill)]; // read-only: conceptIndex asks once per concept
}

/** Every recorded skill of a course, by skill id. */
export function skillStates(folder: string): Record<string, SkillRecord> {
	const prefix = `${folder}:`;
	return Object.fromEntries(Object.entries(readSkills()).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
}

const isImplicit = (folder: string) => folder.startsWith("@");
const planOf = (folder: string): CoursePlan | null => (isImplicit(folder) ? null : getPlan(folder));
const planSkills = (plan: CoursePlan | null) => (plan ? allSkills(plan) : []);

/** U01: the units an id stands for. A plan skill is itself; a skill-map id is the plan skills that map it, or itself before a plan exists. */
export function unitsFor(folder: string, id: string, plan: CoursePlan | null = planOf(folder)): string[] {
	const skills = planSkills(plan);
	if (skills.some((s) => s.id === id)) return [id];
	const mapped = skills.filter((s) => s.map?.includes(id)).map((s) => s.id);
	return mapped.length ? mapped : [id];
}

/** U01: the implicit units. A concept is the folder "@concept" with its plain name as the skill; a link is "@link" with "a|b", names sorted. */
export const conceptUnit = (name: string) => ({ folder: "@concept", skill: conceptName(name) });
export const linkUnit = (a: string, b: string) => ({ folder: "@link", skill: [conceptName(a), conceptName(b)].sort().join("|") });

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** Most a prior taken from the concepts alone may be: recognised, then confirmed. */
export const CONCEPT_PRIOR_MAX = 0.75;

/**
 * The skill's p0 before any evidence (U01): the probe's belief on it, else the mean belief of the skill-map ids it maps,
 * else 0.15 + 0.6 x the mean Can of its concept units (at most 0.75), else the default.
 */
function priorFor(folder: string, skill: string, all: Record<string, SkillRecord>, plan: CoursePlan | null): number {
	const belief = readAssessment(folder)?.belief ?? {};
	if (typeof belief[skill] === "number") return belief[skill]!;
	const sk = planSkills(plan).find((s) => s.id === skill);
	// The assessment's belief on a skill-map id already holds that id's answers, and copyMappedEvidence copies the same rows
	// onto this skill: where the ledger has the id's rows, its own prior (p0, before any evidence) stands in, so they count once.
	const beliefs = (sk?.map ?? []).map((id) => {
		const rec = all[keyOf(folder, id)];
		return rec?.evidence.length ? rec.p0 : belief[id];
	}).filter((n): n is number => typeof n === "number");
	if (beliefs.length) return mean(beliefs);
	const cans = (sk?.concepts ?? []).map((c) => all[keyOf("@concept", conceptName(c))]?.p).filter((n): n is number => typeof n === "number");
	return cans.length ? Math.min(CONCEPT_PRIOR_MAX, BKT.prior + 0.6 * mean(cans)) : BKT.prior;
}

/** A plan skill's p before any lesson evidence: the course check's belief (through its skill-map ids), else the default. */
export function skillPrior(folder: string, skill: string): number {
	return priorFor(folder, skill, readSkills(), planOf(folder));
}

/** Replays the evidence from the prior. Progress only goes up: a skill once mastered stays mastered even if the window of evidence kept no longer shows it. */
function retrace(before: SkillRecord | undefined, p0: number, evidence: Evidence[], mem?: Mem): SkillRecord {
	const t = traceSkill(p0, evidence);
	const record: SkillRecord = { p: t.p, p0, state: t.state, evidence, lastAt: evidence[evidence.length - 1]!.at, ...((t.masteredAt ?? before?.masteredAt) ? { masteredAt: t.masteredAt ?? before!.masteredAt! } : {}), ...(mem ? { mem } : {}) };
	if (before?.state === "mastered") record.state = "mastered";
	return record;
}

function addEvidence(all: Record<string, SkillRecord>, folder: string, skill: string, input: EvidenceInput, plan: CoursePlan | null): SkillRecord {
	const key = keyOf(folder, skill);
	const before = all[key];
	const p0 = before?.p0 ?? priorFor(folder, skill, all, plan);
	const row: Evidence = {
		at: input.at ?? new Date().toISOString(),
		item: input.item,
		correct: input.correct,
		hinted: input.hinted === true,
		source: input.source,
		kind: input.kind ?? "free",
		weight: input.weight ?? 1,
		...(input.ref ? { ref: input.ref } : {}),
		...(input.issue ? { issue: input.issue } : {}),
		...(input.level ? { level: input.level } : {}),
		...(input.conditions?.length ? { conditions: input.conditions } : {}),
		...(input.minutes !== undefined ? { minutes: input.minutes } : {}),
		...(input.predicted !== undefined ? { predicted: input.predicted } : {}),
		...(input.grade ? { grade: input.grade } : {}),
		...(input.help ? { help: input.help } : {}),
		...(input.basis ? { basis: input.basis } : {}),
	};
	const evidence: Evidence[] = [...(before?.evidence ?? []), row].slice(-MAX_EVIDENCE);
	return (all[key] = retrace(before, p0, evidence, stepMemory(before?.mem, row)));
}

/**
 * Adds one observation and replays it. The only door evidence goes through. The id may be a plan skill or a skill-map
 * id (U01): one row is written per unit it resolves to. Returns the first unit's record.
 */
export function recordEvidence(folder: string, skill: string, input: EvidenceInput): SkillRecord {
	const all = readSkills();
	const plan = planOf(folder);
	const records = unitsFor(folder, skill, plan).map((u) => addEvidence(all, folder, u, input, plan));
	writeSkills(all);
	return records[0]!;
}

/**
 * Moves each recorded unit of `folder` named in `to` (old name -> new name) onto the new name: the evidence rows join (a
 * row already there, same item and time, counts once), in time order, and the unit is traced again from the older prior.
 * A memory card of the old name stays with the older of the two. Idempotent. Returns the units moved.
 */
export function joinUnits(folder: string, to: Readonly<Record<string, string>>): number {
	const all = readSkills();
	let moved = 0;
	for (const [from, into] of Object.entries(to)) {
		const a = all[keyOf(folder, from)];
		if (!a || from === into) continue;
		const b = all[keyOf(folder, into)];
		const seen = new Set<string>();
		const evidence = [...(b?.evidence ?? []), ...a.evidence].filter((e) => { const k = `${e.at}${e.item}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((x, y) => x.at.localeCompare(y.at)).slice(-MAX_EVIDENCE);
		const p0 = b?.p0 ?? a.p0;
		const mem = b?.mem ?? a.mem;
		if (evidence.length) all[keyOf(folder, into)] = retrace(b ?? a, p0, evidence, mem);
		else if (mem) all[keyOf(folder, into)] = { ...(b ?? a), mem };
		delete all[keyOf(folder, from)];
		moved++;
	}
	if (moved) writeSkills(all);
	return moved;
}

/** Every recorded unit name of a folder. */
export function unitNames(folder: string): string[] {
	const prefix = `${folder}:`;
	return Object.keys(readSkills()).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
}

/**
 * U01: when a plan is saved, evidence recorded under skill-map ids is copied onto the plan skills that map them.
 * Idempotent: a row already on the plan skill (same item and time) is not copied again. Returns the rows copied.
 */
export function copyMappedEvidence(folder: string, plan: CoursePlan): number {
	const all = readSkills();
	let copied = 0;
	for (const sk of allSkills(plan)) {
		for (const mid of sk.map ?? []) {
			const src = mid === sk.id ? undefined : all[keyOf(folder, mid)];
			if (!src?.evidence.length) continue;
			const key = keyOf(folder, sk.id);
			const before = all[key];
			const have = new Set((before?.evidence ?? []).map((e) => `${e.item}|${e.at}`));
			const fresh = src.evidence.filter((e) => !have.has(`${e.item}|${e.at}`));
			if (!fresh.length) continue;
			const evidence = [...(before?.evidence ?? []), ...fresh].sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_EVIDENCE);
			all[key] = retrace(before, before?.p0 ?? priorFor(folder, sk.id, all, plan), evidence, foldMemory(evidence));
			copied += fresh.length;
		}
	}
	if (copied) writeSkills(all);
	return copied;
}

/** Every misconception and gap of the course not yet repaired, with the method and place it was found. */
export function openIssues(folder: string): (Issue & { skill: string })[] {
	return Object.entries(skillStates(folder)).flatMap(([skill, r]) => issuesOf(r.evidence).filter((i) => i.open).map((i) => ({ ...i, skill })));
}

/** What a question's nodeId stands for when it is not a course-plan skill id (a runbook's step id): the units it tests, with their folder. */
export type NodeUnits = (nodeId: string, question?: string) => Target[] | undefined;

/**
 * Records the graded quiz answers of a transcript, each once; returns how many were new. A nodeId that is a course-plan skill
 * is that skill. Any other nodeId goes to `via` (a lesson's runbook: the step's skills and the probed units of the item), so
 * a runbook step id and a course with no plan (concept units) record evidence too.
 */
export function syncQuizEvidence(folder: string, messages: readonly unknown[], via?: NodeUnits): number {
	const skills = new Set((getPlan(folder)?.modules ?? []).flatMap((m) => m.skills.map((s) => s.id)));
	let added = 0;
	let seen: Set<string> | undefined;
	for (const { skill, evidence, question } of evidenceFromTranscript(messages)) {
		if (skills.has(skill)) {
			if (skillRecord(folder, skill)?.evidence.some((e) => e.source === "quiz" && e.item === evidence.item)) continue;
			observe({ at: evidence.at, item: evidence.item, source: "quiz", kind: evidence.kind, correct: evidence.correct, hinted: evidence.hinted, targets: [{ folder, unit: skill, role: "primary", weight: evidence.weight }] });
			added++;
			continue;
		}
		const targets = via?.(skill, question);
		if (!targets?.length) continue;
		seen ??= new Set(observationLog().filter((l) => l.source === "quiz").map((l) => l.item));
		if (seen.has(evidence.item)) continue;
		seen.add(evidence.item);
		observe({ at: evidence.at, item: evidence.item, source: "quiz", kind: evidence.kind, correct: evidence.correct, hinted: evidence.hinted, folder, targets });
		added++;
	}
	return added;
}

/** What the unit is held at at `at` (default now): Can = p x R, with R from the unit's own memory (UNIFIED_MODEL 1.3). */
export function unitCan(folder: string, unit: string, at: Date | string | number = Date.now()): number | undefined {
	const r = skillRecord(folder, unit);
	return r ? r.p * memoryRecall(r, at) : undefined;
}

/** Sets or clears a unit's memory without evidence (review.ts: start or drop a card). A record left with neither is removed. */
export function putMemory(folder: string, unit: string, mem: Mem | undefined, now = new Date()): void {
	const all = readSkills();
	const key = keyOf(folder, unit);
	const rec = all[key];
	if (!mem) {
		if (!rec) return;
		if (rec.evidence.length) delete rec.mem;
		else delete all[key];
	} else if (rec) {
		rec.mem = mem;
	} else {
		all[key] = { p: BKT.prior, p0: BKT.prior, state: "unknown", evidence: [], lastAt: now.toISOString(), mem };
	}
	writeSkills(all);
}

// B05: one line per finished session, learner/metrics.jsonl: what the sync (B06) and the progress views read.
export interface MetricLine {
	folder: string;
	at: string;
	chat: string;
	engagedMin: number;
	/** Earned and actual minutes and the budget of the course at that time. */
	ev: number;
	ac: number;
	bac: number;
}
const METRICS = () => path.join(PATHS.data, "learner", "metrics.jsonl");

export function appendMetric(line: MetricLine): void {
	const file = METRICS();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, JSON.stringify(line) + "\n");
}

export function readMetrics(folder: string): MetricLine[] {
	try {
		return fs.readFileSync(METRICS(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as MetricLine).filter((m) => m.folder === folder);
	} catch {
		return [];
	}
}
