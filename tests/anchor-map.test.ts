/**
 * D01: the anchor map. Every dated item of every kind is tied to its documents and units; a unit's T_next is the
 * earliest upcoming anchor that needs it, directly or through a unit that requires it. Pure core plus the IO wrapper
 * with injected stores. Faux data only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { PlanAnchor } from "../src/core/contracts/course-plan.ts";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-anchor-map-"));

const { SEMESTER, cockpitState, semesterState } = await import("../scripts/mock-studyflow.mjs");
const m = await import("../src/core/anchor-match.ts");
const { buildAnchors, saveAnchors } = await import("../src/server/course-setup/anchors.ts");
const { readPlanFile, writePlanFile } = await import("../src/store/plans.ts");

const NOW = new Date(2026, 10, 5, 10); // 5 Nov 2026
const day = (n: number) => {
	const d = new Date(2026, 10, 5 + n);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const sk = (id: string, requires: string[] = [], map: string[] = []) => ({ id, statement: `can ${id}`, concepts: [], requires, plannedMin: 10, examWeight: 0.1, depth: "working" as const, ...(map.length ? { map } : {}) });
/** m1.k1 <- m2.k1 <- m3.k1, and an unrelated m4.k1. */
const PLAN = {
	version: 2, course: "cg", kind: "course", title: "CG", goal: { statement: "pass" },
	modules: [
		{ id: "m1", skills: [sk("m1.k1", [], ["arrays"])] },
		{ id: "m2", skills: [sk("m2.k1", ["m1.k1"], ["buffers"])] },
		{ id: "m3", skills: [sk("m3.k1", ["m2.k1"], ["shaders"])] },
		{ id: "m4", skills: [sk("m4.k1")] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never;

const byEvent = (list: readonly PlanAnchor[]): Record<string, PlanAnchor | undefined> => Object.fromEntries(list.map((a) => [a.eventId ?? "", a]));

const DOCS = [
	{ id: "d1", title: "Lecture 1 - Introduction", fileName: "lecture1.pdf" },
	{ id: "d5", title: "Lecture 5 - Buffers", fileName: "lecture5.pdf" },
	{ id: "d6", title: "Lecture 6 - Shaders", fileName: "lecture6.pdf" },
	{ id: "l2", title: "Lab 2 sheet", fileName: "lab2.pdf" },
	{ id: "l3", title: "Lab 3 sheet", fileName: "lab3.pdf" },
];

describe("fixture lectures and labs tie to their slides and lab sheets", () => {
	const events = [
		{ id: "ev5", kind: "lecture" as const, title: "Lecture 5: Buffers", date: day(-1) },
		{ id: "ev6", kind: "lecture" as const, title: "Lecture 6: Shaders", date: day(2) },
		{ id: "evl2", kind: "lab" as const, title: "Lab 2", date: day(1) },
	];
	const docSkills = new Map([["d5", ["m2.k1"]], ["d6", ["m3.k1"]], ["l2", ["m2.k1"]]]);
	const out = m.matchAnchors({ events, docs: DOCS, docSkills, existing: [] });
	it("each event gets exactly its own documents", () => {
		const by = byEvent(out.anchors);
		assert.deepEqual(by.ev5!.docs, ["d5"]);
		assert.deepEqual(by.ev6!.docs, ["d6"]);
		assert.deepEqual(by.evl2!.docs, ["l2"]);
	});
	it("each anchor carries its kind and the units of its documents", () => {
		const by = byEvent(out.anchors);
		assert.equal(by.evl2!.kind, "lab");
		assert.deepEqual(by.ev6!.skills, ["m3.k1"]);
		assert.deepEqual(by.evl2!.skills, ["m2.k1"]);
	});
	it("an item with no document or no unit is a leftover for the background model", () => {
		const o = m.matchAnchors({ events: [{ id: "x", kind: "seminar", title: "Seminar 9: ethics", date: day(3) }], docs: DOCS, docSkills, existing: [] });
		assert.deepEqual(o.leftover, ["x"]);
	});
	it("a document of another number never matches, and an existing entry keeps its own skills and unit name", () => {
		const o = m.matchAnchors({ events: [events[1]!], docs: DOCS, docSkills, existing: [{ unit: "L6", eventId: "ev6", title: "Lecture 6", docs: [], skills: ["m4.k1"] }] });
		assert.equal(o.anchors[0]!.unit, "L6");
		assert.deepEqual(o.anchors[0]!.docs, ["d6"]);
		assert.deepEqual([...o.anchors[0]!.skills].sort(), ["m3.k1", "m4.k1"]);
	});
});

describe("the mock's events match by number and date", () => {
	const docs = [
		{ id: "n1", title: "MS1402 Lecture notes 1 - Probability and random variables" },
		{ id: "n3", title: "MS1402 Lecture notes 3 - Estimation" },
		{ id: "l4", title: "MS1402 Lecture 4 - Hypothesis testing and regression" },
		{ id: "e2", title: "MS1402 Exercise set 2" },
		{ id: "ov", title: "RT1101 Övning 1 - Stabilitet och stegsvar" },
		{ id: "f1", title: "RT1101 F1 - Introduktion och återkoppling" },
		{ id: "dated", title: "Notes", text: `Handout for the session on ${day(8)}` },
	];
	const events = m.anchorEventsFromCockpit(semesterState({ minutes: new Map(), done: new Set() }, NOW), NOW);
	const match = (id: string) => m.matchAnchors({ events: events.filter((e) => e.id === id), docs, docSkills: new Map(), existing: [] }).anchors[0]!;
	it("turns the open tasks into anchors with a kind and a date, and leaves exams out", () => {
		assert.equal(events.length, SEMESTER.tasks.length);
		const read = events.find((e) => e.id === "task_ms_read3")!;
		assert.deepEqual({ kind: read.kind, date: read.date }, { kind: "reading", date: day(5) });
		assert.equal(events.find((e) => e.id === "task_ml_a1")!.kind, "work");
		assert.equal(events.find((e) => e.id === "task_rt_ov1")!.kind, "exercise");
	});
	it("'Read lecture notes 3' ties to notes 3 only, by number", () => assert.deepEqual(match("task_ms_read3").docs, ["n3"]));
	it("'Exercise set 2' ties to its own sheet, by number", () => assert.deepEqual(match("task_ms_ex2").docs, ["e2"]));
	it("'Övning 1' ties to Övning 1", () => assert.deepEqual(match("task_rt_ov1").docs, ["ov"]));
	it("a document that names the item's date is tied to it", () => {
		const a = m.matchAnchors({ events: [{ id: "e", kind: "block", title: "Study block", date: day(8) }], docs, docSkills: new Map(), existing: [] }).anchors[0]!;
		assert.deepEqual(a.docs, ["dated"]);
	});
	it("the cockpit of the single-course mock also converts", () => {
		const e = m.anchorEventsFromCockpit(cockpitState(NOW), NOW);
		assert.deepEqual(e.map((x) => [x.id, x.kind]), [["task_linalg_1", "work"]]);
	});
});

describe("a unit's T_next is the earliest anchor that needs it, transitively", () => {
	const anchors: PlanAnchor[] = [
		{ unit: "lab2", eventId: "a", kind: "lab", title: "Lab 2", date: day(3), docs: [], skills: ["m2.k1"] },
		{ unit: "L6", eventId: "b", kind: "lecture", title: "Lecture 6", date: day(5), docs: [], skills: ["m3.k1"] },
		{ unit: "L4", eventId: "c", kind: "lecture", title: "Lecture 4", date: day(-2), docs: [], skills: ["m1.k1"] },
	];
	const next = m.nextUse(PLAN, anchors, NOW);
	it("a skill an anchor teaches directly takes that anchor's date", () => assert.equal(next.get("m2.k1")!.date, day(3)));
	it("its prerequisite takes the earliest of the anchors that need it through the chain", () => {
		assert.equal(next.get("m1.k1")!.date, day(3));
		assert.equal(next.get("m1.k1")!.anchor, "lab2");
	});
	it("the later anchor's own skill is needed by the later date only", () => assert.equal(next.get("m3.k1")!.date, day(5)));
	it("a skill nothing upcoming needs has no T_next, and an anchor in the past does not count", () => {
		assert.equal(next.get("m4.k1"), undefined);
		const onlyPast = m.nextUse(PLAN, [anchors[2]!], NOW);
		assert.equal(onlyPast.get("m1.k1"), undefined);
	});
	it("an anchor today still counts", () => {
		const t = m.nextUse(PLAN, [{ ...anchors[1]!, date: day(0) }], NOW);
		assert.equal(t.get("m1.k1")!.date, day(0));
	});
	it("a needBy earlier than the date wins (D03 sets it)", () => {
		const t = m.nextUse(PLAN, [{ ...anchors[1]!, needBy: day(1) }], NOW);
		assert.equal(t.get("m1.k1")!.date, day(1));
	});
});

describe("skills of a document come from the skill map's sources and the plan's map ids", () => {
	it("doc -> skill-map node -> plan skills that map it (or are it)", () => {
		const map = { skills: [{ id: "buffers", sources: [{ docId: "d5" }] }, { id: "shaders", sources: [{ docId: "d6" }, { docId: "d5" }] }, { id: "m1.k1", sources: [{ docId: "d1" }] }] };
		const r = m.docSkillsFromMap(map as never, PLAN);
		assert.deepEqual(r.get("d5")!.sort(), ["m2.k1", "m3.k1"]);
		assert.deepEqual(r.get("d6"), ["m3.k1"]);
		assert.deepEqual(r.get("d1"), ["m1.k1"]);
	});
});

describe("the IO wrapper builds and stores the anchors in the plan's lectures", () => {
	it("buildAnchors reads the plan and the injected stores; saveAnchors writes lectures with kind and keeps the rest", () => {
		writePlanFile("cg", { ...(PLAN as object), lectures: [{ unit: "L5", eventId: "ev5", title: "Lecture 5", date: day(-1), docs: [], skills: ["m2.k1"] }] } as never);
		const built = buildAnchors("cg", [{ id: "ev5", kind: "lecture", title: "Lecture 5: Buffers", date: day(-1) }, { id: "evl2", kind: "lab", title: "Lab 2", date: day(1) }], {
			docs: DOCS, skillMap: { skills: [{ id: "buffers", sources: [{ docId: "d5" }, { docId: "l2" }] }] } as never, now: NOW,
		});
		assert.equal(built.anchors.length, 2);
		saveAnchors("cg", built.anchors);
		const plan = readPlanFile("cg")!;
		assert.equal(plan.lectures.length, 2);
		const l5 = plan.lectures.find((l) => l.eventId === "ev5")!;
		assert.equal(l5.unit, "L5");
		assert.equal(l5.kind, "lecture");
		assert.ok(plan.lectures.find((l) => l.eventId === "evl2")!.kind === "lab");
		assert.equal(plan.modules.length, 4);
	});
	it("no plan means nothing is saved", () => {
		assert.equal(saveAnchors("nope", []), false);
	});
});
