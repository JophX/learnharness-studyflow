/**
 * Fitting a written course plan to what the course check found, by code and with no model call (user, 12 Nov: the plan is
 * written from the check, and a check that arrives after the plan refits it, keeping its content). Pure.
 *
 * What changes, and nothing else:
 *  - a skill the check showed held (every unit it maps to held) becomes a short check: depth "survey", SKILL_MIN minutes;
 *  - a skill the check found shaky keeps its depth (a survey is raised to "working"), and what the answers missed is added to
 *    its module's misconceptions, marked "From the check:";
 *  - the start point is the first module, in the plan's order, that is not wholly held.
 * The order of the modules stays: their prerequisites, dates and StudyFlow parts pin it, and a held module costs minutes, not a
 * place. Each changed skill's original minutes and depth are kept in `fit.was`, so a later check refits from the writer's plan,
 * never from an earlier refit; refitting with the same check gives the same plan.
 */
import { SKILL_MIN, type CoursePlan, type PlanFit, type Skill } from "./contracts/course-plan.ts";

export interface CheckUnit {
	id: string;
	name: string;
	held: boolean;
	/** Missed in an answer or flagged unsure, and not held. */
	shaky: boolean;
	/** What the answers missed, in a few words each. */
	missed: string[];
}
export interface CheckResult {
	at: string;
	baseline: number;
	units: CheckUnit[];
}

export const FROM_CHECK = "From the check:";

/** The plan as the writer left it: each refit skill back to its own minutes and depth, the check's misconception lines out. */
export function unfit(plan: CoursePlan): CoursePlan {
	const out: CoursePlan = structuredClone(plan);
	const was = out.fit?.was ?? {};
	for (const m of out.modules) {
		m.brief.misconceptions = m.brief.misconceptions.filter((x) => !x.startsWith(FROM_CHECK));
		for (const s of m.skills) if (was[s.id]) Object.assign(s, was[s.id]);
	}
	delete out.fit;
	return out;
}

/** The plan marked as made without a check: lessons fit it as they go. */
export function markUnfitted(plan: CoursePlan, at = new Date().toISOString()): CoursePlan {
	return { ...unfit(plan), fit: { by: "none", at } };
}

/**
 * The plan fitted to the check. `unitsOf` names the check's units a plan skill stands for (its skill-map ids, or its concept
 * names when the check ran over concepts); a skill none of whose units the check knows is left as it is.
 */
export function fitPlan(plan: CoursePlan, check: CheckResult, unitsOf: (s: Skill) => string[], at = new Date().toISOString()): { plan: CoursePlan; summary: string } {
	const out = unfit(plan);
	const byId = new Map(check.units.map((u) => [u.id, u]));
	const was: NonNullable<PlanFit["was"]> = {};
	const held: string[] = [];
	const shaky: string[] = [];
	let start: string | undefined;
	for (const m of out.modules) {
		let allHeld = m.skills.length > 0;
		for (const s of m.skills) {
			const units = [...new Set(unitsOf(s))].map((id) => byId.get(id)).filter((u): u is CheckUnit => Boolean(u));
			if (units.length && units.every((u) => u.held)) {
				held.push(s.id);
				if (s.depth !== "survey" || s.plannedMin > SKILL_MIN) { was[s.id] = { plannedMin: s.plannedMin, depth: s.depth }; s.depth = "survey"; s.plannedMin = Math.min(s.plannedMin, SKILL_MIN); }
				continue;
			}
			allHeld = false;
			const weak = units.filter((u) => u.shaky);
			if (!weak.length) continue;
			shaky.push(s.id);
			if (s.depth === "survey") { was[s.id] = { plannedMin: s.plannedMin, depth: s.depth }; s.depth = "working"; }
			for (const u of weak) {
				const line = `${FROM_CHECK} ${u.name}: ${u.missed.length ? u.missed.join("; ") : "not firm yet"}`;
				if (!m.brief.misconceptions.includes(line)) m.brief.misconceptions.push(line);
			}
		}
		if (!allHeld && !start) start = m.id;
	}
	out.fit = { by: "check", at, baseline: check.baseline, ...(start ? { start } : {}), held, shaky, ...(Object.keys(was).length ? { was } : {}) };
	const startTitle = out.modules.find((m) => m.id === start)?.title;
	const summary = `${held.length} skill${held.length === 1 ? "" : "s"} already held (cut to a short check), ${shaky.length} shaky; ${startTitle ? `teaching starts at ${start} (${startTitle})` : "every module is held"}`;
	out.revisions = [...out.revisions, { at, by: "code", reason: "Fitted to the course check.", summary }];
	return { plan: out, summary };
}
