/**
 * The course page's plan overview, read from what already exists: the plan waiting for the yes (the setup's plan), else the
 * course's saved plan; what the learner holds (the check's held skills and the skills shown since); each lesson's progress.
 * Before any plan, the setup's three steps. Never throws: a course with nothing to show gets an empty overview.
 */
import { planOverview, setupSteps, type CourseOverview } from "../core/course-overview.ts";
import { getFolder, getPlan } from "../store/folders.ts";
import { skillStates } from "../store/learner.ts";
import { viewSetup } from "./course-setup/index.ts";

export function courseOverview(slug: string): CourseOverview {
	try {
		const folder = getFolder(slug);
		if (!folder) return {};
		const setup = viewSetup(slug);
		const waiting = Boolean(setup?.plan && setup.awaiting === "confirm" && !setup.applied);
		const plan = waiting ? setup!.plan! : getPlan(slug);
		if (!plan?.modules.length) return setup ? { steps: setupSteps(setup.stages) } : {};
		const shown = skillStates(slug);
		const known = new Set([...(plan.fit?.held ?? []), ...Object.entries(shown).filter(([, r]) => r.state === "mastered").map(([id]) => id)]);
		const progress = new Map(folder.lessons.map((l) => [l.id, l.status]));
		return {
			plan: planOverview({
				plan, stage: waiting ? "confirm" : "live", known,
				lessonStatus: (id) => progress.get(id),
				...(setup?.stages.plan?.at ?? setup?.startedAt ? { madeAt: setup?.stages.plan?.at ?? setup?.startedAt } : {}),
				...(waiting ? { canKeep: Boolean(setup?.preview?.dryRun.ok) } : {}),
			}),
		};
	} catch (e) {
		console.error(`course overview for ${slug} failed:`, e);
		return {};
	}
}
