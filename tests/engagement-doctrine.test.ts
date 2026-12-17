/**
 * The teaching doctrine's structure (10 Nov 2026 restructure; review appendix D). After a Computer Graphics lesson the user
 * said: "I want to be engaged first before you dump a question in front of my face", and asked for a restructure,
 * "not just adding on something to adding on something". What a session does for the learner is judged by the twelve
 * questions (src/agent/subagents/transcript-judge.ts), not by tests that a prompt sentence exists, so these tests guard
 * structure instead: the learner's own words lead every teaching prompt and the planner; lesson-only doctrine stays out of the
 * agents that do not teach lessons; a segment the prompt would tell the model to skip is not composed; the prompts stay inside
 * their budget.
 * Tests that only checked a prompt sentence exists (or does not) are gone: the judge's twelve questions decide that.
 * The start-text checks at the end are behaviour of code.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { catchUpStartText } from "../src/core/catch-up.ts";
import { LEARNER_PAGE, effectivePromptSegments, learnerPage, planningDoctrine, purposeDoctrine, runbookDoctrine } from "../src/agent/prompt-segments.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { lessonPlanPrompt } from "../src/server/lesson-plan/index.ts";

const composed = (agent: "teacher" | "prober" | "practice" | "companion") => effectivePromptSegments(agent, {}).map((s) => s.sourceText).join("\n");
const planner = () => lessonPlanPrompt();
/** Everything a teaching model or the planner can read: the composed prompts, every conditional doctrine, the planner prompt. */
const everything = () => [composed("teacher"), composed("prober"), composed("practice"), purposeDoctrine("study", {}) ?? "", purposeDoctrine("opening", {}) ?? "", runbookDoctrine({}) ?? "", planningDoctrine({}) ?? "", planner()];
const LECTURE = { id: "L1", kind: "lecture" as const, title: "Lecture 1: Intro to OpenGL", date: "2026-11-03" };

describe("the learner's own words lead", () => {
	it("the learner page is the first segment of the teacher and the prober, and the top of the planner's prompt", () => {
		for (const agent of ["teacher", "prober"] as const) assert.equal(effectivePromptSegments(agent, {})[0]!.path, LEARNER_PAGE, agent);
		const page = learnerPage()!;
		assert.ok(page.length > 1000, "the page holds their words");
		assert.ok(planner().startsWith(page), "the planner reads it before its rules");
		assert.ok(composeInstructions("teacher").startsWith(page));
	});
	it("their words are quoted, not paraphrased into rules: the page is mostly quotation", () => {
		const page = learnerPage()!;
		const quoted = (page.match(/"[^"]+"/g) ?? []).join("").length;
		assert.ok(quoted / page.length > 0.6, `${Math.round((100 * quoted) / page.length)}% quoted`);
	});
});

describe("each rule lives where it applies, and a segment the prompt would skip is not composed", () => {
	it("the turn-by-turn moves and the State block are the teacher's: practice and the prober do not carry them", () => {
		assert.match(composed("teacher"), /^State:\n- Step: /m);
		for (const agent of ["prober", "practice", "companion"] as const) assert.doesNotMatch(composed(agent), /Room to explore/, agent);
	});
	it("the planning doctrine and the plan card's doctrine are conditional, never in the static prompt", () => {
		const t = composeInstructions("teacher");
		for (const doctrine of [planningDoctrine({}), runbookDoctrine({})]) {
			assert.ok(doctrine && doctrine.length > 200);
			assert.ok(!t.includes(doctrine.slice(0, 120)), doctrine.slice(0, 40));
		}
		assert.doesNotMatch(planningDoctrine({})!, /skip this part/, "no instruction to skip itself: it is simply not composed in a planned lesson");
	});
});

describe("the budget", () => {
	// 10 Nov 2026 restructure: the static teacher prompt went from 61.4k to 52.4k characters, the planner's rules from 18
	// numbered rules to 9. A new rule merges or replaces the one it overlaps (review D); raise these only with a reason.
	it("the composed prompts stay inside their budget", () => {
		const t = composeInstructions("teacher");
		assert.ok(t.length <= 54_000, `teacher ${t.length}`);
		assert.ok(t.length + planningDoctrine({})!.length <= 61_000, "a teacher with no plan");
		assert.ok(t.length + runbookDoctrine({})!.length + (purposeDoctrine("study", {}) ?? "").length <= 61_000, "a planned study lesson");
		assert.ok(planner().length <= 24_500, `planner ${planner().length}`);
	});
	it("the planner states at most a dozen numbered rules", () => {
		const rules = fs.readFileSync("src/agent/prompts/setup/lesson-plan.md", "utf8").match(/^\d+\. \*\*/gm) ?? [];
		assert.ok(rules.length <= 12, `${rules.length} numbered rules`);
	});
});

describe("the start texts frame a missed item as what the time is for", () => {
	it("with material: no level question, no 'take me through', the material's order is not the lesson's, no quiz first", () => {
		const t = catchUpStartText({ item: LECTURE, minutes: 110 }, true);
		assert.doesNotMatch(t, /one open question|What do you already know|Teach no part before|take me through|what fits and what goes/i);
		assert.match(t, /the material's order is not the lesson's/);
		assert.match(t, /no graded question yet/);
	});
	it("the learner's last words ride into the start, to be read in context", () => {
		const t = catchUpStartText({ item: LECTURE, minutes: 110 }, true, undefined, "lets start   a session right now");
		assert.match(t, /My last words: «lets start a session right now»\. Read them against what came before them\./);
		assert.doesNotMatch(catchUpStartText({ item: LECTURE, minutes: 110 }, true), /My last words/);
	});
});
