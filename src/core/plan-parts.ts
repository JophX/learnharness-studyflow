/**
 * The course plan written in parts, so that no single reply is large (Prestanda: a whole plan is ~96 KB of JSON and was cut
 * off at the output cap, twice). First a skeleton (everything but the skills and the long briefs), then one part per module.
 * Each part is checked on arrival by the rules the whole plan is checked by (core/plan-rules.ts planProblems), run on the plan
 * as far as it is known: modules not yet written stand in as stubs built from the skeleton. The merged plan has the same shape
 * as a plan submitted in one piece and is checked once more as a whole. Pure.
 */
import type { CoursePlan, Module, Skill } from "./contracts/course-plan.ts";
import { planProblems, type PlanContext } from "./plan-rules.ts";

/** A module as the skeleton states it: the story and the budget, no skills yet. */
export interface SkeletonModule {
	id: string;
	title: string;
	why: string;
	requires: string[];
	/** Assignment names this module prepares for; the part gives the skills (`supports` of the part). */
	supports: { assignment: string }[];
	targetDate?: string;
	needBy?: string;
	/** How many skills the module part will have: their ids are `<id>.k1` to `<id>.k<skillCount>`. */
	skillCount: number;
	/** The minutes the module's skills add up to, at most. */
	budgetMin: number;
	brief: { wayIn: string; tieTogether: string };
	/** The id of the StudyFlow part this module covers (from the evidence's list), or absent. */
	studyflowPart?: string;
}
export type PlanSkeleton = Omit<CoursePlan, "course" | "modules" | "revisions"> & { revisions?: CoursePlan["revisions"]; modules: SkeletonModule[] };
/** One module's skills and the long parts of its brief. */
export interface ModulePart {
	id: string;
	skills: Skill[];
	brief: { analogies: string[]; experiences: Module["brief"]["experiences"]; misconceptions: string[]; examItems: string[] };
	supports?: { assignment: string; skills: string[] }[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
export const MODULE_MIN_TOLERANCE = 1.15;

/** The skill ids a skeleton module promises. */
export const skillIdsOf = (m: Pick<SkeletonModule, "id" | "skillCount">): string[] => Array.from({ length: Math.max(0, m.skillCount) }, (_, i) => `${m.id}.k${i + 1}`);

/** A module part's place-holder: skills that only carry ids and a chain, so the plan rules can run before the part exists. */
function stubOf(m: SkeletonModule): Module {
	const ids = skillIdsOf(m);
	const each = Math.min(30, Math.max(5, Math.round(m.budgetMin / Math.max(1, ids.length))));
	return {
		id: m.id, title: m.title, why: m.why, requires: m.requires,
		skills: ids.map((id, j) => ({ id, statement: "can do the work of this module", concepts: ["stub"], requires: j > 0 ? [ids[j - 1]!] : [], plannedMin: each, examWeight: 0, depth: "working" as const })),
		brief: { ...m.brief, analogies: [], experiences: [], misconceptions: [], examItems: [] },
		supports: m.supports.map((s) => ({ assignment: s.assignment, skills: ids.slice(0, 1) })),
		...(m.targetDate ? { targetDate: m.targetDate } : {}),
		...(m.needBy ? { needBy: m.needBy } : {}),
		...(m.studyflowPart ? { studyflowPart: m.studyflowPart } : {}),
	};
}

/** The module as it is in the plan: the skeleton's story and the part's skills and brief. */
export function moduleFrom(m: SkeletonModule, part: ModulePart): Module {
	const { skillCount: _c, budgetMin: _b, brief, supports, ...rest } = m;
	return {
		...rest,
		skills: part.skills,
		brief: { wayIn: brief.wayIn, analogies: part.brief.analogies, experiences: part.brief.experiences, misconceptions: part.brief.misconceptions, tieTogether: brief.tieTogether, examItems: part.brief.examItems },
		supports: supports.map((s) => ({ assignment: s.assignment, skills: part.supports?.find((p) => p.assignment === s.assignment)?.skills ?? [] })),
	};
}

/** The plan as far as it is written: the parts so far, a stub for each module still to come. */
function partialPlan(sk: PlanSkeleton, parts: ReadonlyMap<string, ModulePart>, course: string): CoursePlan {
	return {
		version: 2, course, kind: sk.kind, title: sk.title, goal: sk.goal,
		modules: sk.modules.map((m) => { const part = parts.get(m.id); return part ? moduleFrom(m, part) : stubOf(m); }),
		examSpine: sk.examSpine, mocks: sk.mocks, gradeLadder: sk.gradeLadder, depthBranches: sk.depthBranches, lectures: sk.lectures,
		assumptions: sk.assumptions, risks: sk.risks, revisions: sk.revisions ?? [],
	};
}

/** The whole plan, once every module has its part. Same shape as a plan submitted in one piece. */
export function mergePlan(sk: PlanSkeleton, parts: ReadonlyMap<string, ModulePart>, course: string): CoursePlan {
	return partialPlan(sk, parts, course);
}

/** What is wrong with the skeleton, in words. The plan rules run on the skeleton with each module's skills as stubs. */
export function skeletonProblems(raw: unknown, ctx: PlanContext = {}): string[] {
	if (!isObj(raw)) return ["The skeleton must be one JSON object."];
	const sk = raw as unknown as PlanSkeleton;
	const out: string[] = [];
	if (!Array.isArray(sk.modules) || sk.modules.length === 0) return ["The skeleton needs at least one module in `modules`."];
	const ids = new Set<string>();
	for (const [i, m] of sk.modules.entries()) {
		if (!isObj(m) || !text(m.id)) { out.push(`Module ${i + 1} has no id.`); continue; }
		const where = m.id;
		if (ids.has(where)) out.push(`Module id ${where} is used more than once.`);
		ids.add(where);
		if (!Number.isInteger(m.skillCount) || m.skillCount < 1 || m.skillCount > 12) out.push(`${where}: skillCount must be a whole number from 1 to 12 (the module's skills will be ${where}.k1 to ${where}.kN).`);
		else if (typeof m.budgetMin !== "number" || !(m.budgetMin >= 5 * m.skillCount && m.budgetMin <= 30 * m.skillCount)) out.push(`${where}: budgetMin must be the minutes of its ${m.skillCount} skills together, ${5 * m.skillCount} to ${30 * m.skillCount}.`);
		if (!isObj(m.brief) || !text(m.brief.wayIn) || !text(m.brief.tieTogether)) out.push(`${where}: brief needs wayIn and tieTogether (the skeleton carries only these two; the rest comes with the module).`);
		if (!Array.isArray(m.supports) || m.supports.some((s) => !isObj(s) || !text(s.assignment))) out.push(`${where}: supports must be a list of { assignment } (names only; the skills come with the module).`);
		if (!Array.isArray(m.requires)) out.push(`${where}: requires must be a list of module ids.`);
		if (m.studyflowPart !== undefined && !text(m.studyflowPart)) out.push(`${where}: studyflowPart must be the id of a StudyFlow part from the evidence, or left out.`);
	}
	if (out.length) return out;
	// The plan rules, on stubs. Coverage, hours per skill, map ids and misconceptions need the real skills: they run per module and on the whole plan.
	const stubs = partialPlan(sk, new Map(), "skeleton");
	// A deep dive's artifacts are the modules' experiences, which come with the parts.
	const { blueprint, capacityMin, skillMap: _map, priorAttempt: _prior, citable: _cites, ...keep } = ctx;
	const rules = planProblems(stubs, { ...keep, ...(blueprint?.grades ? { blueprint: { skills: [], grades: blueprint.grades } } : {}) });
	out.push(...rules);
	const budget = sk.modules.reduce((a, m) => a + m.budgetMin, 0);
	if (capacityMin !== undefined && budget > capacityMin && !(Array.isArray(sk.risks) ? sk.risks : []).some((r) => /^\s*cuts?\b/i.test(r))) {
		out.push(`The module budgets add up to ${budget} min but only ${capacityMin} min fit before the exam. Lower the budgets of the modules with the least exam weight, or add a risks line starting "Cuts:" that says what is cut and why.`);
	}
	return out;
}

/** What is wrong with one module's part, in words about that module only. */
export function moduleProblems(raw: unknown, sk: PlanSkeleton, parts: ReadonlyMap<string, ModulePart>, ctx: PlanContext = {}): string[] {
	if (!isObj(raw)) return ["The module must be one JSON object."];
	const part = raw as unknown as ModulePart;
	const m = sk.modules.find((e) => e.id === part.id);
	if (!m) return [`${String(part.id)} is not a module of the skeleton (${sk.modules.map((e) => e.id).join(", ")}).`];
	const out: string[] = [];
	if (!Array.isArray(part.skills)) return [`${m.id}: skills must be a list of ${m.skillCount} skills.`];
	const want = skillIdsOf(m);
	if (part.skills.length !== m.skillCount) out.push(`${m.id}: the skeleton promises ${m.skillCount} skills (${want[0]} to ${want[want.length - 1]}), this has ${part.skills.length}.`);
	part.skills.forEach((s, j) => { if (isObj(s) && s.id !== want[j]) out.push(`${m.id}: skill ${j + 1} must have id ${want[j] ?? `${m.id}.k${j + 1}`}, not ${String(s.id)}.`); });
	if (!isObj(part.brief)) out.push(`${m.id}: brief (analogies, experiences, misconceptions, examItems) is missing.`);
	else for (const k of ["analogies", "experiences", "misconceptions", "examItems"] as const) if (!Array.isArray(part.brief[k])) out.push(`${m.id}: brief.${k} must be a list.`);
	for (const s of m.supports) {
		const mine = part.supports?.find((p) => p.assignment === s.assignment);
		if (!mine || !Array.isArray(mine.skills) || !strings(mine.skills) || mine.skills.length === 0) out.push(`${m.id}: supports needs { assignment: "${s.assignment}", skills: [...] } with the skills of this module that prepare for it.`);
	}
	if (out.length) return out;
	const planned = part.skills.reduce((a, s) => a + (typeof s?.plannedMin === "number" ? s.plannedMin : 0), 0);
	if (planned > m.budgetMin * MODULE_MIN_TOLERANCE) out.push(`${m.id}: the skills add up to ${planned} min but the skeleton gives this module ${m.budgetMin} min. Shorten skills, or mark the least weighty ones depth survey.`);
	// The plan rules on the plan as far as it is written; only what concerns this module is sent back. Coverage, hours and variety are the whole plan's.
	const here = new Map(parts).set(m.id, part);
	const { blueprint: _b, capacityMin: _c, assignments: _a, ...keep } = ctx;
	const mine = new RegExp(`^${m.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`);
	for (const p of planProblems(partialPlan(sk, here, "partial"), keep)) {
		if (mine.test(p) || /cycle/.test(p)) out.push(p);
	}
	return out;
}

/** The modules a list of whole-plan problems is about (a problem starting with "m3" or "m3.k2" is about m3). */
export function modulesNamedIn(problems: readonly string[], sk: PlanSkeleton): string[] {
	const named = new Set<string>();
	for (const p of problems) for (const m of sk.modules) if (new RegExp(`(^|[^\\w.])${m.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(p)) named.add(m.id);
	return [...named];
}

/** A whole plan as its skeleton and parts (the other way round from mergePlan): what a model writing in parts would send. */
export function splitPlan(plan: CoursePlan): { skeleton: PlanSkeleton; parts: ModulePart[] } {
	const { course: _course, modules, ...rest } = plan;
	const skeleton = {
		...rest,
		modules: modules.map((m): SkeletonModule => {
			const { skills, brief, supports, ...head } = m;
			return { ...head, supports: supports.map((s) => ({ assignment: s.assignment })), skillCount: skills.length, budgetMin: skills.reduce((a, s) => a + s.plannedMin, 0), brief: { wayIn: brief.wayIn, tieTogether: brief.tieTogether } };
		}),
	};
	const parts = modules.map((m): ModulePart => ({
		id: m.id, skills: m.skills,
		brief: { analogies: m.brief.analogies, experiences: m.brief.experiences, misconceptions: m.brief.misconceptions, examItems: m.brief.examItems },
		...(m.supports.length ? { supports: m.supports } : {}),
	}));
	return { skeleton, parts };
}
