/**
 * D03: need-by from assignments. The units a piece of work needs get a need-by (its first block StudyFlow placed, else
 * its opening date); when the calendar forces an early start, code picks one of the moves in DESIGN 5.7's order.
 * Pure; hand-made calendars.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { syncProblems } from "../src/core/contracts/studyflow-sync.ts";
import { nextUse } from "../src/core/anchor-match.ts";
import * as nb from "../src/core/need-by.ts";
import type { NeedByMove } from "../src/core/need-by.ts";

const NOW = new Date(2026, 10, 5, 10);
const day = (n: number) => {
	const d = new Date(2026, 10, 5 + n);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const sk = (id: string, requires: string[] = [], min = 10) => ({ id, statement: `can ${id}`, concepts: [], requires, plannedMin: min, examWeight: 0.1, depth: "working" as const });
/** a1 <- a2 <- a3 (module a), b1 (module b, needs a3), z1 unrelated. */
const PLAN = {
	version: 2, course: "cg", kind: "course", title: "CG", goal: { statement: "x" },
	modules: [
		{ id: "a", title: "Buffers", skills: [sk("a.k1"), sk("a.k2", ["a.k1"]), sk("a.k3", ["a.k2"])] },
		{ id: "b", title: "Shaders", skills: [sk("b.k1", ["a.k3"]), sk("b.k2", ["b.k1"])] },
		{ id: "z", title: "Other", skills: [sk("z.k1")] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never;
const WORK = { unit: "work-hw1", eventId: "hw1", kind: "work" as const, title: "Assignment 1", date: day(10), docs: [], skills: ["b.k1"] };

describe("the need-by of a piece of work", () => {
	it("is its first block placed by StudyFlow, else its opening date, else nothing", () => {
		assert.equal(nb.withNeedBy(WORK, { firstBlock: day(4), opens: day(2) }).needBy, day(4));
		assert.equal(nb.withNeedBy(WORK, { opens: day(2) }).needBy, day(2));
		assert.equal(nb.withNeedBy(WORK, {}).needBy, undefined);
	});
	it("feeds T_next: the work's units and their prerequisites are needed by then, not by the due date", () => {
		const a = nb.withNeedBy(WORK, { firstBlock: day(4) });
		const t = nextUse(PLAN, [a], NOW);
		assert.equal(t.get("b.k1")!.date, day(4));
		assert.equal(t.get("a.k1")!.date, day(4));
		assert.equal(t.get("b.k2"), undefined);
	});
	it("a module's need-by is the earliest T_next among its skills", () => {
		const t = nextUse(PLAN, [nb.withNeedBy(WORK, { firstBlock: day(4) })], NOW);
		assert.deepEqual([...nb.moduleNeedBy(PLAN, t)].sort(), [["a", day(4)], ["b", day(4)]]);
	});
});

describe("a work anchor two days away puts its units' prerequisites in the must-haves", () => {
	const a = nb.withNeedBy(WORK, { firstBlock: day(2) });
	const t = nextUse(PLAN, [a], NOW);
	it("the units needed before this course's next session are must-haves, prerequisites included", () => {
		assert.deepEqual(nb.mustHaves(t, day(3), NOW).sort(), ["a.k1", "a.k2", "a.k3", "b.k1"]);
	});
	it("none when the next session comes first", () => assert.deepEqual(nb.mustHaves(t, day(1), NOW), []));
	it("units already held are not must-haves", () => assert.deepEqual(nb.mustHaves(t, day(3), NOW, new Set(["a.k1", "a.k2"])).sort(), ["a.k3", "b.k1"]));
});

describe("the move is chosen in the stated order", () => {
	const base = { plan: PLAN, work: nb.withNeedBy(WORK, { firstBlock: day(4) }), held: new Set<string>(), now: NOW, slackDays: 5 };
	// b.k1 needs a.k1..a.k3 and itself: 40 minutes missing.
	it("nothing missing: ready", () => {
		const r = nb.chooseMove({ ...base, held: new Set(["a.k1", "a.k2", "a.k3", "b.k1"]), room: [] });
		assert.equal(r.move, "ready");
	});
	it("1. exam blocks before the start have room: the needed modules move earlier in the teaching order", () => {
		const r = nb.chooseMove({ ...base, room: [{ date: day(1), minutes: 60, exam: true }] });
		assert.deepEqual(r, { move: "reorder", modules: ["a", "b"], minutes: 40 });
	});
	it("1. the exam blocks have no room but other free time does: the module gets its need-by as a due", () => {
		const r = nb.chooseMove({ ...base, room: [{ date: day(1), minutes: 20, exam: true }, { date: day(2), minutes: 30, exam: false }] });
		assert.equal(r.move, "due");
		assert.deepEqual((r as { modules: { id: string; minutes: number }[] }).modules, [{ id: "a", minutes: 30 }, { id: "b", minutes: 10 }]);
		assert.equal((r as { due: string }).due, day(4));
	});
	it("2. no room before the start, slack enough: the work starts later, the day after the time exists", () => {
		const r = nb.chooseMove({ ...base, room: [{ date: day(5), minutes: 20, exam: false }, { date: day(6), minutes: 30, exam: false }] });
		assert.deepEqual(r, { move: "start-later", notBefore: day(7), delayDays: 3, modules: ["a", "b"], minutes: 40 });
	});
	it("room on a day before 'today' or on the start day itself does not count", () => {
		const r = nb.chooseMove({ ...base, slackDays: 0, room: [{ date: day(-1), minutes: 99, exam: true }, { date: day(4), minutes: 99, exam: true }] });
		assert.equal(r.move, "just-enough");
	});
	it("2. but not when the slack is too small: 3. a just-enough lesson, 40 minutes of the first part, prerequisites first", () => {
		const r = nb.chooseMove({ ...base, slackDays: 1, room: [{ date: day(6), minutes: 60, exam: false }] });
		assert.deepEqual(r, { move: "just-enough", skills: ["a.k1", "a.k2", "a.k3", "b.k1"], minutes: 40 });
	});
	it("3. caps at 40 minutes", () => {
		const big = { ...base, work: { ...base.work, skills: ["b.k2"] }, slackDays: 0, room: [] };
		const r = nb.chooseMove(big) as Extract<NeedByMove, { move: "just-enough" }>;
		assert.equal(r.move, "just-enough");
		assert.deepEqual(r.skills, ["a.k1", "a.k2", "a.k3", "b.k1"]);
		assert.equal(r.minutes, 40);
	});
	it("with exam room AND slack, move 1 wins over move 2", () => {
		assert.equal(nb.chooseMove({ ...base, slackDays: 9, room: [{ date: day(1), minutes: 60, exam: true }] }).move, "reorder");
	});
});

describe("two moves go to StudyFlow as constraints", () => {
	const work = nb.withNeedBy(WORK, { firstBlock: day(4) });
	it("a due: one task per module, due on the need-by, and the payload passes StudyFlow's own checks", () => {
		const move = nb.chooseMove({ plan: PLAN, work, held: new Set(), now: NOW, slackDays: 0, room: [{ date: day(2), minutes: 60, exam: false }] });
		const s = nb.needBySync("cg", PLAN, work, move);
		assert.equal(s.create.length, 2);
		assert.deepEqual(s.create.map((c) => [c.name, c.hours, c.due]), [["Prepare for Assignment 1: Buffers", 0.5, day(4)], ["Prepare for Assignment 1: Shaders", 0.25, day(4)]]);
		assert.ok(s.create.every((c) => c.ref.length <= 64 && c.ref.startsWith("hx:cg:")));
		assert.deepEqual(syncProblems({ course: "CG", syncId: "s", create: s.create }), []);
		assert.deepEqual(s.constraints, []);
	});
	it("a later start: a not-before on the work, nothing created", () => {
		const move = nb.chooseMove({ plan: PLAN, work, held: new Set(), now: NOW, slackDays: 5, room: [{ date: day(6), minutes: 60, exam: false }] });
		const s = nb.needBySync("cg", PLAN, work, move);
		assert.deepEqual(s.create, []);
		assert.deepEqual(s.constraints, [{ eventId: "hw1", notBefore: day(7), why: `Assignment 1 needs 40 min of Buffers, Shaders first, and there is no free time for it before ${day(4)}.` }]);
	});
	it("a reorder and a just-enough lesson send nothing: one is the teaching order, the other the agenda", () => {
		const moves: NeedByMove[] = [{ move: "reorder", modules: ["a"], minutes: 10 }, { move: "just-enough", skills: ["a.k1"], minutes: 10 }, { move: "ready" }];
		for (const move of moves) {
			assert.deepEqual(nb.needBySync("cg", PLAN, work, move), { create: [], constraints: [] });
		}
	});
});

describe("the plan stores the need-bys", () => {
	it("saveNeedBy writes the work's need-by and each module's earliest need", async () => {
		const fs = await import("node:fs");
		const os = await import("node:os");
		const path = await import("node:path");
		process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-need-by-"));
		const { writePlanFile, readPlanFile } = await import("../src/store/plans.ts");
		const { saveNeedBy } = await import("../src/server/course-setup/anchors.ts");
		writePlanFile("cg", { ...(PLAN as object), lectures: [WORK] } as never);
		assert.equal(saveNeedBy("cg", [{ eventId: "hw1", firstBlock: day(4) }], NOW), true);
		const plan = readPlanFile("cg")!;
		assert.equal(plan.lectures[0]!.needBy, day(4));
		assert.deepEqual(plan.modules.map((m) => [m.id, m.needBy]), [["a", day(4)], ["b", day(4)], ["z", undefined]]);
		assert.equal(saveNeedBy("missing", [], NOW), false);
	});
});
