/** First contact (from the user's first lesson; merged 10 Nov). The rules once in shared/21-first-contact.md now live where they
 *  apply: the edge found from everything known, never by a test, in the base (system-prompt.md); the way in (what the thing is
 *  for, the problem, then the parts) in teacher/20-teaching.md; the big picture kept when time is short in purposes/study.md;
 *  their own words on it in shared/00-learner.md. What a first lesson does is judged by the twelve questions
 *  (src/agent/subagents/transcript-judge.ts); these checks guard the structure: no separate fragment, no example the teacher
 *  could copy word for word, no rule against naming where a source is. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { allSegmentPaths, courseProbeDoctrine, listSourceSegments } from "../src/agent/prompt-segments.ts";

const composed = (agent: "teacher" | "prober") => listSourceSegments(agent).map((s) => fs.readFileSync(s.file, "utf8")).join("\n");

describe("first-contact doctrine, merged", () => {
	it("there is no separate first-contact fragment, and no override key for one", () => {
		assert.equal(fs.existsSync("src/agent/prompts/shared/21-first-contact.md"), false);
		assert.ok(!allSegmentPaths().includes("shared/21-first-contact.md"));
	});
	for (const agent of ["teacher", "prober"] as const) {
		it(`the ${agent} prompt has no copyable example opener and no page-number ban`, () => {
			const t = composed(agent);
			assert.doesNotMatch(t, /You have a C\+\+ program with an array of numbers/);
			assert.doesNotMatch(t, /never say "see slide 14"/i);
		});
	}
	it("the course probe still reads across all their folders before its big-picture question", () => {
		assert.match(courseProbeDoctrine({}) ?? "", /across all their folders[\s\S]*big-picture question/);
	});
});
