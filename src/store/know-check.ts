/**
 * "What do you already know?" (user feedback, 5 Nov 2026): the course's units, the person's marks, and what their
 * explanations showed, kept in the course assessment (learner/assessments/<slug>.json) and in the one ledger.
 * The rules are in core/know-check.ts; this file only reads the course, calls them and writes through observe().
 *
 * Order of writes matters, because a unit's p0 is read from the assessment when its first row is written:
 *  - marks: the assessment first (so the claim row's record starts at the marked prior), then the claim rows;
 *  - credits: the rows first (the record starts at the prior before this exchange), then the assessment.
 * A claim row is neutral in every fold (isClaim in core/bkt.ts), so replayObservations rebuilds the same skills.json.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { computeBlueprint } from "../core/blueprint.ts";
import { allSkills, type CoursePlan, type Skill } from "../core/contracts/course-plan.ts";
import { fitPlan, type CheckResult, type CheckUnit } from "../core/plan-fit.ts";
import type { ExamBank } from "../core/exam-bank.ts";
import {
	CREDIT_WEIGHT, checkAnswered, questionsSpent, topicLabel, topicStatuses, type TopicStatus, creditTargets, groupUnits, rankInput, markPrior, type TreeLike, shownName, type UnitGroup, resolveUnits, nearestUnit, nameCover, markWeight, nextQuestion, replay, summarize, unitRows, unitsFromConcepts, type UnitInfo,
	type Credit, type KQuestion, type KState, type KSummary, type KUnit, type Mark, type SelfMark, type UnitRow,
} from "../core/know-check.ts";
import { own, setOwn } from "../core/own.ts";
import { codePriors, mergePriors, modelPriors, priorBeliefs, priorsLine, type LadderItem, type UnitPrior } from "../core/trust-ladder.ts";
import { baselineScore, historyPrior, type CourseAssessment, type CourseHistory, type ReportLevel } from "../core/probe-select.ts";
import { conceptCatalog, conceptName, isKindOf, type ConceptSession } from "./concepts.ts";
import { loadTreeState } from "./concept-tree.ts";
import { getFolder, getPlan } from "./folders.ts";
import { conceptUnit, readAssessment, saveAssessment, skillRecord, unitsFor } from "./learner.ts";
import { memoryRecall } from "./unit-memory.ts";
import { shownOf } from "../core/learner-model.ts";
import { observe, type Target } from "./observe.ts";
import { areaLines, knowledgeView } from "../core/self-report.ts";
import { selfReliability } from "./self-report.ts";

/** Where the ledger keeps a concept unit. */
export const CONCEPT_FOLDER = "@concept";

export interface CourseUnits {
	/** The skill map's skills, else the course's concepts. */
	source: "skill-map" | "concepts";
	units: KUnit[];
	/** The ledger folder the units live in. */
	folder: string;
	/** Name and description for the prober, by unit id. */
	info: Map<string, { name: string; description: string }>;
}

const examDir = (folder: string) => path.join(PATHS.data, "exams", folder);
function readJson<T>(file: string): T | null {
	try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return null; }
}

/** Exam weight per skill from the bank; a skill no exam item touches gets half the smallest, not zero. */
export function examWeights(folder: string, ids: readonly string[]): Record<string, number> {
	const bank = readJson<ExamBank>(path.join(examDir(folder), "bank.json"));
	const exams = (bank?.exams ?? []).map((e) => ({ id: e.date ?? e.title, total: e.totalStated ?? e.check.sum, items: e.items.map((i) => ({ points: i.points, skills: i.skills ?? [] })) }));
	const raw = new Map(computeBlueprint(exams).skills.map((s) => [s.skill, s.points]));
	const positive = [...raw.values()].filter((v) => v > 0);
	const floor = positive.length ? Math.min(...positive) / 2 : 1;
	return Object.fromEntries(ids.map((id) => [id, Math.max(raw.get(id) ?? 0, floor)]));
}

/** A skill-map course has no tree topics of its own: its plan's modules are the groups (a map skill belongs to the module whose skill refines it). */
export function moduleTree(folder: string): TreeLike | null {
	const plan = getPlan(folder);
	if (!plan?.modules?.length) return null;
	const home: Record<string, string> = {};
	for (const m of plan.modules) for (const s of m.skills) for (const id of [s.id, ...(s.map ?? [])]) if (!Object.hasOwn(home, id)) setOwn(home, id, m.id);
	return { topics: plan.modules.map((m) => ({ id: m.id, label: m.title })), home };
}

/** The units the check works over: the skill map ordered by exam weight when the course has one, else its concepts. */
export function courseUnits(folder: string, sessions: readonly ConceptSession[] = []): CourseUnits {
	const plan = getPlan(folder);
	const skills = plan ? allSkills(plan) : [];
	const usedDeep = (match: (s: (typeof skills)[number]) => boolean) => skills.some((s) => s.depth !== "survey" && match(s));
	const map = readJson<{ skills?: { id: string; name: string; description?: string; prerequisites?: string[] }[] }>(path.join(examDir(folder), "skill-map.json"));
	if (map?.skills?.length) {
		const bank = readJson<ExamBank>(path.join(examDir(folder), "bank.json"));
		const tested = new Set((bank?.exams ?? []).flatMap((e) => e.items.flatMap((i) => i.skills ?? [])));
		const weights = examWeights(folder, map.skills.map((s) => s.id));
		const ranked = map.skills.map((s, i) => ({ s, i })).sort((a, b) => own(weights, b.s.id)! - own(weights, a.s.id)! || a.i - b.i);
		const units: KUnit[] = ranked.map(({ s }) => ({
			id: s.id, name: s.name, prerequisites: s.prerequisites ?? [], weight: own(weights, s.id)!,
			applies: tested.has(s.id) || usedDeep((p) => p.id === s.id || (p.map ?? []).includes(s.id)),
		}));
		return { source: "skill-map", units, folder, info: new Map(map.skills.map((s) => [s.id, { name: s.name, description: s.description ?? "" }])) };
	}
	const mine = [...conceptCatalog(sessions).values()].filter((c) => (c.folders ?? []).includes(folder));
	const units = unitsFromConcepts(mine.map((c) => rankInput(c, folder)))
		.map((x) => ({ ...x, applies: usedDeep((p) => (p.concepts ?? []).map(conceptName).includes(x.id)) }));
	const taken = new Set(units.map((x) => x.name));
	const shown = units.map((x) => ({ ...x, name: shownName(x.name, folder, taken) }));
	return { source: "concepts", units: shown, folder: CONCEPT_FOLDER, info: new Map(shown.map((x) => [x.id, { name: x.name, description: "" }])) };
}

/** The old three-level self-report the prober used to collect, as a mark (a UI mark always wins). */
const LEGACY: Record<ReportLevel, SelfMark> = { never: "new", seen: "heard", can: "use" };

/**
 * What the learner model already holds of a unit from judged answers alone (mean over the plan skills a map id resolves to): p x R of
 * the shown rows, traced from the plain prior (core/learner-model.ts shownOf, the model's own rule). The stored p mixes in the
 * check's claim priors (the design's gap 5), so it is never read here: a claim can never raise the check's own prior.
 */
function knownCan(cu: CourseUnits, folder: string, id: string): number | undefined {
	const ids = cu.source === "skill-map" ? unitsFor(folder, id) : [id];
	const now = new Date();
	const vals = ids.map((u) => { const rec = skillRecord(cu.folder === CONCEPT_FOLDER ? CONCEPT_FOLDER : folder, u); return rec ? shownOf(rec.evidence, memoryRecall(rec, now), "")?.can : undefined; }).filter((v): v is number => v !== undefined);
	return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}
/** What the learner model holds of each unit, and what the trust ladder gives it (solid from another course or a finished check, familiar from a pass): never below either. */
function knownOf(cu: CourseUnits, folder: string, ladder?: CourseAssessment["ladder"]): Record<string, number> {
	const out: Record<string, number> = {};
	const prior = priorBeliefs(ladder);
	for (const x of cu.units) {
		const v = Math.max(knownCan(cu, folder, x.id) ?? 0, own(prior, x.id) ?? 0);
		if (v > 0) setOwn(out, x.id, v);
	}
	return out;
}

/** Credits that named no unit are kept as extras; a miss on one notes the unit it belongs to without moving that unit's belief. */
function withExtras(state: KState, extras: CourseAssessment["extras"]): KState {
	for (const e of extras ?? []) if (!e.ok && !e.claim && e.parent && state.belief && Object.hasOwn(state.belief, e.parent)) state.missed.set(e.parent, [...(state.missed.get(e.parent) ?? []), `${e.name}: ${e.note ?? "not shown when asked"}`]);
	return state;
}

const targetOf = (cu: CourseUnits, folder: string, unit: string, weight: number, role: Target["role"] = "primary"): Target => ({ folder: cu.folder === CONCEPT_FOLDER ? CONCEPT_FOLDER : folder, unit, role, weight });

export interface KnowCheckView {
	source: CourseUnits["source"];
	units: { id: string; name: string; weight: number }[];
	/** The units by the concept tree's topics, for marking a whole topic at once (empty: show the flat list). */
	groups: UnitGroup[];
	marks: Record<string, Mark>;
	rows: UnitRow[];
	/** Marks or answers exist: the check was started. */
	started: boolean;
	/** The question budget ran out or nothing is left worth asking. */
	done: boolean;
	summary: KSummary;
	question: KQuestion;
	/** Per area (topic, else unit): what the learner said and what has been shown, from knowledgeView. */
	areas: { id: string; label: string; said: string; shown: string }[];
}

/** Claims (kept as said) and evidence (shown) per area, one knowledgeView per unit. */
function areasOf(cu: CourseUnits, folder: string, groups: UnitGroup[]): KnowCheckView["areas"] {
	const key = cu.folder === CONCEPT_FOLDER ? CONCEPT_FOLDER : folder;
	const r = selfReliability();
	const view = (id: string) => knowledgeView(skillRecord(key, id) ?? { evidence: [] }, r);
	const byId = new Map(cu.units.map((u) => [u.id, u]));
	const sets = groups.length
		? groups.map((g) => ({ id: g.id, label: g.label, ids: g.unitIds.filter((i) => byId.has(i)) }))
		: cu.units.map((u) => ({ id: u.id, label: u.name, ids: [u.id] }));
	return sets.filter((s) => s.ids.length).map((s) => ({ id: s.id, label: s.label, ...areaLines(s.ids.map(view)) }));
}

function stateOf(cu: CourseUnits, folder: string, a: CourseAssessment | null, extraMarks: Record<string, Mark> = {}): { state: KState; marks: Record<string, Mark> } {
	const marks = { ...extraMarks, ...(a?.marks ?? {}) };
	const state = withExtras(replay(cu.units, marks, a?.credits ?? [], historyPrior(a?.history), knownOf(cu, folder, a?.ladder), selfReliability()), a?.extras);
	return { state, marks };
}

/** Has the check a result to show? The one yes/no the exam card needs, without the groups, summary and next question knowCheckView also builds. */
export function knowCheckAnswered(folder: string, sessions: readonly ConceptSession[] = []): boolean {
	const cu = courseUnits(folder, sessions);
	const { state, marks } = stateOf(cu, folder, readAssessment(folder));
	return checkAnswered(unitRows(cu.units, state, marks));
}

/** What the screen shows: the units, the marks, and the result so far in plain words. */
export function knowCheckView(folder: string, sessions: readonly ConceptSession[] = []): KnowCheckView {
	const cu = courseUnits(folder, sessions);
	const a = readAssessment(folder);
	const { state, marks } = stateOf(cu, folder, a);
	const groups = groupUnits(cu.units, cu.source === "concepts" ? loadTreeState() : moduleTree(folder));
	return {
		source: cu.source,
		units: cu.units.map((x) => ({ id: x.id, name: x.name, weight: x.weight })),
		groups, areas: areasOf(cu, folder, groups),
		marks, rows: unitRows(cu.units, state, marks),
		started: Boolean(a?.marks || a?.credits?.length),
		done: Boolean(a?.done && a.credits?.length),
		summary: summarize(cu.units, state, marks),
		question: nextQuestion(cu.units, state, { marks }),
	};
}

/**
 * Step A: the person's marks. A new run: earlier answers of the last run are set aside (their evidence stays in the ledger),
 * the marks become the prior, and each changed mark is written as a claim row (kind self-report: calibration, never evidence).
 */
export function saveMarks(folder: string, sessions: readonly ConceptSession[], marks: Record<string, Mark>): KnowCheckView {
	const cu = courseUnits(folder, sessions);
	const prev = readAssessment(folder);
	const ids = new Set(cu.units.map((x) => x.id));
	const clean: Record<string, Mark> = {};
	for (const [id, m] of Object.entries(marks)) if (ids.has(id)) setOwn(clean, id, { mark: m.mark, ...(m.shaky && m.mark !== "new" ? { shaky: true } : {}) });
	const base = historyPrior(prev?.history);
	const state = replay(cu.units, clean, [], base, knownOf(cu, folder, prev?.ladder), selfReliability());
	const next: CourseAssessment = {
		folder, at: new Date().toISOString(), belief: { ...(prev?.belief ?? {}), ...state.belief }, asked: [], answers: [],
		selfReport: prev?.selfReport ?? {}, calibration: prev?.calibration ?? {},
		...(prev?.goal ? { goal: prev.goal } : {}), ...(prev?.history ? { history: prev.history } : {}), ...(prev?.ladder ? { ladder: prev.ladder } : {}),
		baseline: baselineScore(state.belief, Object.fromEntries(cu.units.map((x) => [x.id, x.weight]))),
		done: false, marks: clean, credits: [],
	};
	saveAssessment(next);
	if (cu.source === "concepts") {
		const shared = readAssessment(CONCEPT_FOLDER);
		const belief = { ...(shared?.belief ?? {}) };
		for (const [id, m] of Object.entries(clean)) setOwn(belief, id, markPrior(m.mark, m.shaky, base, selfReliability()));
		saveAssessment({ folder: CONCEPT_FOLDER, at: next.at, belief, asked: [], answers: [], selfReport: {}, calibration: {}, baseline: 0, done: true });
	}
	const level = { heard: "recall", explain: "explain", use: "apply" } as const;
	for (const [id, m] of Object.entries(clean)) {
		const before = own(prev?.marks, id);
		if (before && before.mark === m.mark && Boolean(before.shaky) === Boolean(m.shaky)) continue;
		observe({
			item: `claim:${folder}:${id}`, source: "self-report", kind: "free", correct: m.mark !== "new" && !m.shaky,
			...(m.mark !== "new" ? { level: level[m.mark] } : {}),
			...(m.shaky ? { issue: { kind: "gap" as const, text: "you said you are shaky on this" } } : {}),
			targets: [targetOf(cu, folder, id, markWeight(m.mark, m.shaky))],
		});
	}
	return knowCheckView(folder, sessions);
}

/**
 * Step B: writes what an exchange showed. Everything it credits is shown to the model-graded level only (CREDIT_WEIGHT);
 * the prerequisites of a unit shown are credited by implication at half the weight per hop, level recall.
 * Returns the number of ledger lines written.
 */
export function recordCredits(folder: string, cu: CourseUnits, credits: readonly Credit[], item: string): number {
	if (!credits.length) return 0;
	let lines = 0;
	const rows = creditTargets(cu.units, credits);
	const t = (r: { unit: string; weight: number; role: Target["role"] }) => targetOf(cu, folder, r.unit, r.weight, r.role);
	// Right answers at one level are one observation with several targets; each miss carries its own words.
	for (const level of ["recall", "explain", "apply"] as const) {
		const right = rows.filter((r) => r.correct && !r.surmised && r.level === level);
		if (right.length) { observe({ item: `${item}:${level}`, source: "probe", kind: "free", correct: true, level, targets: right.map(t) }); lines++; }
	}
	for (const r of rows.filter((r) => !r.correct)) {
		observe({
			item: `${item}:${r.level}:${r.unit}`, source: "probe", kind: "free", correct: false, level: r.level,
			issue: { kind: "gap", text: r.note ?? "not shown when asked" }, targets: [t(r)],
		});
		lines++;
	}
	const implied = rows.filter((r) => r.surmised);
	if (implied.length) { observe({ item: `${item}:implied`, source: "probe", kind: "free", correct: true, level: "recall", targets: implied.map(t) }); lines++; }
	return lines;
}

/** A name resolved to units: exactly (id, name, "A / B"), else by the closest clear unit (nearestUnit), else kept as an extra. */
export interface NameResolution {
	ids: string[];
	/** Names matched by similarity rather than exactly, for the reply. */
	resolved: { name: string; unit: string }[];
	/** Names no unit clearly means: kept as extras, attached to `parent` when one is close (or `hint`, the unit just asked). */
	extras: { name: string; parent?: string }[];
	closest: { id: string; name: string }[];
}
export function resolveName(cu: CourseUnits, raw: string, hint?: string): NameResolution {
	const refs = cu.units.map((x) => ({ id: x.id, name: x.name }));
	const infos: UnitInfo[] = cu.units.map((x) => ({ id: x.id, name: x.name, description: cu.info.get(x.id)?.description ?? "" }));
	const r = resolveUnits(refs, raw);
	const ids = new Set(r.ids);
	const resolved: NameResolution["resolved"] = [];
	const extras: NameResolution["extras"] = [];
	for (const m of r.missed) {
		const n = nearestUnit(infos, m, hint);
		if (n.kind === "match") { ids.add(n.id); resolved.push({ name: m, unit: n.id }); }
		else extras.push({ name: m, ...(n.parent ? { parent: n.parent } : {}) });
	}
	return { ids: [...ids], resolved, extras, closest: r.closest };
}

/** Share of a name's words the nearest unit's own name must hold for unitMeant (and at least two of them). */
export const NEAR_NAMED = 0.6;

/**
 * The course unit an older or loose name of the same course means ("topics" from a lesson of 9 Nov, the graph node "Occupancy
 * grid" from a chat of the course), by the resolvers the check already uses: the whole name (`whole`), else exactly one unit by
 * its words (resolveUnits), else the clear nearest unit (nearestUnit) when its own name holds at least two of the name's words and
 * most of them (NEAR_NAMED: a description, or one shared word, is a guess, and a guess is the meaning match's to make, stored as a
 * link). Never across a kind (gap 12 of one-learner-model.md): a name that only ends in a part of the unit's name, or a part that
 * only ends in the name, is its own concept ("ROS topics" is not the unit's "topics", "grid" is not "occupancy grid").
 * Undefined: no unit is meant; the name stays an extra of its own.
 */
export function unitMeant(units: readonly UnitInfo[], raw: string): { id: string; whole: boolean } | undefined {
	const key = (s: string) => conceptName(s).replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
	const k = key(raw);
	if (!k) return undefined;
	const exact = units.filter((u) => key(u.name) === k || key(u.id) === k);
	if (exact.length === 1) return { id: exact[0]!.id, whole: true };
	const r = resolveUnits(units, raw);
	const nearOf = () => {
		const n = nearestUnit(units, raw);
		const u = n.kind === "match" ? units.find((x) => x.id === n.id) : undefined;
		const c = u ? nameCover(u, raw) : undefined;
		return u && c && c.inName >= 2 && c.inName / c.words >= NEAR_NAMED ? u.id : undefined;
	};
	const near = r.ids.length === 1 && !r.missed.length ? r.ids[0] : nearOf();
	const unit = near ? units.find((u) => u.id === near) : undefined;
	if (!unit) return undefined;
	const pieces = unit.name.split(/\s*(?:[\/,;&+()]|\band\b|\bor\b|\bplus\b|\bvs\.?\b)\s*/i).map((p) => p.trim()).filter(Boolean);
	if (pieces.some((p) => isKindOf(p, raw) || isKindOf(raw, p))) return undefined;
	return { id: unit.id, whole: false };
}

/** An extra's ledger row: the idea is a concept of its own ("@concept"), so what they showed on it is not lost. */
function recordExtra(e: NonNullable<CourseAssessment["extras"]>[number], item: string): void {
	const t = conceptUnit(e.name);
	observe(e.claim
		? { item, source: "self-report", kind: "free", correct: e.ok, level: e.level, targets: [{ folder: t.folder, unit: t.skill, role: "primary", weight: markWeight(e.level === "recall" ? "heard" : e.level === "apply" ? "use" : "explain", false) }] }
		: { item, source: "probe", kind: "free", correct: e.ok, level: e.level, ...(e.ok ? {} : { issue: { kind: "gap" as const, text: e.note ?? "not shown when asked" } }), targets: [{ folder: t.folder, unit: t.skill, role: "primary", weight: CREDIT_WEIGHT[e.level] }] });
}

/** What the learner said in prose they know, as claim rows (calibration, never evidence). A name no unit clearly means is kept as an extra claim. */
export function recordClaims(folder: string, cu: CourseUnits, claims: readonly { unit: string; level: "new" | "recall" | "explain" | "apply" }[], hint?: string): { resolved: NameResolution["resolved"]; extras: NonNullable<CourseAssessment["extras"]> } {
	const resolved: NameResolution["resolved"] = [];
	const extras: NonNullable<CourseAssessment["extras"]> = [];
	for (const c of claims) {
		const r = resolveName(cu, c.unit, hint);
		resolved.push(...r.resolved);
		for (const e of r.extras) {
			if (c.level === "new") continue; // "new to me" about something the course has no unit for: nothing to keep
			const x = { name: e.name, ...(e.parent ? { parent: e.parent } : {}), level: c.level, ok: true, claim: true };
			extras.push(x);
			recordExtra(x, `claim:${folder}:${conceptName(e.name)}`);
		}
		for (const id of r.ids) {
			observe({
				item: `claim:${folder}:${id}`, source: "self-report", kind: "free", correct: c.level !== "new",
				...(c.level !== "new" ? { level: c.level } : {}),
				targets: [targetOf(cu, folder, id, markWeight(c.level === "new" ? "new" : c.level === "recall" ? "heard" : c.level === "apply" ? "use" : "explain", false))],
			});
		}
	}
	return { resolved, extras };
}

/**
 * What the learner said about a course, in any chat, kept on THAT course's units as said (claims, never evidence): "I passed
 * matrix computations, I understand it well, only the error analysis is fuzzy" in a Computer Graphics chat lands on MATRIS. A claim
 * whose idea is the course itself (its slug, title, full name or code, or "*") covers every unit of it; any other name is matched
 * to the course's units as recordClaims does (a name no unit means is kept as an idea of its own). Whole-course claims are written
 * first, so a named unit's own claim is the newer one. Returns what each name became.
 */
export function recordCourseClaims(folder: string, claims: readonly { unit: string; level: "new" | "recall" | "explain" | "apply" }[], sessions: readonly ConceptSession[] = []): { whole: number; resolved: NameResolution["resolved"]; extras: NonNullable<CourseAssessment["extras"]> } {
	const cu = courseUnits(folder, sessions);
	const f = getFolder(folder);
	const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}*]+/gu, " ").trim();
	const selfNames = new Set([folder, f?.title, f?.name, f?.studyflowCode, f?.studyflowCourse, "*"].filter((x): x is string => Boolean(x)).map(norm));
	const whole = claims.filter((c) => selfNames.has(norm(c.unit)));
	const named = claims.filter((c) => !selfNames.has(norm(c.unit)));
	for (const c of whole) {
		for (const u of cu.units) {
			observe({
				item: `claim:${folder}:${u.id}`, source: "self-report", kind: "free", correct: c.level !== "new",
				...(c.level !== "new" ? { level: c.level } : {}),
				targets: [targetOf(cu, folder, u.id, markWeight(c.level === "new" ? "new" : c.level === "recall" ? "heard" : c.level === "apply" ? "use" : "explain", false))],
			});
		}
	}
	const r = recordClaims(folder, cu, named);
	return { whole: whole.length, resolved: r.resolved, extras: r.extras };
}

export interface StepInput {
	/** Ideas the learner said in their own words they know (claims, not evidence). */
	claims?: { unit: string; level: "new" | "recall" | "explain" | "apply" }[];
	/** What the last explanation or task showed, per unit. */
	credits?: Credit[];
	/** The older one-answer form: a unit and whether it was right. */
	answered?: { skill: string; correct: boolean; itemId?: string };
	/** The person chose this unit to explain. */
	pick?: string;
	/** The old three-level self-report, used only for units the person did not mark. */
	selfReport?: Record<string, ReportLevel>;
	history?: CourseHistory;
	goal?: CourseAssessment["goal"];
	budget?: number;
	/**
	 * A scoped probe (docs/design/opening-policy.md, move 3): only these units (ids or names: the material that comes next) are asked,
	 * there is no question budget (it stops when nothing in scope is worth asking), and the course check's own state (`done`, its
	 * pending question) is left as it is. Level 1 (solid) units are never asked. Absent: the course check.
	 */
	scope?: readonly string[];
	/** The trust ladder's labelled items (server/learner-model.ts ladder()), read fresh by the caller: level 1 and 2 items connected to a unit in code seed its prior. */
	ladder?: readonly LadderItem[];
	/** The prober's judgement: this ladder item covers this unit. Validated against the list; kept across calls. */
	related?: { unit: string; item: string }[];
	/**
	 * Was the pending pick actually put to the learner (by its name)? A pick the teacher passed over is released, not failed.
	 * Absent: unknown, treated as asked (the old behaviour, for callers that cannot see the chat).
	 */
	pendingAsked?: (name: string, unit: string) => boolean;
	/** Knowledge questions put to the learner in this check's chat, counted from the transcript: each spends the budget, whatever unit it was on. */
	questions?: number;
	/** The unit each answered question was actually on (agent/tools/probe.ts questionUnits): asked, so never chosen again for that kind. */
	askedOn?: readonly { unit: string; level: "recall" | "explain" | "apply" }[];
	/** The course check ends now by the prober's judgement (nothing new is worth asking, or the learner asked to stop): a stop, never a question to them about it. */
	decided?: boolean;
}
export interface StepResult {
	cu: CourseUnits;
	question: KQuestion;
	state: KState;
	summary: KSummary;
	baseline: number;
	asked: number;
	assessment: CourseAssessment;
	/** Names no unit matched, each with the nearest units, so the caller can retry just those. */
	unknown: { unit: string; closest: { id: string; name: string }[] }[];
	/** Names matched to a unit by similarity (not exactly), so the prober sees what they were taken for. */
	resolved: { name: string; unit: string }[];
	/** What the learner showed that no unit names, kept with the closest unit. */
	extras: NonNullable<CourseAssessment["extras"]>;
	/** The ladder's priors in effect for the course's units, and `related` items refused. */
	priors: Record<string, UnitPrior>;
	refused: string[];
}

/** One call of probe_next: record what the last exchange showed, then choose the next question (or stop). */
export function knowCheckStep(folder: string, sessions: readonly ConceptSession[], input: StepInput): StepResult {
	const cu = courseUnits(folder, sessions);
	const prev = readAssessment(folder);
	const ids = new Set(cu.units.map((x) => x.id));
	const history = input.history ?? prev?.history;
	const marks: Record<string, Mark> = {};
	for (const [id, lvl] of Object.entries(input.selfReport ?? {})) if (ids.has(id) && LEGACY[lvl]) setOwn(marks, id, { mark: LEGACY[lvl] });
	for (const [id, m] of Object.entries(prev?.marks ?? {})) setOwn(marks, id, m);

	// The trust ladder: what the app already holds becomes the prior (solid is never asked, familiar gets a light question).
	const scoped = input.scope !== undefined;
	const pending = scoped ? prev?.scopePending : prev?.pending;
	const resolveUnit = (raw: string): string | undefined => resolveName(cu, raw, pending?.unit).ids[0];
	const judged = modelPriors(input.ladder ?? [], input.related ?? [], resolveUnit);
	const keptByModel = Object.fromEntries(Object.entries(prev?.ladder ?? {}).filter(([u, p]) => p.by === "model" && ids.has(u)));
	// Code-connected items are read fresh each call; with no ladder given (an older caller) the stored ones stay.
	const fromCode = input.ladder ? codePriors(input.ladder.map((i) => ({ ...i, unitIds: i.unitIds.filter((u) => ids.has(u)), ...(i.inPart ? { inPart: i.inPart.filter((u) => ids.has(u)) } : {}) }))) : Object.fromEntries(Object.entries(prev?.ladder ?? {}).filter(([, p]) => p.by === "code"));
	const priors = mergePriors(fromCode, keptByModel, judged.priors);

	// What just arrived. A question the app asked and the model reported nothing on is a miss, said plainly.
	const unknown: StepResult["unknown"] = [];
	const resolved: StepResult["resolved"] = [];
	const refs = cu.units.map((x) => ({ id: x.id, name: x.name }));
	const miss = (raw: string, r: ReturnType<typeof resolveUnits>) => unknown.push({ unit: raw, closest: r.closest });
	const claimed = recordClaims(folder, cu, input.claims ?? [], pending?.unit);
	resolved.push(...claimed.resolved);
	const extras: NonNullable<CourseAssessment["extras"]> = [...claimed.extras];
	const fresh: Credit[] = [];
	for (const c of input.credits ?? []) {
		const r = resolveName(cu, c.unit, pending?.unit);
		resolved.push(...r.resolved);
		for (const e of r.extras) {
			const x = { name: e.name, ...(e.parent ? { parent: e.parent } : {}), level: c.level, ok: c.ok, ...(c.note ? { note: c.note } : {}) };
			extras.push(x);
			recordExtra(x, `kc:${folder}:extra:${conceptName(e.name)}:${(prev?.extras?.length ?? 0) + extras.length}`);
		}
		for (const unit of r.ids) fresh.push({ ...c, unit, ...(pending && pending.unit === unit && pending.kind === (c.level === "apply" ? "apply" : "explain") ? { asked: true } : {}) });
	}
	if (input.answered) {
		const r = resolveName(cu, input.answered.skill, pending?.unit);
		resolved.push(...r.resolved);
		if (r.ids.length) fresh.push({ unit: r.ids[0]!, level: pending?.kind === "explain" || (!pending && !input.answered.itemId) ? "explain" : "apply", ok: input.answered.correct, asked: true });
		else miss(input.answered.skill, resolveUnits(refs, input.answered.skill));
	}
	const answeredSomething = Boolean(input.credits?.length || input.answered);
	const pendingName = pending ? cu.info.get(pending.unit)?.name ?? pending.unit : "";
	const wasAsked = pending ? (input.pendingAsked ? input.pendingAsked(pendingName, pending.unit) : true) : false;
	if (pending && wasAsked && answeredSomething && !fresh.some((c) => c.unit === pending.unit && (pending.kind === "apply") === (c.level === "apply"))) {
		fresh.push({ unit: pending.unit, level: pending.kind, ok: false, asked: true, note: "not shown when asked" });
	}
	const credits = [...(prev?.credits ?? []), ...fresh];
	recordCredits(folder, cu, fresh, `kc:${folder}:${credits.length}`);

	const base = historyPrior(history);
	const allExtras = [...(prev?.extras ?? []), ...extras];
	const state = withExtras(replay(cu.units, marks, credits, base, knownOf(cu, folder, priors), selfReliability()), allExtras);
	// A question that was on a unit asked it, whether or not the report marked its credit `asked` (an off-strand question never did).
	for (const q of input.askedOn ?? []) {
		const id = resolveName(cu, q.unit).ids[0];
		if (id && Object.hasOwn(state.belief, id)) { (q.level === "apply" ? state.askedApply : state.askedExplain).add(id); state.lastAsked = id; }
	}
	// A scoped probe asks only its scope, and never a unit the ladder holds as solid (level 1).
	const within = scoped ? new Set((input.scope ?? []).flatMap((raw) => resolveName(cu, raw).ids).filter((id) => priors[id]?.level !== 1)) : undefined;
	let question: KQuestion = nextQuestion(cu.units, state, { marks, ...(input.budget ? { budget: input.budget } : {}), ...(within ? { within } : {}), ...(input.questions !== undefined ? { asked: input.questions } : {}) });
	const picked = input.pick ? resolveName(cu, input.pick) : undefined;
	if (picked && !picked.ids.length) miss(input.pick!, resolveUnits(refs, input.pick!));
	if (picked?.ids.length) question = { stop: false, kind: "explain", unit: picked!.ids[0]!, gain: 0, candidates: [] };
	if (input.decided && !scoped) question = { stop: true, reason: "decided" };
	const weights = Object.fromEntries(cu.units.map((x) => [x.id, x.weight]));
	const baseline = baselineScore(state.belief, weights);
	const askedUnits = [...new Set([...state.askedExplain, ...state.askedApply])];
	const goal = input.goal || prev?.goal ? { ...(prev?.goal ?? {}), ...(input.goal ?? {}) } : undefined;
	const assessment: CourseAssessment = {
		folder, at: new Date().toISOString(), belief: { ...(prev?.belief ?? {}), ...state.belief }, asked: askedUnits,
		answers: credits.filter((c) => c.asked).map((c) => ({ skill: c.unit, correct: c.ok })),
		selfReport: { ...(prev?.selfReport ?? {}), ...(input.selfReport ?? {}) }, calibration: prev?.calibration ?? {},
		...(goal ? { goal } : {}), ...(history ? { history } : {}), baseline, done: scoped ? prev?.done ?? false : question.stop,
		...(Object.keys(marks).length ? { marks } : {}), credits, ...(Object.keys(priors).length ? { ladder: priors } : {}), ...(allExtras.length ? { extras: allExtras } : {}),
		...(scoped ? (prev?.pending ? { pending: prev.pending } : {}) : question.stop ? {} : { pending: { unit: question.unit, kind: question.kind } }),
		...(scoped ? (question.stop ? {} : { scopePending: { unit: question.unit, kind: question.kind } }) : prev?.scopePending ? { scopePending: prev.scopePending } : {}),
		...(prev?.strands ? { strands: prev.strands } : {}), ...(prev?.concludedAt ? { concludedAt: prev.concludedAt } : {}),
	};
	saveAssessment(assessment);
	return { cu, question, state, summary: summarize(cu.units, state, marks), baseline, asked: questionsSpent(state, input.questions), assessment, unknown, resolved, extras, priors, refused: judged.refused };
}

// ─── The course map the learner sees during the check ────────────────────

export interface CheckMapTopic { id: string; label: string; status: TopicStatus }
/**
 * The course's topics in course order (the skill map's own order, else the concepts'), each with where it stands in this
 * check: not asked yet, or asked and holds / partly / new. Plain words only: no ids shown, no beliefs, no gains.
 */
export function checkMap(folder: string, sessions: readonly ConceptSession[] = []): { topics: CheckMapTopic[]; current?: string } {
	const cu = courseUnits(folder, sessions);
	if (!cu.units.length) return { topics: [] };
	const a = readAssessment(folder);
	const { state } = stateOf(cu, folder, a);
	const status = topicStatuses(cu.units, state, a?.credits ?? []);
	const order = [...cu.info.keys()].filter((id) => Object.hasOwn(status, id));
	const topics = order.map((id) => ({ id, label: topicLabel(cu.info.get(id)?.name ?? id), status: status[id]! }));
	return { topics, ...(a?.pending && !a.done ? { current: a.pending.unit } : {}) };
}

// ─── The check's result, for the course plan ─────────────────────────────

/**
 * What a finished course check found, per unit, with the result in words: what the plan stage writes the plan from and what
 * refits a plan written before it (core/plan-fit.ts). Null while no check has finished.
 */
export function checkResult(folder: string, sessions: readonly ConceptSession[] = []): (CheckResult & { source: CourseUnits["source"]; summary: KSummary }) | null {
	const a = readAssessment(folder);
	if (!a?.done) return null;
	const cu = courseUnits(folder, sessions);
	const { state, marks } = stateOf(cu, folder, a);
	const summary = summarize(cu.units, state, marks);
	const shakyNames = new Set(summary.shaky.map((x) => x.name));
	const units: CheckUnit[] = unitRows(cu.units, state, marks).map((r) => ({ id: r.id, name: r.name, held: r.held, shaky: !r.held && (shakyNames.has(r.name) || r.missed.length > 0), missed: r.missed }));
	return { at: a.at, baseline: a.baseline, units, source: cu.source, summary };
}

/** The check's units a plan skill stands for: its skill-map ids (and its own id), or its concept names for a check over concepts. */
export const checkUnitsOf = (source: CourseUnits["source"]) => (s: Skill): string[] => (source === "skill-map" ? [...(s.map ?? []), s.id] : s.concepts.map(conceptName));

/** The plan fitted to the finished check, or null when there is none. No model call. */
export function fitToCheck(folder: string, plan: CoursePlan, sessions: readonly ConceptSession[] = []): { plan: CoursePlan; summary: string } | null {
	const check = checkResult(folder, sessions);
	return check ? fitPlan(plan, check, checkUnitsOf(check.source)) : null;
}

/** probe_done of a course check: the prober's map is kept with the course's assessment, which is now concluded. */
export function concludeCourseCheck(folder: string, strands: readonly { strand: string; assessment: string; evidence?: string }[]): CourseAssessment {
	const prev = readAssessment(folder);
	const at = new Date().toISOString();
	const next: CourseAssessment = {
		...(prev ?? { folder, belief: {}, asked: [], answers: [], selfReport: {}, calibration: {}, baseline: 0 }),
		folder, at, done: true, concludedAt: at,
		strands: strands.map((s) => ({ strand: s.strand, assessment: s.assessment, ...(s.evidence ? { evidence: s.evidence } : {}) })),
	};
	delete next.pending;
	saveAssessment(next);
	return next;
}

/** The check has been concluded (probe_done): what setup's plan waits for. */
export const checkConcluded = (folder: string): boolean => Boolean(readAssessment(folder)?.concludedAt);
