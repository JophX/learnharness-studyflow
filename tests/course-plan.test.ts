/** B01: the CoursePlan v2 contract (DESIGN 15.1), its store, and the v1 -> v2 conversion. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plan-"));
process.env.LH_DATA_DIR = DATA;
const { validatePlan, planFromLessons } = await import("../src/core/contracts/course-plan.ts");
type CoursePlan = import("../src/core/contracts/course-plan.ts").CoursePlan;
const folders = await import("../src/store/folders.ts");
const plans = await import("../src/store/plans.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, extra: object = {}) => ({ id, statement: `can do ${id}`, concepts: ["row reduction"], requires: [], plannedMin: 15, examWeight: 0.1, depth: "working", ...extra });
const brief = { wayIn: "a puzzle", analogies: ["a"], experiences: [], misconceptions: [], tieTogether: "ties", examItems: [] };
const good = (): CoursePlan => ({
	version: 2, course: "linear-algebra", kind: "course", title: "Linear Algebra", goal: { statement: "pass with a 5" },
	modules: [
		{ id: "m1", title: "Vectors", why: "start", requires: [], skills: [skill("m1.k1"), skill("m1.k2", { requires: ["m1.k1"] })], brief, supports: [] },
		{ id: "m2", title: "Matrices", why: "next", requires: ["m1"], skills: [skill("m2.k1", { requires: ["m1.k2"] })], brief, supports: [] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [],
	revisions: [{ at: "2026-11-05T10:00:00Z", by: "opus", reason: "first plan", summary: "two modules" }],
} as unknown as CoursePlan);

describe("validatePlan", () => {
	it("accepts a valid plan", () => assert.deepEqual(validatePlan(good()), []));
	it("says in words what is wrong", () => {
		assert.match(validatePlan(null).join(" "), /not a course plan/i);
		const p = good();
		p.modules[0]!.skills[0]!.plannedMin = 90;
		p.modules[0]!.skills[1]!.statement = "row reduction";
		p.modules[1]!.skills[0]!.id = "m1.k1";
		p.modules[1]!.requires = ["m9"];
		const problems = validatePlan(p).join("\n");
		assert.match(problems, /m1\.k1.*5.*30/);
		assert.match(problems, /m1\.k2.*"can/);
		assert.match(problems, /m1\.k1.*(twice|duplicate|more than once)/i);
		assert.match(problems, /m2.*m9/);
	});
	it("finds a prerequisite cycle and a missing prerequisite", () => {
		const p = good();
		p.modules[0]!.skills[0]!.requires = ["m1.k2"];
		assert.match(validatePlan(p).join("\n"), /cycle.*m1\.k1.*m1\.k2|cycle.*m1\.k2.*m1\.k1/i);
		const q = good();
		q.modules[0]!.skills[0]!.requires = ["m7.k1"];
		assert.match(validatePlan(q).join("\n"), /m1\.k1.*m7\.k1.*does not exist/);
	});
	it("wants lessons to name real skills", () => {
		const p = good();
		p.modules[0]!.lessons = [{ id: "m1-a", title: "A", skills: ["m1.k1", "zz"], plannedMin: 30 }];
		assert.match(validatePlan(p).join("\n"), /m1-a.*zz/);
	});
});

describe("v1 -> v2 conversion", () => {
	const v1 = "l1 | Surprise | none | 2 | Surprise, the Loss | -ln p | Run: a script\nl2 | Softmax | l1 | 1.5 | odds | odds | Look: https://example.com/x";
	it("makes one module per lesson, skills from concepts, minutes from hours", () => {
		const plan = planFromLessons({ slug: "losses", title: "Losses", goal: "learn losses", lessons: folders.parseLessons(v1) });
		assert.deepEqual(validatePlan(plan), []);
		assert.deepEqual(plan.modules.map((m) => m.id), ["l1", "l2"]);
		assert.deepEqual(plan.modules[0]!.skills.map((s) => s.concepts), [["surprise"], ["loss"], ["surprise"], ["loss"]]);
		assert.deepEqual(plan.modules[1]!.requires, ["l1"]);
		assert.equal(plan.modules[0]!.skills.reduce((a, s) => a + s.plannedMin, 0), 120);
		assert.equal(plan.modules[1]!.skills[0]!.plannedMin, 30);
		assert.equal(plan.modules[1]!.lessons?.[0]?.plannedMin, 90);
	});
	it("round-trips through the store, and the folder points to it", () => {
		const slug = folders.writeCourse({ title: "Losses", goal: "g", hoursPerDay: 1, why: "w", plan: v1 });
		assert.equal(plans.readPlanFile(slug), null);
		const converted = folders.getPlan(slug)!;
		assert.equal(converted.version, 2);
		folders.savePlan(slug, converted);
		assert.deepEqual(plans.readPlanFile(slug), converted);
		assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, "courses", `${slug}.json`), "utf8")).planVersion, 2);
		assert.deepEqual(folders.getFolder(slug)!.lessons.map((l) => l.id), ["l1", "l2"]);
	});
	it("a v1 course keeps reading as before", () => {
		const slug = folders.writeCourse({ title: "Old Course", goal: "g", hoursPerDay: 1, why: "w", plan: v1 });
		folders.markLesson(slug, "l1", "done");
		const f = folders.getFolder(slug)!;
		assert.equal(f.done, 1);
		assert.equal(f.next, "l2");
		assert.equal(plans.readPlanFile(slug), null);
	});
	it("refuses to save an invalid plan", () => {
		const slug = folders.ensureFolder("Bad");
		const p = good();
		p.modules = [];
		assert.throws(() => folders.savePlan(slug, p), /module/i);
	});
});
