/** C09: the course-plan rules of DESIGN 6 (coverage, hours, assignments, storyboard, variety), plan evidence and the planner turn. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { PiEngine } from "../src/agent/models.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-planrules-"));
process.env.LH_DATA_DIR = DATA;
const { planProblems } = await import("../src/core/plan-rules.ts");
const { splitPlan } = await import("../src/core/plan-parts.ts");
type CoursePlan = import("../src/core/contracts/course-plan.ts").CoursePlan;
type PlanContext = import("../src/core/plan-rules.ts").PlanContext;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, concept: string, extra: object = {}) => ({ id, statement: `can use ${concept}`, concepts: [concept], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working", ...extra });
const exp = (id: string, kind: string) => ({ id, kind, title: id, why: "w", timeboxMin: 10, before: "b", steps: ["s"], deliverable: "d", skills: [] });
const brief = (tie: string, experiences: object[] = []) => ({ wayIn: "a puzzle", analogies: ["a"], experiences, misconceptions: [], tieTogether: tie, examItems: [] });
const good = (): CoursePlan => ({
	version: 2, course: "linear-algebra", kind: "course", title: "Linear Algebra", goal: { statement: "pass with a 5", examDate: "2027-01-10" },
	modules: [
		{ id: "m1", title: "Vectors", why: "start", requires: [], skills: [skill("m1.k1", "dot product"), skill("m1.k2", "projection", { requires: ["m1.k1"] })], brief: brief("Vectors are where the course starts."), supports: [], targetDate: "2026-11-20" },
		{ id: "m2", title: "Matrices", why: "next", requires: ["m1"], skills: [skill("m2.k1", "row reduction", { requires: ["m1.k2"] }), skill("m2.k2", "determinant", { requires: ["m2.k1"] })], brief: brief("A matrix acts on the vectors of Vectors; row reduction reuses projection."), supports: [{ assignment: "Assignment 1", skills: ["m2.k1"] }], targetDate: "2026-12-01" },
	],
	examSpine: [{ afterModule: "m2", items: ["Problem 1"] }], mocks: [{ targetDate: "2027-01-02" }],
	gradeLadder: [{ grade: "3", skills: ["m1.k1", "m2.k1"] }, { grade: "5", skills: ["m1.k2", "m2.k2"] }],
	depthBranches: [], lectures: [{ unit: "L1", title: "Vectors", docs: ["d1"], skills: ["m1.k1"] }], assumptions: [], risks: [],
	revisions: [{ at: "2026-11-05T10:00:00Z", by: "opus", reason: "first plan", summary: "two modules" }],
} as unknown as CoursePlan);
const ctx = (): PlanContext => ({
	blueprint: { skills: [{ skill: "dot product", share: 0.3 }, { skill: "projection", share: 0.2 }, { skill: "row reduction", share: 0.3 }, { skill: "determinant", share: 0.2 }], grades: ["3", "5"] },
	capacityMin: 400,
	assignments: [{ name: "Assignment 1", start: "2026-12-05" }],
});
const run = (p: CoursePlan, c: PlanContext = ctx()) => planProblems(p, c).join("\n");

describe("planProblems", () => {
	it("accepts a sound plan, with and without evidence", () => {
		assert.deepEqual(planProblems(good(), ctx()), []);
		assert.deepEqual(planProblems(good(), {}), []);
	});
	it("starts with the structure checks of the contract", () => {
		const p = good();
		p.modules[0]!.skills[0]!.plannedMin = 90;
		assert.match(run(p), /m1\.k1.*5.*30/);
	});
	it("exam items a module or checkpoint cites must be in the bank", () => {
		const c = ctx();
		c.bankItems = ["2024-01:1", "2024-01:2"];
		const p = good();
		p.modules[0]!.brief.examItems = ["2024-01:1", "2025-03:9"];
		p.examSpine = [{ afterModule: "m2", items: ["2024-01:2", "made-up"] }];
		const out = run(p, c);
		assert.match(out, /m1: examItems names 2025-03:9/);
		assert.match(out, /examSpine after m2: made-up/);
		p.modules[0]!.brief.examItems = ["2024-01:1"];
		p.examSpine = [{ afterModule: "m2", items: ["2024-01:2"] }];
		assert.deepEqual(planProblems(p, c), []);
	});
	it("exam coverage: at least 90% of the exam points, naming what is missing", () => {
		const p = good();
		p.modules[1]!.skills = p.modules[1]!.skills.filter((s) => s.id !== "m2.k2");
		p.gradeLadder = [{ grade: "3", skills: ["m1.k1"] }, { grade: "5", skills: ["m1.k2"] }];
		const out = run(p);
		assert.match(out, /80%/);
		assert.match(out, /determinant/);
		const q = good();
		const c = ctx();
		c.blueprint!.skills = [{ skill: "dot product", share: 0.55 }, { skill: "projection", share: 0.2 }, { skill: "row reduction", share: 0.2 }, { skill: "determinant", share: 0.05 }];
		q.modules[1]!.skills = q.modules[1]!.skills.filter((s) => s.id !== "m2.k2");
		q.gradeLadder = [{ grade: "3", skills: ["m1.k1"] }, { grade: "5", skills: ["m1.k2"] }];
		assert.deepEqual(planProblems(q, c), [], "95% is enough");
	});
	it("exam coverage counts a skill mapped by its skill-map id, not only by its name (13 Nov: Mobile Robotics, 71% told three times)", () => {
		const p = good();
		p.modules[1]!.skills[1] = { ...p.modules[1]!.skills[1]!, concepts: ["something else"], statement: "can do it", map: ["det"] } as never;
		const c = ctx();
		c.skillMap = ["det"];
		assert.match(run(p, c), /determinant/, "without the id the name alone does not match");
		c.blueprint!.skills[3] = { skill: "determinant", share: 0.2, id: "det" };
		assert.deepEqual(planProblems(p, c), []);
	});
	it("hours: over capacity fails unless the plan says what it cuts", () => {
		const c = ctx();
		c.capacityMin = 60;
		assert.match(run(good(), c), /80 min.*60|60.*80/);
		const p = good();
		p.risks = ["Cuts: determinant is surveyed only, the exam has one such question in five."];
		assert.deepEqual(planProblems(p, c), []);
	});
	it("assignment skills are scheduled before the assignment starts", () => {
		const p = good();
		p.modules[1]!.targetDate = "2026-12-20";
		assert.match(run(p), /Assignment 1.*2026-12-05.*m2/);
		const q = good();
		q.modules[1]!.supports = [];
		assert.match(run(q), /Assignment 1.*no module/i);
		const r = good();
		r.modules[1]!.supports = [{ assignment: "Assignment 1", skills: ["m9.k1"] }];
		assert.match(run(r), /m9\.k1/);
	});
	it("storyboard (rule 22): modules are tied to the one before, skills to the previous skill, lectures to skills", () => {
		const p = good();
		p.modules[1]!.requires = [];
		p.modules[1]!.brief.tieTogether = "Matrices are important.";
		assert.match(run(p), /m2.*(tie|tied|connect).*Vectors/i);
		const q = good();
		q.modules[1]!.skills[1]!.requires = [];
		assert.match(run(q), /m2\.k2.*previous/i);
		const r = good();
		r.lectures = [{ unit: "L2", title: "Orphan", docs: [], skills: [] }] as never;
		assert.match(run(r), /L2.*no skill/i);
		const s = good();
		s.modules[0]!.brief.tieTogether = "  ";
		assert.match(run(s), /m1.*tieTogether/);
	});
	it("a module that opens a story may start from nothing, and one that requires an earlier module needs no naming", () => {
		const p = good();
		p.modules[1]!.brief.tieTogether = "Everything so far is a list of numbers; here the list acts.";
		assert.deepEqual(planProblems(p, ctx()), []);
	});
	it("no modes (rule 30): a track named for a method is refused, and so is a separate re-exam plan", () => {
		const p = good();
		p.modules.push({ ...p.modules[1]!, id: "m3", title: "Flashcard week", requires: ["m2"], skills: [skill("m3.k1", "recall", { requires: ["m2.k2"] })], supports: [] } as never);
		assert.match(run(p), /m3.*Flashcard week.*(method|track|mode)/i);
		const q = good();
		q.modules[1]!.title = "Re-exam preparation";
		assert.match(run(q), /m2.*(method|track|mode)/i);
		const r = good();
		(r as { kind: string }).kind = "reexam";
		assert.match(run(r), /reexam.*(mode|course)/i);
	});
	it("a course tried before starts from where understanding broke: every module names its misconceptions", () => {
		const c = ctx();
		c.priorAttempt = true;
		assert.match(run(good(), c), /m1.*misconceptions/);
		const p = good();
		for (const m of p.modules) m.brief.misconceptions = ["Thinks the dot product is a vector."];
		assert.deepEqual(planProblems(p, c), []);
	});
	it("the grade ladder has every grade of the blueprint", () => {
		const p = good();
		p.gradeLadder = [{ grade: "3", skills: ["m1.k1"] }];
		assert.match(run(p), /grade 5/);
	});
	it("variety of experiences: three kinds from five up, never four of one kind in a row", () => {
		const p = good();
		const kinds = ["run", "run", "run", "run", "run"];
		p.modules[0]!.brief.experiences = kinds.map((k, i) => exp(`e${i}`, k)) as never;
		const out = run(p);
		assert.match(out, /3 kinds|three kinds/i);
		assert.match(out, /4.*run.*row|row.*4.*run/i);
		const q = good();
		q.modules[0]!.brief.experiences = ["run", "look", "run", "by-hand", "run"].map((k, i) => exp(`e${i}`, k)) as never;
		assert.deepEqual(planProblems(q, ctx()), []);
	});
});

// ─── The evidence and the planner turn ────────────────────────────────────

const exams = await import("../src/server/course-setup/exams.ts");
const { planEvidence, planContextFor, writeCoursePlan } = await import("../src/server/course-setup/plan.ts");
const { planReplies } = await import("./plan-calls.ts");
/** Each answer is a whole plan, sent the way the planner sends it: skeleton, then a reply per module. */
const engineOf = (...answers: CoursePlan[]): PiEngine => {
	const faux = createFauxCore({});
	faux.setResponses([...answers.flatMap((a, i) => planReplies(a, String(i))), fauxAssistantMessage("done")]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};

describe("planEvidence", () => {
	it("points at the blueprint, bank, assessment and material map instead of pasting them", () => {
		const folder = "linalg";
		exams.writeBank({ version: 1, folder, exams: [], updatedAt: "2026-11-05" } as never);
			fs.writeFileSync(path.join(path.dirname(exams.bankPath(folder)), "blueprint.json"), JSON.stringify({ folder, exams: 3, totalPoints: 300, avgTotal: 100, untaggedShare: 0, skills: [{ skill: "dot product", points: 90, avgPoints: 30, share: 0.3, exams: 3 }], recurring: [], ladder: [{ grade: "3", points: 50, skills: ["dot product"], cumulative: 30, share: 0.3, reachable: true }] }));
		const text = planEvidence(folder, { calendar: [{ title: "Assignment 1", date: "2026-12-05 23:59", kind: "deadline" }] });
		assert.match(text, /blueprint\.json/);
		assert.match(text, /bank\.json/);
		assert.match(text, /dot product/);
		assert.match(text, /Assignment 1/);
		assert.ok(text.length < 8000, "a digest, not a dump");
		const c = planContextFor(folder, { capacityMin: 500, calendar: [{ title: "Assignment 1", date: "2026-12-05 23:59", kind: "deadline" }] });
		assert.equal(c.capacityMin, 500);
		assert.equal(c.blueprint?.skills[0]?.skill, "dot product");
		assert.deepEqual(c.blueprint?.grades, ["3"]);
		assert.equal(c.assignments?.[0]?.start, "2026-12-05");
	});
});

describe("writeCoursePlan", () => {
	it("sends a plan back with the rule problems in words, then takes the fixed one", async () => {
		const bad = good();
		bad.modules[1]!.targetDate = "2026-12-20";
		const engine = engineOf(bad, good());
		const seen: string[] = [];
		const plan = await writeCoursePlan({ folder: "linalg", slug: "linear-algebra", evidence: "EVIDENCE", context: ctx(), engine, onProblems: (p) => seen.push(...p) });
		assert.match(seen.join("\n"), /Assignment 1.*2026-12-05/);
		assert.equal(plan.modules[1]!.targetDate, "2026-12-01");
		assert.equal(plan.revisions.at(-1)?.by, "opus");
	});
	// Guard (7 Nov): the prompt says "read what you need before you write", but the planner had only the submit tool,
	// so a real run spent its turns and never submitted. It can now read the evidence files and then submit.
	it("reads a listed evidence file before submitting", async () => {
		const file = path.join(path.dirname(exams.bankPath("linalg")), "notes.md");
		fs.writeFileSync(file, "# Outcomes\nDot products.");
		const faux = createFauxCore({});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("read", { path: file } as never, { id: "r0" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("submit_plan_skeleton", { skeleton: splitPlan(good()).skeleton } as never, { id: "p0" })], { stopReason: "toolUse" }),
			...splitPlan(good()).parts.map((m) => fauxAssistantMessage([fauxToolCall("submit_plan_module", { module: m } as never, { id: m.id })], { stopReason: "toolUse" })),
			fauxAssistantMessage("done"),
		]);
		const plan = await writeCoursePlan({ folder: "linalg", slug: "linear-algebra", evidence: "E", context: ctx(), engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
		assert.equal(plan.course, "linear-algebra");
	});
	// Guard (7 Nov): with read tools the planner paged through a 387 KB compendium for 21 turns and never submitted.
	it("is told to submit three turns before its budget ends", async () => {
		const { runSubagent } = await import("../src/agent/subagents/pi-run.ts");
		const faux = createFauxCore({});
		faux.setResponses([...Array.from({ length: 6 }, (_, i) => fauxAssistantMessage([fauxToolCall("look", {} as never, { id: `l${i}` })], { stopReason: "toolUse" }))]);
		const look = { name: "look", label: "look", description: "look", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "page" }], details: {} }) };
		const run = await runSubagent([look as never], { role: "teacher", engine: { model: faux.getModel(), streamFn: faux.streamSimple }, systemPrompt: "s", prompt: "p", maxTurns: 6, budgetNote: { turnsLeft: 3, text: "SUBMIT NOW" } });
		const notes = run.newMessages.filter((m) => JSON.stringify(m).includes("SUBMIT NOW"));
		assert.equal(notes.length, 1, "said once");
	});
	it("outlines a document by its numbered sections at their body lines, without contents-page entries, code or figure sizes", async () => {
		const { docOutline } = await import("../src/server/course-setup/plan.ts");
		const text = ["# compendium", "## Contents (page 2)", "1.1 Performance . . . . . 6", "1.2 Metrics . . . . 10", "1.3 Amdahl's Law . . . 12", "1.4 Bounds . . . 14", "1.5 Measuring . . . 15", "## Page 3 (page 3)", "## 1.1 Performance", "text", "```", "## // a comment", "```", "3 MB", "## 1.2 Metrics (page 9)", "## 1.3 Amdahl's Law (page 13)", "## 1.4 Bounds", "## 1.5 Measuring"].join("\n");
		assert.deepEqual(docOutline(text).map((h) => `${h.line} ${h.title}`), ["9 1.1 Performance", "15 1.2 Metrics", "16 1.3 Amdahl's Law", "17 1.4 Bounds", "18 1.5 Measuring"]);
	});
	it("gives up with the problems when the model never fixes the plan", async () => {
		const bad = good();
		bad.modules[1]!.targetDate = "2026-12-20";
		const engine = engineOf(bad, bad, bad, bad);
		await assert.rejects(() => writeCoursePlan({ folder: "linalg", slug: "linear-algebra", evidence: "E", context: ctx(), engine }), /Assignment 1/);
	});
});

describe("examSpine checkpoints", () => {
	it("names the field when the model writes `after`, and checks a checkpoint's skills", async () => {
		const { validatePlan } = await import("../src/core/contracts/course-plan.ts");
		const p = good() as any;
		p.examSpine = [{ after: "m1", items: [] }, { afterModule: "m1", items: [], skills: ["m1.k1", "m9.k9"], note: "chapter 1 exercises" }];
		const out = validatePlan(p).join("\n");
		assert.match(out, /name the field `afterModule`, not `after`/);
		assert.match(out, /m9\.k9 is not a skill/);
		assert.doesNotMatch(out, /m1\.k1 is not a skill/);
	});
});
