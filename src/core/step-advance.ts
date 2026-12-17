/**
 * The tree advances by code (11 Nov, the ROS replay: 8 turns, runbook_patch never called, the tree sat on step 1 while step 2's
 * content was covered). Closing a step used to wait for the teacher to call runbook_patch; a model that is busy teaching forgets.
 * After each turn ONE cheap judge reads the open step (its move and GOOD) against what was said since, and answers whether the
 * step is done: their own words produced GOOD, or the tutor taught it and the lesson moved on. Code then closes the step exactly
 * as runbook_patch done does (server/step-advance.ts). Pure part: the prompt and the answer's parsing.
 */
import type { Step } from "./contracts/runbook.ts";
import { renderTranscript, type TurnLine } from "./transcript-text.ts";

export const ADVANCE_SYSTEM = `You judge two things about a tutoring lesson. Answer ONLY with JSON: {"closed": true} or {"closed": false}, plus a "standing" key only when the second applies.
1. Is the open step finished? closed is true when, in the conversation so far, EITHER the learner's own words (an answer, a pick, a guess, a built list) produced in substance what GOOD describes, OR the tutor taught what GOOD describes and the conversation has gone on to material beyond this step (a later idea, a later step). Wording need not match; the substance must be there, partly right is not enough.
closed is false when the learner has not yet answered the step's move, when GOOD's main points have not all come up, or when the tutor is still on this step's material. When no step is open, answer {"closed": false}.
2. Does the learner's LATEST message (that message only) ask for a lasting change in how they are taught? "standing": {"kind": "no_quiz", "words": "<their words>"} when they ask to stop being quizzed or asked check questions; {"kind": "shorter", "words": "<their words>"} when they ask for shorter turns or lessons; {"kind": "lift", "words": "<their words>"} when they take such a request back or ask to be tested again. Leave "standing" out for anything else, including a passing complaint about one answer.`;

export type StandingKind = "no_quiz" | "shorter" | "lift";
export interface StandingAsk { kind: StandingKind; words: string }

/** The standing request the judge reported from the learner's latest message, or undefined. */
export function parseStanding(raw: string): StandingAsk | undefined {
	const i = raw.indexOf("{"), j = raw.lastIndexOf("}");
	if (i < 0 || j < i) return undefined;
	try {
		const st = (JSON.parse(raw.slice(i, j + 1)) as { standing?: { kind?: unknown; words?: unknown } }).standing;
		if (!st || (st.kind !== "no_quiz" && st.kind !== "shorter" && st.kind !== "lift")) return undefined;
		return { kind: st.kind, words: typeof st.words === "string" ? st.words.trim().slice(0, 200) : "" };
	} catch { return undefined; }
}

/** The judge's prompt: the step's move and GOOD, then the end of the conversation. */
export function advancePrompt(step: Pick<Step, "title" | "activity" | "good"> | undefined, lines: readonly TurnLine[]): string {
	const latest = [...lines].reverse().find((l) => l.who === "learner");
	return [
		...(step ? [`OPEN STEP: ${step.title}`, `THEIR MOVE: ${step.activity.instruction}`, `GOOD (what a finished step shows): ${step.good}`] : ["OPEN STEP: none"]),
		"",
		"CONVERSATION (newest last):",
		renderTranscript(lines.slice(-24), 7_000),
		...(latest ? ["", `LEARNER'S LATEST MESSAGE: ${latest.text.slice(0, 600)}`] : []),
	].join(String.fromCharCode(10));
}

/** true / false from the judge's answer; undefined when it is unreadable (then the step stays open). */
export function parseAdvance(raw: string): boolean | undefined {
	const i = raw.indexOf("{"), j = raw.lastIndexOf("}");
	if (i < 0 || j < i) return undefined;
	try {
		const v = (JSON.parse(raw.slice(i, j + 1)) as { closed?: unknown }).closed;
		return typeof v === "boolean" ? v : undefined;
	} catch { return undefined; }
}

/** The step is worth judging only once the learner has said something in the conversation. */
export const hasLearnerWords = (lines: readonly TurnLine[]): boolean => lines.some((l) => l.who === "learner" || l.who === "answer");
