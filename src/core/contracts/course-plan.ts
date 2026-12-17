/**
 * B01: the course plan v2 (DESIGN 15.1) and its checks. Opus writes it as JSON; the validator returns problems in words
 * so the planner can fix and retry. A v1 plan (one text line per lesson) converts with `planFromLessons`. Pure.
 */
import type { CatchUpKind } from "../catch-up.ts";
import type { FolderLesson } from "./chat.ts";

export interface Expedition {
	id: string;
	kind: "read" | "watch" | "run" | "build" | "explore" | "play" | "observe" | "by-hand";
	title: string;
	why: string;
	timeboxMin: number;
	url?: string;
	path?: string;
	docId?: string;
	before: string;
	steps: string[];
	deliverable: string;
	skills: string[];
}
export interface Skill {
	/** "m4.k3" */
	id: string;
	/** "can ..." */
	statement: string;
	/** Concept names, the same names as the library. */
	concepts: string[];
	requires: string[];
	/** 5-30 minutes. */
	plannedMin: number;
	/** Share of typical exam points, 0-1. */
	examWeight: number;
	depth: "survey" | "working" | "deep";
	/** U01: the skill-map ids this skill refines ("row-reduction"), so the probe's beliefs and the exam tags reach it. */
	map?: string[];
}
export interface Module {
	id: string;
	title: string;
	why: string;
	requires: string[];
	skills: Skill[];
	lessons?: { id: string; title: string; skills: string[]; plannedMin: number }[];
	brief: { wayIn: string; analogies: string[]; experiences: Expedition[]; misconceptions: string[]; tieTogether: string; examItems: string[] };
	supports: { assignment: string; skills: string[] }[];
	needBy?: string;
	targetDate?: string;
	studyflow?: { courseId: string; nodeId?: string; taskId?: string; ref: string };
	/** The id of the part StudyFlow already holds for this module's topic. The module is linked to it (StudyFlow keeps its hours, status and dates); absent: the module is added as a new part. */
	studyflowPart?: string;
}
/** One entry of the anchor map. Entries written before D01 have no `kind`, which reads as a lecture. */
export interface PlanAnchor {
	unit: string;
	eventId?: string;
	kind?: CatchUpKind;
	title: string;
	date?: string;
	docs: string[];
	skills: string[];
	/** D03: when the anchor's units are needed, if before `date` (a piece of work: its first block, else its opening). */
	needBy?: string;
	/** D04: graded work is tutored, never answered. Absent: a piece of work is graded, anything else is not. */
	graded?: boolean;
	/** D04: the learner does it alone; the app gives steps and times only. */
	structureOnly?: boolean;
}
export interface CoursePlan {
	version: 2;
	course: string;
	kind: "course" | "deep-dive";
	title: string;
	goal: { statement: string; grade?: string; examDate?: string };
	modules: Module[];
	/** Checkpoints: after a module, test what was learned. `items` are exam-bank ids; with no bank, `skills` and `note` say what to practise and from where. */
	examSpine: { afterModule: string; items: string[]; skills?: string[]; note?: string }[];
	mocks: { targetDate?: string; examId?: string }[];
	gradeLadder: { grade: string; skills: string[] }[];
	depthBranches: { id: string; title: string; why: string; minutes: number; expedition?: Expedition }[];
	/** The anchor map (D01): every dated item that carries content. The name stays `lectures`; `kind` says what it is (rule 31). */
	lectures: PlanAnchor[];
	assumptions: string[];
	risks: string[];
	/** A course made from a topic: where it came from (core/topic-seed.ts), for the planner of each of its lessons. */
	seed?: { text: string; chat?: string };
	/** How the plan is fitted to the learner (core/plan-fit.ts): from the course check, or not at all (they planned without it). Absent: an older plan, not fitted. */
	fit?: PlanFit;
	revisions:{ at: string; by: "opus" | "sonnet" | "code" | "you"; reason: string; summary: string }[];
}

export interface PlanFit {
	/** "check": fitted to the course check's result; "none": made without one (the learner skipped it), so the lessons fit it. */
	by: "check" | "none";
	at: string;
	/** Share of the exam points the check says they would get today. */
	baseline?: number;
	/** The first module that is not already held: where the teaching starts. */
	start?: string;
	/** Skills the check showed held: cut to a short check (survey, SKILL_MIN). */
	held?: string[];
	/** Skills the check found shaky or missed. */
	shaky?: string[];
	/** Each changed skill as the plan writer had it, so a later check refits from the original, never from a refit. */
	was?: Record<string, { plannedMin: number; depth: Skill["depth"] }>;
}

export const SKILL_MIN = 5;
export const SKILL_MAX = 30;
const DEPTHS = ["survey", "working", "deep"];
const KINDS = ["course", "deep-dive"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const list = (v: unknown) => Array.isArray(v);

export const allSkills = (plan: Pick<CoursePlan, "modules">): Skill[] => plan.modules.flatMap((m) => m.skills);

/** A cycle in `edges` (id -> ids it requires) as "a -> b -> a", or undefined. */
function findCycle(edges: Map<string, string[]>): string | undefined {
	const state = new Map<string, 1 | 2>();
	const stack: string[] = [];
	const visit = (id: string): string | undefined => {
		state.set(id, 1);
		stack.push(id);
		for (const next of edges.get(id) ?? []) {
			if (!edges.has(next)) continue;
			if (state.get(next) === 1) return [...stack.slice(stack.indexOf(next)), next].join(" -> ");
			if (!state.has(next)) { const c = visit(next); if (c) return c; }
		}
		stack.pop();
		state.set(id, 2);
		return undefined;
	};
	for (const id of edges.keys()) if (!state.has(id)) { const c = visit(id); if (c) return c; }
	return undefined;
}

/** What is wrong with a plan, in words the planner can act on. Empty when it is sound. */
export function validatePlan(plan: unknown): string[] {
	if (!isObj(plan)) return ["This is not a course plan: it must be one JSON object."];
	const p: string[] = [];
	if (plan.version !== 2) p.push("version must be 2.");
	if (!text(plan.course)) p.push("course (the folder slug) is missing.");
	if (plan.kind === "reexam") p.push('kind "reexam" is a mode, not a plan: write a course (kind "course") that starts from what the learner holds and where their understanding broke.');
	else if (!KINDS.includes(plan.kind as string)) p.push(`kind must be one of ${KINDS.join(", ")}.`);
	if (!text(plan.title)) p.push("title is missing.");
	if (!isObj(plan.goal) || !text(plan.goal.statement)) p.push("goal.statement is missing: the goal in the learner's own words.");
	for (const key of ["examSpine", "mocks", "gradeLadder", "depthBranches", "lectures", "assumptions", "risks", "revisions"]) {
		if (!list(plan[key])) p.push(`${key} must be a list (it may be empty).`);
	}
	if (!list(plan.modules) || (plan.modules as unknown[]).length === 0) return [...p, "A plan needs at least one module."];

	const modules = plan.modules as unknown[];
	const moduleIds = new Set<string>();
	const skillIds = new Set<string>();
	const skillById = new Map<string, Skill>();
	for (const [i, raw] of modules.entries()) {
		if (!isObj(raw) || !text(raw.id)) { p.push(`Module ${i + 1} has no id.`); continue; }
		const mid = raw.id as string;
		if (moduleIds.has(mid)) p.push(`Module id ${mid} is used more than once.`);
		moduleIds.add(mid);
		if (!text(raw.title)) p.push(`${mid}: title is missing.`);
		if (!text(raw.why)) p.push(`${mid}: why is missing.`);
		if (!list(raw.requires)) p.push(`${mid}: requires must be a list of module ids.`);
		if (!isObj(raw.brief)) p.push(`${mid}: the brief is missing (wayIn, analogies, experiences, misconceptions, tieTogether, examItems).`);
		else {
			if (!text(raw.brief.wayIn)) p.push(`${mid}: brief.wayIn is missing.`);
			if (!text(raw.brief.tieTogether)) p.push(`${mid}: brief.tieTogether is missing.`);
			for (const key of ["analogies", "experiences", "misconceptions", "examItems"]) if (!list(raw.brief[key])) p.push(`${mid}: brief.${key} must be a list.`);
		}
		if (!list(raw.supports)) p.push(`${mid}: supports must be a list (it may be empty).`);
		if (!list(raw.skills) || (raw.skills as unknown[]).length === 0) { p.push(`${mid}: a module needs at least one skill.`); continue; }
		for (const [j, s] of (raw.skills as unknown[]).entries()) {
			if (!isObj(s) || !text(s.id)) { p.push(`${mid}: skill ${j + 1} has no id.`); continue; }
			const id = s.id as string;
			if (!id.startsWith(`${mid}.`)) p.push(`${id}: a skill id starts with its module id and a dot, like "${mid}.k${j + 1}".`);
			if (skillIds.has(id)) p.push(`${id}: this skill id is used more than once.`);
			skillIds.add(id);
			skillById.set(id, s as unknown as Skill);
			if (typeof s.statement !== "string" || !/^can\s+\S/i.test(s.statement.trim())) p.push(`${id}: the statement must start with "can", like "can compute the eigenvalues of a 2x2 matrix".`);
			if (typeof s.plannedMin !== "number" || !(s.plannedMin >= SKILL_MIN && s.plannedMin <= SKILL_MAX)) p.push(`${id}: plannedMin must be ${SKILL_MIN} to ${SKILL_MAX} minutes; split a bigger skill.`);
			if (typeof s.examWeight !== "number" || !(s.examWeight >= 0 && s.examWeight <= 1)) p.push(`${id}: examWeight must be a share between 0 and 1.`);
			if (!DEPTHS.includes(s.depth as string)) p.push(`${id}: depth must be one of ${DEPTHS.join(", ")}.`);
			if (!list(s.concepts) || (s.concepts as unknown[]).length === 0) p.push(`${id}: concepts must name at least one concept.`);
			if (!list(s.requires)) p.push(`${id}: requires must be a list of skill ids.`);
			if (s.map !== undefined && (!list(s.map) || (s.map as unknown[]).some((m) => !text(m)))) p.push(`${id}: map must be a list of skill-map ids.`);
		}
	}
	for (const raw of modules) {
		if (!isObj(raw) || !text(raw.id)) continue;
		const mid = raw.id as string;
		for (const r of (list(raw.requires) ? raw.requires : []) as string[]) if (!moduleIds.has(r)) p.push(`${mid} requires ${r}, which is not a module.`);
		for (const s of (list(raw.skills) ? raw.skills : []) as Skill[]) {
			if (!isObj(s) || !list(s.requires)) continue;
			for (const r of s.requires) if (!skillIds.has(r)) p.push(`${s.id} requires ${r}, which does not exist.`);
		}
		if (list(raw.lessons)) {
			for (const l of raw.lessons as { id?: string; skills?: string[]; plannedMin?: number }[]) {
				if (!l || !text(l.id)) { p.push(`${mid}: a lesson has no id.`); continue; }
				for (const s of l.skills ?? []) if (!skillIds.has(s)) p.push(`${mid}: lesson ${l.id} names ${s}, which is not a skill.`);
				if (typeof l.plannedMin !== "number" || l.plannedMin <= 0) p.push(`${mid}: lesson ${l.id} needs plannedMin.`);
			}
		}
	}
	const skillEdges = new Map([...skillById].map(([id, s]) => [id, list(s.requires) ? s.requires : []]));
	const skillCycle = findCycle(skillEdges);
	if (skillCycle) p.push(`The skill prerequisites form a cycle: ${skillCycle}. Remove one edge.`);
	const moduleEdges = new Map<string, string[]>();
	for (const raw of modules) if (isObj(raw) && text(raw.id)) moduleEdges.set(raw.id as string, list(raw.requires) ? (raw.requires as string[]) : []);
	const moduleCycle = findCycle(moduleEdges);
	if (moduleCycle) p.push(`The module prerequisites form a cycle: ${moduleCycle}. Remove one edge.`);

	for (const e of (list(plan.examSpine) ? plan.examSpine : []) as { afterModule?: string; after?: string; skills?: string[] }[]) {
		// The model named the field `after` on the real Prestanda plan: say the field's name, not only "not a module".
		if (!e?.afterModule || !moduleIds.has(e.afterModule)) p.push(e?.after && !e.afterModule ? `examSpine: name the field \`afterModule\`, not \`after\` ("${e.after}").` : `examSpine: ${e?.afterModule ?? "an entry"} is not a module.`);
		for (const s of list(e?.skills) ? e.skills! : []) if (!skillIds.has(s)) p.push(`examSpine after ${e.afterModule}: ${s} is not a skill.`);
	}
	for (const g of (list(plan.gradeLadder) ? plan.gradeLadder : []) as { grade?: string; skills?: string[] }[]) for (const s of g?.skills ?? []) if (!skillIds.has(s)) p.push(`gradeLadder grade ${g.grade}: ${s} is not a skill.`);
	for (const l of (list(plan.lectures) ? plan.lectures : []) as { unit?: string; skills?: string[] }[]) for (const s of l?.skills ?? []) if (!skillIds.has(s)) p.push(`lecture ${l.unit}: ${s} is not a skill.`);
	return p;
}

/** Hours text ("2", "1.5-2") as minutes: the first number; 60 when there is none. */
function minutesOf(hours: string): number {
	const n = Number(/\d+(?:[.,]\d+)?/.exec(hours)?.[0]?.replace(",", "."));
	return Math.max(1, Math.round((Number.isFinite(n) && n > 0 ? n : 1) * 60));
}

/**
 * A v1 plan as v2: one module per lesson (same id), skills from the concepts column, the lesson's hours as planned
 * minutes. A lesson over 30 minutes per concept gets more skills, so the sizes stay 5-30 and the minutes add up.
 */
export function planFromLessons(args: { slug: string; title: string; goal?: string; examDate?: string; lessons: readonly FolderLesson[]; now?: string }): CoursePlan {
	const ids = new Set(args.lessons.map((l) => l.id));
	const modules: Module[] = args.lessons.map((l) => {
		const total = minutesOf(l.hours);
		const concepts = l.concepts.length ? l.concepts : [l.title.toLowerCase()];
		const count = Math.max(Math.ceil(total / SKILL_MAX), Math.min(concepts.length, Math.max(1, Math.floor(total / SKILL_MIN))));
		const base = Math.floor(total / count);
		const skills: Skill[] = Array.from({ length: count }, (_, i) => {
			const mine = count <= concepts.length ? concepts.filter((_, j) => j % count === i) : [concepts[i % concepts.length]!];
			const part = count > concepts.length ? Math.floor(i / concepts.length) + 1 : 0;
			return {
				id: `${l.id}.k${i + 1}`,
				statement: `can use ${mine.join(" and ")}${part > 1 ? ` (part ${part})` : ""}`,
				concepts: mine,
				requires: [],
				plannedMin: base + (i === 0 ? total - base * count : 0),
				examWeight: 0,
				depth: "working",
			};
		});
		return {
			id: l.id,
			title: l.title,
			why: l.teaches || l.title,
			requires: l.requires.filter((r) => ids.has(r)),
			skills,
			lessons: [{ id: l.id, title: l.title, skills: skills.map((s) => s.id), plannedMin: total }],
			brief: { wayIn: l.experience || l.title, analogies: [], experiences: [], misconceptions: [], tieTogether: l.teaches || l.title, examItems: [] },
			supports: [],
		};
	});
	return {
		version: 2, course: args.slug, kind: "course", title: args.title,
		goal: { statement: args.goal ?? args.title, ...(args.examDate ? { examDate: args.examDate } : {}) },
		modules, examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [],
		revisions: [{ at: args.now ?? new Date().toISOString(), by: "code", reason: "Converted from the v1 text plan.", summary: `${modules.length} modules, one per lesson` }],
	};
}
