/**
 * A course made from a topic is checked as a deep dive (12 Nov core audit, finding 1): kind "deep-dive" (no line about where
 * they stand: opening policy item 4), and modules on real artifacts whose addresses came from the research or their own files.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planProblems } from "../src/core/plan-rules.ts";
import { skeletonProblems, splitPlan } from "../src/core/plan-parts.ts";
import type { CoursePlan } from "../src/core/contracts/course-plan.ts";

const exp = (over: object = {}) => ({ id: "e1", kind: "read", title: "Read section 4", why: "w", timeboxMin: 10, before: "guess", steps: ["read"], deliverable: "d", skills: ["m1.k1"], ...over });
const plan = (over: Partial<CoursePlan> = {}, experiences: object[] = [exp({ url: "https://arxiv.org/abs/1801.01290" })]): CoursePlan => ({
	version: 2, course: "sac", kind: "deep-dive", title: "SAC", goal: { statement: "read the SAC paper and know what it does" },
	modules: [{ id: "m1", title: "The entropy term", why: "w", requires: [], skills: [{ id: "m1.k1", statement: "can read the objective", concepts: ["entropy"], requires: [], plannedMin: 20, examWeight: 0, depth: "deep" }], brief: { wayIn: "why does your bot stop exploring?", analogies: [], experiences: experiences as never, misconceptions: [], tieTogether: "start", examItems: [] }, supports: [] }],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: ["I assumed you know actor-critic from your bot."], risks: [], revisions: [],
	...over,
});
const citable = { urls: ["https://arxiv.org/abs/1801.01290"], paths: ["C:\proj\bot\imitate.py"] };

describe("a deep dive's rules", () => {
	it("a sound deep dive passes", () => {
		assert.deepEqual(planProblems(plan(), { deepDive: true, citable }), []);
	});
	it("it is a deep dive, and no line about where they stand is asked for (a guess about them is not evidence)", () => {
		const p = planProblems(plan({ kind: "course", assumptions: ["made from the topic alone"] }), { deepDive: true, citable });
		assert.ok(p.some((x) => /kind must be "deep-dive"/.test(x)));
		assert.ok(!p.some((x) => /I assumed/.test(x)));
		assert.deepEqual(planProblems(plan({ assumptions: [] }), { deepDive: true, citable }), []);
	});
	it("an address no search returned is sent back; a module with no artifact is sent back once something was found", () => {
		const invented = planProblems(plan({}, [exp({ url: "https://made.up/paper" })]), { deepDive: true, citable });
		assert.ok(invented.some((x) => /^m1: .*made\.up.* no search or read returned/.test(x)));
		const none = planProblems(plan({}, [exp()]), { deepDive: true, citable });
		assert.ok(none.some((x) => /^m1: no experience is on a real artifact/.test(x)));
		assert.ok(planProblems(plan({}, [exp({ path: "C:\proj\bot\imitate.py" })]), { deepDive: true, citable }).length === 0, "their own file counts");
		assert.deepEqual(planProblems(plan({}, [exp()]), { deepDive: true, citable: { urls: [], paths: [] } }), [], "with nothing found, nothing to build on");
	});
	it("the skeleton is not asked for artifacts (they come with the modules)", () => {
		assert.deepEqual(skeletonProblems(splitPlan(plan({}, [exp()])).skeleton, { deepDive: true, citable }), []);
	});
	it("a university course is checked as before", () => {
		assert.deepEqual(planProblems(plan({ kind: "course", assumptions: [] }, [exp()]), {}), []);
	});
});
