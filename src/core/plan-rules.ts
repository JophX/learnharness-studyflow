/**
 * C09: the rules a course plan must pass before it is shown (DESIGN 6), on top of the contract's own structure checks
 * (core/contracts/course-plan.ts validatePlan). Each problem is a sentence the planner can act on. Pure.
 *
 * - exam coverage: the plan teaches at least 90% of the blueprint's exam points
 * - hours: the planned minutes fit the capacity, or the plan says what it cuts ("Cuts: ..." in risks)
 * - assignments: every assignment has a module, and its skills are scheduled before it starts
 * - storyboard (user rule 22): each module is tied to an earlier one, each skill to the one before it, lectures to skills
 * - the grade ladder has every grade the blueprint has
 * - no modes (user rule 30): no module is a method ("flashcards", "review week", "re-exam"), and a re-exam is not a plan kind;
 *   flashcards, bringing topics back, exam practice and misconception checks are tools inside the story's modules
 * - a course tried before starts from where understanding broke: every module names the misconceptions to look for
 * - variety: from five experiences up, at least three kinds, never four of one kind in a row
 * - a course made from a topic (deep dive, 12 Nov core audit finding 1): kind "deep-dive", and every module built on a real
 *   artifact whose address came from the research or the evidence. No line about where they stand: a guess about them is a
 *   claim, not evidence (docs/design/opening-policy.md, item 4)
 */
import { allSkills, validatePlan, type CoursePlan } from "./contracts/course-plan.ts";

export interface PlanContext {
	/** The exam blueprint: each skill's share of the exam points (names as in the skill map) and the grades it has. `id` is the
	 *  skill-map id of that name: a plan skill's `map` names ids (U01), the blueprint names names (13 Nov: a Mobile Robotics plan
	 *  mapped every exam skill by id and was still told 71% was covered, three rounds running). */
	blueprint?: { skills: { skill: string; share: number; id?: string }[]; grades?: string[] };
	/** Minutes the learner can study before the exam. */
	capacityMin?: number;
	/** `start` is when the assignment opens, or its deadline when only that is known. YYYY-MM-DD. */
	assignments?: { name: string; start?: string }[];
	/** The learner has taken or failed this course before (or is partway through it). */
	priorAttempt?: boolean;
	/** U01: the ids of the folder's skill map, when it has one. A plan skill's `map` may only name these. */
	skillMap?: string[];
	/** The study parts StudyFlow holds for the course (ids). Absent: StudyFlow was not read, so no module may name a part. */
	studyflowParts?: string[];
	/** The ids of the exam bank's items. A module's examItems and the exam spine may only name these. */
	bankItems?: string[];
	/** A course made from a topic of their own: no exam, kind "deep-dive". */
	deepDive?: boolean;
	/** What a deep dive's experiences may point at: the addresses the research returned and the paths of the evidence (read live:
	 *  the research adds to them while the plan is written). With it, every module needs an experience on one of them (once
	 *  anything was found), and no experience points anywhere else. */
	citable?: { urls: readonly string[]; paths: readonly string[] };
}

const cites = (list: readonly string[], value: string) => list.some((e) => e === value || value.includes(e) || e.includes(value));

export const COVERAGE_MIN = 0.9;
/** A module titled for a way of studying rather than for what it teaches. */
const METHOD_TITLE = /\b(flash\s?cards?|re-?exam|re-?sit|revision|review (week|phase|session)s?|repetition|spaced|cram|exam (prep|practice|preparation)|practice exams?|mock exams?)\b/i;

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const day = (s: string | undefined) => (s ?? "").slice(0, 10);

/** The blueprint skills the plan's skills cover: a skill's `map` names it, by its skill-map id or its name (U01), else (no map) a concept or the statement names it. */
function covered(plan: CoursePlan, name: string, id?: string): boolean {
	const n = norm(name);
	if (!n) return false;
	const k = id ? norm(id) : "";
	return allSkills(plan).some((s) => s.map?.length
		? s.map.some((m) => norm(m) === n || (k !== "" && norm(m) === k))
		: norm(s.statement).includes(n) || s.concepts.some((c) => { const k = norm(c); return k === n || (k.length > 3 && (k.includes(n) || n.includes(k))); }));
}

export function planProblems(plan: unknown, ctx: PlanContext = {}): string[] {
	const structural = validatePlan(plan);
	if (structural.length) return structural;
	const p = plan as CoursePlan;
	const out: string[] = [];
	const skills = allSkills(p);
	const skillIds = new Set(skills.map((s) => s.id));

	// Skill map ids (U01)
	if (ctx.skillMap?.length) {
		const known = new Set(ctx.skillMap.map(norm));
		for (const s of skills) {
			const unknown = (s.map ?? []).filter((m) => !known.has(norm(m)));
			if (unknown.length) out.push(`${s.id}: map names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} not in the skill map. Use ids from the skill map (${ctx.skillMap.slice(0, 12).join(", ")}${ctx.skillMap.length > 12 ? ", ..." : ""}).`);
		}
	}

	// Exam items a module or checkpoint cites must exist in the bank (a claim about the material, checked against it)
	if (ctx.bankItems) {
		const bank = new Set(ctx.bankItems);
		const missing = (ids: readonly string[]) => ids.filter((i) => !bank.has(i));
		for (const m of p.modules) { const bad = missing(m.brief.examItems); if (bad.length) out.push(`${m.id}: examItems names ${bad.slice(0, 4).join(", ")}, which ${bad.length === 1 ? "is" : "are"} not in the exam bank. Use item ids from bank.json, or leave examItems shorter.`); }
		for (const e of p.examSpine) { const bad = missing(e.items); if (bad.length) out.push(`examSpine after ${e.afterModule}: ${bad.slice(0, 4).join(", ")} ${bad.length === 1 ? "is" : "are"} not in the exam bank. Use item ids from bank.json.`); }
	}

	// Exam coverage
	const bp = ctx.blueprint;
	if (bp?.skills.length) {
		const total = bp.skills.reduce((a, s) => a + s.share, 0);
		const missing = bp.skills.filter((s) => !covered(p, s.skill, s.id));
		const share = total > 0 ? 1 - missing.reduce((a, s) => a + s.share, 0) / total : 1;
		if (share < COVERAGE_MIN - 1e-9) {
			const worst = [...missing].sort((a, b) => b.share - a.share).slice(0, 8).map((s) => `${s.skill} (${Math.round((s.share / total) * 100)}%)`);
			out.push(`The plan covers ${Math.round(share * 100)}% of the exam points; at least ${Math.round(COVERAGE_MIN * 100)}% is needed. No skill covers: ${worst.join(", ")}. Add skills whose concepts name these.`);
		}
	}

	// Hours
	if (ctx.capacityMin !== undefined) {
		const planned = skills.reduce((a, s) => a + s.plannedMin, 0);
		if (planned > ctx.capacityMin && !p.risks.some((r) => /^\s*cuts?\b/i.test(r))) {
			out.push(`The skills add up to ${planned} min but only ${ctx.capacityMin} min fit before the exam. Cut the skills with the least exam weight, or mark them depth survey, and add a risks line starting "Cuts:" that says what is cut and why.`);
		}
	}

	// StudyFlow parts a module is linked to
	const taken = new Map<string, string>();
	for (const m of p.modules) {
		if (m.studyflowPart === undefined) continue;
		if (typeof m.studyflowPart !== "string" || !m.studyflowPart) { out.push(`${m.id}: studyflowPart must be the id of a StudyFlow part, or left out.`); continue; }
		if (!ctx.studyflowParts) out.push(`${m.id}: studyflowPart ${m.studyflowPart} cannot be checked: StudyFlow's parts were not given. Leave studyflowPart out.`);
		else if (!ctx.studyflowParts.includes(m.studyflowPart)) out.push(`${m.id}: studyflowPart ${m.studyflowPart} is not one of the StudyFlow parts listed in the evidence. Use an id from that list, or leave studyflowPart out.`);
		const first = taken.get(m.studyflowPart);
		if (first) out.push(`${m.id}: studyflowPart ${m.studyflowPart} is already the part of ${first}. One StudyFlow part belongs to one module: leave studyflowPart out of ${m.id} or name another part.`);
		else taken.set(m.studyflowPart, m.id);
	}

	// Assignments
	for (const m of p.modules) for (const sup of m.supports) {
		for (const s of sup.skills) if (!skillIds.has(s)) out.push(`${m.id}: the support for ${sup.assignment} names ${s}, which is not a skill.`);
	}
	for (const a of ctx.assignments ?? []) {
		const mine = p.modules.filter((m) => m.supports.some((s) => norm(s.assignment) === norm(a.name)));
		if (!mine.length) { out.push(`${a.name}: no module prepares for it. Add it to the supports of the module whose skills it needs.`); continue; }
		if (!a.start) continue;
		for (const m of mine) {
			const when = day(m.targetDate ?? m.needBy);
			if (when && when > day(a.start)) out.push(`${a.name} starts ${day(a.start)} but ${m.id} (${m.title}), which prepares for it, is planned for ${when}. Move ${m.id} earlier, or split the skills it needs into an earlier module.`);
		}
	}

	// Storyboard (rule 22)
	for (const [i, m] of p.modules.entries()) {
		if (i > 0) {
			const names = p.modules.slice(0, i).map((e) => e.title);
			const tied = m.requires.length > 0 || names.some((t) => norm(m.brief.tieTogether).includes(norm(t)));
			if (!tied) out.push(`${m.id} (${m.title}) is not tied to what came before: it requires no module and its tieTogether names none of ${names.join(", ")}. Say how it grows from the earlier module, or require it.`);
		}
		for (const [j, s] of m.skills.entries()) if (j > 0 && s.requires.length === 0) out.push(`${s.id} is not tied to the previous skill: give it requires (at least ${m.skills[j - 1]!.id}), so each concept builds on the one before.`);
	}
	for (const l of p.lectures) if (l.skills.length === 0) out.push(`Lecture ${l.unit} (${l.title}) teaches no skill: link it to the skills it builds, or drop it.`);

	// No modes (rule 30)
	for (const m of p.modules) if (METHOD_TITLE.test(m.title)) out.push(`${m.id} (${m.title}) is a method, not a part of the story. Flashcards, review, revision and exam practice are tools inside the modules that teach the ideas: put them in the brief (examItems, experiences) of those modules and give this module a topic.`);
	if (ctx.priorAttempt) for (const m of p.modules) if (m.brief.misconceptions.length === 0) out.push(`${m.id}: brief.misconceptions is empty. The learner has tried this course before, so name where their understanding of ${m.title} is likely to have broken.`);

	// A deep dive: a course of their own, on real artifacts
	if (ctx.deepDive) {
		if (p.kind !== "deep-dive") out.push('kind must be "deep-dive": this course is made from a topic of their own, and has no exam.');
	}
	if (ctx.citable) {
		const c = ctx.citable;
		for (const m of p.modules) {
			const on = m.brief.experiences.filter((e) => e.url || e.path);
			// With nothing found (no search, nothing read, no project) there is nothing to build on; an address is still never invented.
			if (!on.length && (c.urls.length || c.paths.length)) out.push(`${m.id}: no experience is on a real artifact. Give one an exact \`url\` (from the research) or \`path\` (from their project files) of the paper, page or file the module is built on.`);
			for (const e of on) {
				if (e.url && !cites(c.urls, e.url)) out.push(`${m.id}: the experience "${e.title}" points at ${e.url}, which no search or read returned. Use an address from the research notes, or search and read it first.`);
				if (e.path && !cites(c.paths, e.path)) out.push(`${m.id}: the experience "${e.title}" points at ${e.path}, which is not in the evidence. Use a path from their project files as listed.`);
			}
		}
	}

	// Grade ladder
	for (const g of bp?.grades ?? []) if (!p.gradeLadder.some((e) => norm(e.grade) === norm(g))) out.push(`The grade ladder has no grade ${g}. Give every grade the exam has the skills that earn it.`);

	// Variety of experiences
	const kinds = p.modules.flatMap((m) => m.brief.experiences.map((e) => e.kind));
	if (kinds.length >= 5) {
		const distinct = new Set(kinds).size;
		if (distinct < 3) out.push(`The plan has ${kinds.length} experiences of only ${distinct} kind${distinct === 1 ? "" : "s"}; it needs at least 3 kinds (run, look, observe, by-hand, build, ...).`);
		let run = 1;
		for (let i = 1; i < kinds.length; i++) {
			run = kinds[i] === kinds[i - 1] ? run + 1 : 1;
			if (run === 4) out.push(`4 or more "${kinds[i]}" experiences in a row: change the kind of one of them.`);
		}
	}
	return out;
}
