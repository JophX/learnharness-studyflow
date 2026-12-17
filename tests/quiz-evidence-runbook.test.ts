/**
 * G26 (docs/LESSON_ARCHITECTURE.md 10.5, 10.7): a quiz answer whose nodeId is a runbook step id records evidence. It resolves to the
 * step's skills (a course-plan skill, or a concept unit in a course with no plan); `probes` reach the probed units; a claim followed by
 * a probe answer moves the self-report reliability. Everything lands once.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-qer-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const folders = await import("../src/store/folders.ts");
const learner = await import("../src/store/learner.ts");
const { observationLog } = await import("../src/store/observe.ts");
const { claimConcept, selfReliability } = await import("../src/store/self-report.ts");
const { runbookNodeUnits } = await import("../src/server/lesson-map.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

type Runbook = import("../src/core/contracts/runbook.ts").Runbook;
const fixture = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const answer = (nodeId: string, id: string, question: string, correct: boolean, at = "2026-11-09T10:00:00Z") => [
	{ role: "assistant", content: [{ type: "toolCall", id, name: "quiz", arguments: { nodeId, question } }] },
	{ role: "toolResult", toolName: "quiz", toolCallId: id, details: { kind: "quiz", correct, answeredAt: at } },
];
const last = () => observationLog().at(-1)!;

describe("G26: step ids", () => {
	it("a course with no plan: the step's skills become concept units, and the item's probes join them", () => {
		const rb = fixture();
		rb.steps[0]!.skills = ["OpenGL pipeline"];
		rb.steps[0]!.check.items[0]!.probes = ["pointers"];
		const q = rb.steps[0]!.check.items[0]!.q;
		const n = observationLog().length;
		assert.equal(learner.syncQuizEvidence("cg", answer("s1", "a1", q, true), runbookNodeUnits("cg", rb)), 1);
		assert.equal(observationLog().length, n + 1);
		const targets = last().targets;
		assert.ok(targets.every((t) => t.folder === "@concept"), "concept units, not plan skills");
		assert.equal(targets[0]!.role, "primary");
		assert.ok(targets.some((t) => t.unit.toLowerCase().includes("pointer")), "the probed unit is written");
		// once
		assert.equal(learner.syncQuizEvidence("cg", answer("s1", "a1", q, true), runbookNodeUnits("cg", rb)), 0);
		assert.equal(observationLog().length, n + 1);
	});
	it("a course with a plan: a step id resolves to the plan skills of the step", () => {
		const skill = { id: "m1.k1", statement: "can trace a triangle", concepts: ["pipeline"], requires: [], plannedMin: 15, examWeight: 0.25, depth: "working" };
		const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
		const slug = folders.writeCourseV2({ title: "G26 Course", plan: {
			version: 2, course: "x", kind: "course", title: "G26 Course", goal: { statement: "pass" },
			modules: [{ id: "m1", title: "M", why: "w", requires: [], skills: [skill], brief, supports: [] }],
			examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
		} as never });
		const rb = fixture();
		rb.steps[1]!.skills = ["m1.k1"];
		assert.equal(learner.syncQuizEvidence(slug, answer("s2", "b1", rb.steps[1]!.check.items[0]!.q, false), runbookNodeUnits(slug, rb)), 1);
		assert.deepEqual([last().targets[0]!.folder, last().targets[0]!.unit], [slug, "m1.k1"]);
		assert.equal(learner.skillRecord(slug, "m1.k1")!.evidence.length, 1);
	});
	it("a nodeId that is neither a plan skill nor a step is ignored, and no resolver means the old behaviour", () => {
		const rb = fixture();
		const n = observationLog().length;
		assert.equal(learner.syncQuizEvidence("cg", answer("zz9", "c1", "q?", true), runbookNodeUnits("cg", rb)), 0);
		assert.equal(learner.syncQuizEvidence("cg", answer("s1", "c2", "q?", true)), 0);
		assert.equal(observationLog().length, n);
	});
});

describe("G26: claims", () => {
	it("a claim followed by a wrong probe answer lowers the reliability", () => {
		const rb = fixture();
		rb.steps[2]!.skills = ["caches"];
		rb.steps[2]!.check.items[0]!.probes = ["virtual memory"];
		claimConcept("virtual memory", "explain", new Date("2026-11-09T09:00:00Z"));
		const before = selfReliability();
		assert.equal(learner.syncQuizEvidence("cg", answer("s3", "d1", rb.steps[2]!.check.items[0]!.q, false, "2026-11-09T11:00:00Z"), runbookNodeUnits("cg", rb)), 1);
		assert.ok(selfReliability() < before, `${selfReliability()} < ${before}`);
	});
});
