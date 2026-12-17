/** A written course plan fitted to the course check by code (core/plan-fit.ts): content kept, no model call. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitPlan, FROM_CHECK, markUnfitted, unfit, type CheckResult } from "../src/core/plan-fit.ts";
import { validatePlan, type CoursePlan, type Skill } from "../src/core/contracts/course-plan.ts";

const skill = (id: string, map: string[], extra: Partial<Skill> = {}): Skill => ({ id, statement: `can do ${id}`, concepts: [id], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working", map, ...extra });
const brief = () => ({ wayIn: "a puzzle", analogies: [], experiences: [], misconceptions: ["an old one"], tieTogether: "tie", examItems: [] });
const plan = (): CoursePlan => ({
	version: 2, course: "cg", kind: "course", title: "CG", goal: { statement: "pass" },
	modules: [
		{ id: "m1", title: "Pipeline", why: "w", requires: [], skills: [skill("m1.k1", ["pipeline"]), skill("m1.k2", ["shaders"], { depth: "survey", plannedMin: 10 })], brief: brief(), supports: [] },
		{ id: "m2", title: "Camera", why: "w", requires: ["m1"], skills: [skill("m2.k1", ["view-matrix"]), skill("m2.k2", ["projection"])], brief: brief(), supports: [] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [],
	revisions: [{ at: "t0", by: "opus", reason: "first", summary: "2" }],
});
const unit = (id: string, held: boolean, missed: string[] = []) => ({ id, name: id, held, shaky: !held && missed.length > 0, missed });
const check = (units: CheckResult["units"]): CheckResult => ({ at: "t1", baseline: 0.4, units });
const byMap = (s: Skill) => s.map ?? [];

describe("fitting a plan to the check", () => {
	it("cuts what they hold to a short check, marks the start at the first gap, adds what the check found missing", () => {
		const { plan: p, summary } = fitPlan(plan(), check([unit("pipeline", true), unit("shaders", true), unit("view-matrix", false, ["mixed up view and model matrix"]), unit("projection", false)]), byMap, "t2");
		assert.deepEqual(validatePlan(p), []);
		const [k1, k2] = p.modules[0]!.skills;
		assert.deepEqual([k1!.depth, k1!.plannedMin, k2!.depth, k2!.plannedMin], ["survey", 5, "survey", 5]);
		assert.equal(p.modules[1]!.skills[0]!.plannedMin, 20, "a gap keeps its minutes");
		assert.equal(p.fit?.by, "check");
		assert.equal(p.fit?.start, "m2");
		assert.deepEqual(p.fit?.held, ["m1.k1", "m1.k2"]);
		assert.deepEqual(p.fit?.shaky, ["m2.k1"]);
		assert.ok(p.modules[1]!.brief.misconceptions.includes(`${FROM_CHECK} view-matrix: mixed up view and model matrix`));
		assert.ok(p.modules[1]!.brief.misconceptions.includes("an old one"), "the writer's content is kept");
		assert.equal(p.modules.map((m) => m.id).join(), "m1,m2", "the order stays");
		assert.equal(p.revisions.at(-1)!.by, "code");
		assert.match(summary, /teaching starts at m2/);
	});
	it("a later check refits from the writer's plan, never from an earlier refit; the same check twice gives the same plan", () => {
		const first = fitPlan(plan(), check([unit("pipeline", true), unit("shaders", true)]), byMap, "t2").plan;
		const again = fitPlan(first, check([unit("pipeline", false, ["no idea of rasterization"]), unit("shaders", true)]), byMap, "t3").plan;
		assert.equal(again.modules[0]!.skills[0]!.plannedMin, 20, "a skill no longer held gets its minutes back");
		assert.equal(again.modules[0]!.skills[0]!.depth, "working");
		assert.equal(again.fit?.start, "m1");
		const twice = fitPlan(again, check([unit("pipeline", false, ["no idea of rasterization"]), unit("shaders", true)]), byMap, "t3").plan;
		assert.deepEqual(twice.modules, again.modules);
		assert.equal(twice.modules[0]!.brief.misconceptions.filter((x) => x.startsWith(FROM_CHECK)).length, 1);
	});
	it("a skill the check knows nothing of is left as written; a plan without the check is marked not fitted", () => {
		const p = fitPlan(plan(), check([]), byMap, "t2").plan;
		assert.deepEqual(unfit(p).modules, plan().modules);
		assert.equal(p.fit?.start, "m1");
		assert.equal(markUnfitted(plan(), "t2").fit?.by, "none");
	});
	it("a shaky skill the writer only surveyed is raised to working", () => {
		const p = fitPlan(plan(), check([unit("shaders", false, ["said they do not know"])]), byMap).plan;
		assert.equal(p.modules[0]!.skills[1]!.depth, "working");
		assert.equal(unfit(p).modules[0]!.skills[1]!.depth, "survey");
	});
});
