/**
 * D04: graded work, tutoring as an integrity rule. A graded anchor takes lab_write away; the hint ladder is evidence
 * (a step solved after rung k is a hinted row, deep gaps are recorded); the proposed steps become passport parts;
 * "structure only" is steps without teaching moves. Faux data only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graded-"));

const g = await import("../src/core/graded-work.ts");
const { createTeacherTools } = await import("../src/agent/tools.ts");
const { observationLog } = await import("../src/store/observe.ts");
const { skillRecord } = await import("../src/store/learner.ts");
const { jobStore } = await import("../src/store/jobs.ts");

const ctxOf = (graded?: boolean) => ({ chatId: "c1", folder: "cg", jobStore, chatStore: { getChat: () => undefined }, spawn: () => {}, ...(graded !== undefined ? { graded } : {}) }) as never;

describe("the tool set", () => {
	it("has lab_write for ordinary study", () => assert.ok("lab_write" in createTeacherTools(ctxOf())));
	it("has the demo tool for ordinary study", () => assert.ok("demo" in createTeacherTools(ctxOf())));
	it("lacks lab_write and demo when the anchor is graded; research and the rest stay", () => {
		const tools = createTeacherTools(ctxOf(true));
		assert.ok(!("lab_write" in tools));
		assert.ok(!("demo" in tools));
		assert.ok("research" in tools);
		assert.ok("quiz" in tools || "explain" in tools, "teaching tools stay");
	});
});

describe("which anchors are graded", () => {
	it("explicit wins; else work is graded; the rest is not", () => {
		assert.equal(g.isGraded({ kind: "work" }), true);
		assert.equal(g.isGraded({ kind: "work", graded: false }), false);
		assert.equal(g.isGraded({ kind: "lab", graded: true }), true);
		assert.equal(g.isGraded({ kind: "lecture" }), false);
		assert.equal(g.isGraded({}), false);
	});
});

describe("the hint ladder is evidence", () => {
	it("a step solved after the third rung records a hinted row on its unit, the rung in the ref", () => {
		const obs = g.stepObservation({ folder: "cg", unit: "m2.k1", step: "s2", rung: 3, work: "hw1", at: "2026-11-05T10:00:00.000Z" });
		assert.equal(obs.hinted, true);
		assert.equal(obs.correct, true);
		assert.equal(obs.ref, "hint-rung:3");
		assert.equal(obs.item, "hw1:s2");
		assert.deepEqual(obs.targets, [{ folder: "cg", unit: "m2.k1", role: "primary", weight: 1 }]);
		assert.deepEqual(obs.issue, { kind: "gap", text: "needed the approach (rung 3) on step s2 of hw1" });
	});
	it("rungs 1-2 are hinted without a gap; rung 0 is an unhelped right answer", () => {
		const r = (rung: number) => g.stepObservation({ folder: "cg", unit: "u", step: "s", rung, work: "w" });
		assert.equal(r(1).hinted, true);
		assert.equal(r(1).issue, undefined);
		assert.equal(r(2).issue, undefined);
		assert.equal(r(0).hinted, undefined);
		assert.equal(r(0).ref, undefined);
		assert.equal(r(5).issue!.kind, "gap");
	});
	it("recorded through the ledger it lands as a hinted row and the gap is open", async () => {
		await g.recordStep({ folder: "cg", unit: "m2.k1", step: "s2", rung: 3, work: "hw1" });
		const row = skillRecord("cg", "m2.k1")!.evidence.at(-1)!;
		assert.equal(row.hinted, true);
		assert.equal(row.ref, "hint-rung:3");
		assert.equal(observationLog().at(-1)!.item, "hw1:s2");
		assert.equal(skillRecord("cg", "m2.k1")!.state, "learning", "a hinted right answer does not master");
	});
});

describe("the steps become the work's passport parts", () => {
	const steps = [{ id: "s1", title: "Read the spec", minutes: 20 }, { id: "s2", title: "Set up the buffer", minutes: 50, after: "s1" }];
	it("one step part each, in order, tied to the work", () => {
		const parts = g.stepsToParts("cg", { unit: "hw1", title: "Assignment 1", date: "2026-11-20" }, steps);
		assert.deepEqual(parts.map((p) => [p.ref, p.name, p.kind, p.hours]), [
			["hx:cg:step:hw1:s1", "Assignment 1: Read the spec", "step", 0.25],
			["hx:cg:step:hw1:s2", "Assignment 1: Set up the buffer", "step", 0.75],
		]);
		assert.deepEqual(parts[1]!.after, ["hx:cg:step:hw1:s1"]);
		assert.ok(parts.every((p) => p.due === "2026-11-20" && p.ref.length <= 64));
	});
	it("goes out as a patch the port accepts", () => {
		const patch = g.stepsPatch("cg", "CG", { unit: "hw1", title: "Assignment 1" }, steps);
		assert.equal(patch.items.length, 2);
		assert.equal(patch.course, "cg");
	});
});

describe("structure only", () => {
	it("is the steps as an agenda with no teaching moves", () => {
		const steps = [{ id: "s1", title: "A", minutes: 20 }, { id: "s2", title: "B", minutes: 30 }];
		const a = g.structureAgenda(steps);
		assert.deepEqual(a, [{ kind: "step", id: "s1", title: "A", minutes: 20 }, { kind: "step", id: "s2", title: "B", minutes: 30 }]);
		assert.ok(a.every((x) => x.kind === "step"), "no learn, retain or probe");
	});
	it("practice problems and old exams still show full solutions after an attempt; graded work never does", () => {
		assert.equal(g.showsSolution({ kind: "work", graded: true }, true), false);
		assert.equal(g.showsSolution({ kind: "exercise" }, true), true);
		assert.equal(g.showsSolution({ kind: "exercise" }, false), false, "attempt first");
	});
});

describe("the work paragraph", () => {
	it("says what the tutor does and never does", () => {
		assert.match(g.GRADED_DOCTRINE, /rubric/);
		assert.match(g.GRADED_DOCTRINE, /never/i);
	});
});
