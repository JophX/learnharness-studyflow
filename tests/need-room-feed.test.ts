/**
 * U06 / D03 feed: the cockpit becomes the room `chooseMove` reads (a block is exam preparation when its task kind is
 * "exam"), and a not-before reaches the sync payload as {eventId, notBefore, why}.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cockpitBlocks, constraintsFromCockpit } from "../src/server/need-room-feed.ts";
import { buildHarnessSync } from "../src/core/sync-payload.ts";
import { syncProblems } from "../src/core/contracts/studyflow-sync.ts";

const NOW = new Date(2026, 10, 5, 8, 0);
const at = (d: number, h: number, m = 0) => new Date(2026, 10, 5 + d, h, m).getTime();
const day = (n: number) => { const d = new Date(2026, 10, 5 + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const sk = (id: string, requires: string[] = []) => ({ id, statement: id, requires, plannedMin: 10, examWeight: 0, status: "todo" });
const PLAN = {
	modules: [{ id: "a", title: "Buffers", skills: [sk("a.k1"), sk("a.k2", ["a.k1"])] }, { id: "b", title: "Shaders", skills: [sk("b.k1", ["a.k2"])] }],
	lectures: [{ unit: "work-hw1", eventId: "hw1", kind: "work", title: "Assignment 1", date: day(10), needBy: day(1), docs: [], skills: ["b.k1"] }],
} as never;

describe("cockpit to blocks", () => {
	it("marks a block examPrep when its task kind is exam, from openTasks or the flight plan", () => {
		const blocks = cockpitBlocks({
			openTasks: [{ id: "t-exam", kind: "exam" }, { id: "t-hw", kind: "assignment" }],
			flightPlan: [{ taskId: "t-fp", kind: "exam" }],
			dayStream: [
				{ startMs: at(1, 10), endMs: at(1, 11), type: "study_block", taskId: "t-exam" },
				{ startMs: at(1, 12), endMs: at(1, 13), type: "study_block", taskId: "t-hw" },
				{ startMs: at(2, 12), endMs: at(2, 13), type: "study_block", taskId: "t-fp" },
				{ startMs: at(2, 14), endMs: at(2, 14), type: "lecture" },
				{ startMs: at(3, 9), endMs: at(3, 11), type: "exam" },
			],
		});
		assert.deepEqual(blocks.map((b) => [b.kind, !!b.examPrep]), [["study", true], ["study", false], ["study", true], ["exam", false]]);
	});
});

describe("constraints from the cockpit", () => {
	const busy = [0, 1, 2, 3].map((d) => ({ startMs: at(d, 7), endMs: at(d, 23, 30), type: "lecture" }));
	it("no free time before the need-by and room for a later start: one not-before on the work", () => {
		const cockpit = { dayStream: busy, flightPlan: [{ taskId: "hw1", remainingHours: 2, daysLeft: 10 }] };
		const c = constraintsFromCockpit("cg", PLAN, new Set(), cockpit, NOW);
		assert.equal(c.length, 1);
		assert.equal(c[0]!.eventId, "hw1");
		assert.ok(c[0]!.notBefore > day(1));
		assert.match(c[0]!.why!, /Assignment 1 needs 30 min of Buffers, Shaders first/);
	});
	it("room before the need-by: nothing is sent", () => {
		assert.deepEqual(constraintsFromCockpit("cg", PLAN, new Set(), { dayStream: [], flightPlan: [{ taskId: "hw1", daysLeft: 10 }] }, NOW), []);
	});
});

describe("the sync payload carries them", () => {
	const base = { course: "CG", syncId: "s1", folder: "cg", skills: [], sessions: [], engagedMin: 0, sendHours: false, now: "2026-11-05T09:00:00Z" };
	it("constraints go through as {eventId, notBefore, why}; none means no field", () => {
		const constraint = { eventId: "hw1", notBefore: day(7), why: "later" };
		const p = buildHarnessSync({ ...base, constraints: [constraint] });
		assert.deepEqual(p.constraints, [constraint]);
		assert.deepEqual(syncProblems(p), []);
		assert.equal("constraints" in buildHarnessSync(base), false);
	});
});
