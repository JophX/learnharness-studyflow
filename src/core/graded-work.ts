/**
 * D04: graded work, tutoring as an integrity rule (DESIGN 5.7). When an anchor is graded the tutor teaches around the
 * work and never produces it: no code written for the task (`lab_write` is taken away in agent/tools.ts), feedback
 * against the rubric and not a rewrite, hints by a ladder of five rungs. The ladder is evidence: a step solved after
 * rung k is a hinted row on its unit, and a deep rung records a gap. The proposed steps are sent as passport parts.
 * Pure, except `recordStep`, which goes through `observe`.
 */
import type { CatchUpKind } from "./catch-up.ts";
import { REF_MAX } from "./contracts/studyflow-sync.ts";
import type { PassportItem, PassportPatch } from "./passport-patch.ts";
import type { Observation } from "../store/observe.ts";

/** The work paragraph for study.md (U06 owns that file). Draft: Opus reviews it. */
export const GRADED_DOCTRINE =
	"This work is graded. Teach the skills it needs and help the learner plan its steps, but never write the answer, the code or the text that is handed in. Give feedback on a draft against the rubric: what meets it, what does not, and why. Never rewrite it. When the learner is stuck, climb the ladder one rung at a time: the skill and lesson, a guiding question, the approach, what is wrong in their step, and only then a worked example of a different case. Practice problems and old exams are not graded work: after an attempt, show the full solution.";

export const HINT_RUNGS = ["skill and lesson", "guiding question", "approach", "what is wrong in your step", "worked example"] as const;
/** The first rung that records a gap: the learner needed the approach itself, not just a nudge. A constant to tune from data. */
export const GAP_FROM_RUNG = 3;
const GAP_NEED = ["the approach", "a pointer to what was wrong", "a worked example"];

/** Graded when the anchor says so; else a piece of work is graded (the safe default); the rest is not. */
export function isGraded(a: { kind?: CatchUpKind; graded?: boolean }): boolean {
	return a.graded ?? a.kind === "work";
}

export interface StepAnswer { folder: string; unit: string; step: string; rung: number; work: string; at?: string }

/** A step solved by the learner after hint rung `rung` (0: no help). Rung 1+ is a hinted row; rung 3+ also a gap. */
export function stepObservation(s: StepAnswer): Observation {
	const rung = Math.max(0, Math.min(HINT_RUNGS.length, Math.floor(s.rung)));
	return {
		...(s.at ? { at: s.at } : {}),
		item: `${s.work}:${s.step}`,
		source: "teacher",
		kind: "free",
		correct: true,
		...(rung >= 1 ? { hinted: true as const, ref: `hint-rung:${rung}` } : {}),
		...(rung >= GAP_FROM_RUNG ? { issue: { kind: "gap" as const, text: `needed ${GAP_NEED[rung - GAP_FROM_RUNG]} (rung ${rung}) on step ${s.step} of ${s.work}` } } : {}),
		targets: [{ folder: s.folder, unit: s.unit, role: "primary", weight: 1 }],
	};
}

/** Writes the step's evidence to the learner ledger. */
export async function recordStep(s: StepAnswer): Promise<void> {
	const { observe } = await import("../store/observe.ts");
	observe(stepObservation(s));
}

export interface WorkStep { id: string; title: string; minutes: number; after?: string }
const hoursOf = (min: number) => Math.max(0.25, Math.round((min / 60) * 4) / 4);
const stepRef = (folder: string, work: string, step: string) => `hx:${folder}:step:${work}:${step}`.slice(0, REF_MAX);

/** The proposed steps as passport parts: one per step, tied to the work, each after the step it follows. */
export function stepsToParts(folder: string, work: { unit: string; title: string; date?: string }, steps: readonly WorkStep[]): PassportItem[] {
	return steps.map((s) => ({
		ref: stepRef(folder, work.unit, s.id),
		name: `${work.title}: ${s.title}`,
		kind: "step" as const,
		hours: hoursOf(s.minutes),
		...(work.date ? { due: work.date.slice(0, 10) } : {}),
		...(s.after ? { after: [stepRef(folder, work.unit, s.after)] } : {}),
	}));
}

export function stepsPatch(folder: string, title: string, work: { unit: string; title: string; date?: string }, steps: readonly WorkStep[]): PassportPatch {
	return { course: folder, title, items: stepsToParts(folder, work, steps) };
}

/** "Structure only" (work they do alone): the steps as an agenda, with no teaching moves. */
export function structureAgenda(steps: readonly WorkStep[]): { kind: "step"; id: string; title: string; minutes: number }[] {
	return steps.map((s) => ({ kind: "step" as const, id: s.id, title: s.title, minutes: s.minutes }));
}

/** Full solutions show after an attempt on practice problems and old exams, never on graded work. */
export function showsSolution(a: { kind?: CatchUpKind; graded?: boolean }, attempted: boolean): boolean {
	return attempted && !isGraded(a);
}
