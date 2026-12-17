/** U01: one identity for every unit. Plan skills (m4.k3) map to skill-map ids (row-reduction); implicit concept and link units. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-unit-id-"));
process.env.LH_DATA_DIR = DATA;
const { validatePlan } = await import("../src/core/contracts/course-plan.ts");
const { planProblems } = await import("../src/core/plan-rules.ts");
const folders = await import("../src/store/folders.ts");
const learner = await import("../src/store/learner.ts");
type CoursePlan = import("../src/core/contracts/course-plan.ts").CoursePlan;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, concept: string, extra: object = {}) => ({ id, statement: `can use ${concept}`, concepts: [concept], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working", ...extra });
const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
const plan = (title: string, skills: object[], kind = "course"): CoursePlan => ({
	version: 2, course: "x", kind, title, goal: { statement: "pass" },
	modules: [{ id: "m4", title: "Matrices", why: "w", requires: [], skills, brief, supports: [] }],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as unknown as CoursePlan);
const skillsFile = () => JSON.parse(fs.readFileSync(path.join(DATA, "learner", "skills.json"), "utf8")) as Record<string, { p: number; p0: number; evidence: { item: string; at: string }[] }>;
const writeSkills = (rows: object) => { fs.mkdirSync(path.join(DATA, "learner"), { recursive: true }); fs.writeFileSync(path.join(DATA, "learner", "skills.json"), JSON.stringify(rows)); };
const writeAssessment = (folder: string, belief: Record<string, number>) => {
	fs.mkdirSync(path.join(DATA, "learner", "assessments"), { recursive: true });
	fs.writeFileSync(path.join(DATA, "learner", "assessments", `${folder}.json`), JSON.stringify({ folder, at: "2026-11-01T00:00:00Z", belief, asked: [], answers: [], selfReport: {}, calibration: {}, baseline: 0, done: true }));
};

describe("Skill.map", () => {
	it("is validated against the folder's skill map when there is one", () => {
		const p = plan("Map", [skill("m4.k3", "row reduction", { map: ["row-reduction", "no-such-skill"] })]);
		assert.deepEqual(validatePlan(p), []);
		assert.match(planProblems(p, { skillMap: ["row-reduction", "determinant"] }).join("\n"), /m4\.k3.*no-such-skill/);
		assert.deepEqual(planProblems(plan("Map", [skill("m4.k3", "row reduction", { map: ["row-reduction"] })]), { skillMap: ["row-reduction"] }), []);
	});
	it("exam coverage counts mapped ids, and keeps the name match when map is absent", () => {
		const blueprint = { skills: [{ skill: "row-reduction", share: 1 }] };
		const mapped = plan("Cover", [skill("m4.k3", "elimination", { map: ["row-reduction"] })]);
		assert.deepEqual(planProblems(mapped, { blueprint }), []);
		const byName = plan("Cover", [skill("m4.k3", "row reduction")]);
		assert.deepEqual(planProblems(byName, { blueprint }), []);
		const neither = plan("Cover", [skill("m4.k3", "determinant")]);
		assert.match(planProblems(neither, { blueprint }).join("\n"), /covers 0%/);
	});
});

describe('CoursePlan.kind', () => {
	it('"reexam" fails validation', () => {
		assert.match(validatePlan(plan("Re", [skill("m4.k1", "a")], "reexam")).join("\n"), /kind/);
	});
});

describe("probe belief reaches the plan skill", () => {
	it("a belief of 0.8 on row-reduction seeds p0 = 0.8 on the skill that maps it", () => {
		const slug = folders.writeCourseV2({ title: "Prior Course", plan: plan("Prior Course", [skill("m4.k3", "row reduction", { map: ["row-reduction"] }), skill("m4.k4", "other", { requires: ["m4.k3"] })]) });
		writeAssessment(slug, { "row-reduction": 0.8 });
		const r = learner.recordEvidence(slug, "m4.k3", { source: "quiz", item: "q1", correct: true });
		assert.equal(r.p0, 0.8);
		assert.equal(learner.skillRecord(slug, "m4.k4"), undefined);
	});
	it("the mean of several mapped ids", () => {
		const slug = folders.writeCourseV2({ title: "Mean Course", plan: plan("Mean Course", [skill("m4.k3", "a", { map: ["a", "b"] })]) });
		writeAssessment(slug, { a: 0.8, b: 0.4 });
		assert.ok(Math.abs(learner.recordEvidence(slug, "m4.k3", { source: "quiz", item: "q1", correct: true }).p0 - 0.6) < 1e-9);
	});
});

describe("evidence under a skill-map id", () => {
	it("before a plan exists it lands on the map id; unitsFor resolves each case", () => {
		assert.deepEqual(learner.unitsFor("nowhere", "row-reduction"), ["row-reduction"]);
		learner.recordEvidence("nowhere", "row-reduction", { source: "exam", item: "e1", correct: true });
		assert.equal(learner.skillRecord("nowhere", "row-reduction")!.evidence.length, 1);
	});
	it("an exam row tagged row-reduction before the plan reaches m4.k3 when the plan is saved, and a second save copies nothing", () => {
		const slug = folders.writeCourseV2({ title: "Late Plan", plan: plan("Late Plan", [skill("m4.k9", "unrelated")]) });
		learner.recordEvidence(slug, "row-reduction", { source: "exam", item: "e1", correct: false, at: "2026-10-01T10:00:00Z" });
		learner.recordEvidence(slug, "row-reduction", { source: "exam", item: "e2", correct: true, at: "2026-10-02T10:00:00Z" });
		assert.equal(learner.skillRecord(slug, "m4.k3"), undefined);
		const mapped = plan("Late Plan", [skill("m4.k3", "row reduction", { map: ["row-reduction"] })]);
		folders.savePlan(slug, mapped);
		assert.equal(learner.skillRecord(slug, "m4.k3")!.evidence.length, 2);
		folders.savePlan(slug, mapped);
		assert.equal(learner.skillRecord(slug, "m4.k3")!.evidence.length, 2);
		// from now on a new row under the map id goes to the plan skill, once
		assert.deepEqual(learner.unitsFor(slug, "row-reduction"), ["m4.k3"]);
		learner.recordEvidence(slug, "row-reduction", { source: "exam", item: "e3", correct: true });
		assert.equal(learner.skillRecord(slug, "m4.k3")!.evidence.length, 3);
	});
	it("the assessment's belief is not a second copy of the ledger: copied rows count once", () => {
		const slug = folders.writeCourseV2({ title: "Once Course", plan: plan("Once Course", [skill("m4.k9", "unrelated")]) });
		learner.recordEvidence(slug, "row-reduction", { source: "probe", item: "q1", correct: true, at: "2026-10-01T10:00:00Z" });
		const own = learner.skillRecord(slug, "row-reduction")!;
		writeAssessment(slug, { "row-reduction": own.p }); // the posterior, as the probe saves it
		folders.savePlan(slug, plan("Once Course", [skill("m4.k3", "row reduction", { map: ["row-reduction"] })]));
		const copied = learner.skillRecord(slug, "m4.k3")!;
		assert.equal(copied.evidence.length, 1);
		assert.equal(copied.p0, own.p0, "the prior is the id's own, not its posterior");
		assert.ok(Math.abs(copied.p - own.p) < 1e-9, `${copied.p} vs ${own.p}`);
	});
	it("a plan skill id resolves to itself", () => {
		const slug = folders.writeCourseV2({ title: "Self Plan", plan: plan("Self Plan", [skill("m4.k3", "x", { map: ["row-reduction"] })]) });
		assert.deepEqual(learner.unitsFor(slug, "m4.k3"), ["m4.k3"]);
	});
});

describe("implicit concept and link units", () => {
	it("round-trip through the same record and door", () => {
		const c = learner.conceptUnit("Eigenvalues");
		assert.deepEqual(c, { folder: "@concept", skill: "eigenvalues" });
		const l = learner.linkUnit("Stability", "eigenvalue");
		assert.deepEqual(l, { folder: "@link", skill: "eigenvalue|stability" });
		learner.recordEvidence("@concept", "eigenvalue", { source: "teacher", item: "q", correct: true });
		learner.recordEvidence("@link", "eigenvalue|stability", { source: "teacher", item: "q", correct: true });
		assert.equal(learner.skillRecord("@concept", "eigenvalue")!.evidence.length, 1);
		assert.equal(learner.skillRecord("@link", "eigenvalue|stability")!.evidence.length, 1);
		assert.ok(skillsFile()["@concept:eigenvalue"] && skillsFile()["@link:eigenvalue|stability"]);
	});
	it("a new plan skill whose concept unit has Can 0.8 starts at p0 = 0.63, at most 0.75", () => {
		writeSkills({ ...skillsFile(), "@concept:graph theory": { p: 0.8, p0: 0.15, state: "learning", evidence: [], lastAt: "2026-11-01T00:00:00Z" }, "@concept:logic": { p: 1, p0: 0.15, state: "mastered", evidence: [], lastAt: "2026-11-01T00:00:00Z" } });
		const slug = folders.writeCourseV2({ title: "Concept Prior", plan: plan("Concept Prior", [skill("m4.k1", "Graph Theory"), skill("m4.k2", "logic", { requires: ["m4.k1"] }), skill("m4.k5", "unseen idea", { requires: ["m4.k2"] })]) });
		assert.ok(Math.abs(learner.recordEvidence(slug, "m4.k1", { source: "quiz", item: "q", correct: true }).p0 - 0.63) < 1e-9);
		assert.equal(learner.recordEvidence(slug, "m4.k2", { source: "quiz", item: "q", correct: true }).p0, 0.75);
		assert.equal(learner.recordEvidence(slug, "m4.k5", { source: "quiz", item: "q", correct: true }).p0, 0.15);
	});
});
