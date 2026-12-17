import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { attachChoices } from "../components/study-attach.ts";
import { creditOnSwitch, sameTarget } from "../components/study-timer-guard.ts";

const blk = (o: Record<string, unknown>) => ({ id: "b", title: "T", course: "C", startMs: 0, endMs: 0, durationMin: 30, kind: "study", isPast: false, isActive: false, ...o }) as never;
const M = 60_000, now = new Date(2026, 10, 5, 12).getTime();

describe("attach a timer to StudyFlow work at Finish", () => {
	it("offers the timer's own course first and names it as the likely one", () => {
		const r = attachChoices({
			blocks: [blk({ id: "a", title: "Other course", course: "X", folder: "x" }), blk({ id: "b", title: "Mine later", folder: "cg" }), blk({ id: "c", title: "Mine now", folder: "cg", isActive: true })],
			work: [{ taskId: "t1", course: "CG", title: "Project", folder: "cg", daysLeft: 3 }],
		}, "cg");
		assert.deepEqual(r.choices.map((c) => c.label), ["Mine now", "Mine later", "Project", "Other course"]);
		assert.equal(r.likely, "b:c");
		assert.deepEqual(r.choices[0]!.studyflow, { course: "C", blockId: "c" });
	});
	it("no likely choice when nothing belongs to this course; done blocks and lectures are not offered", () => {
		const r = attachChoices({ blocks: [blk({ id: "a", folder: "x" }), blk({ id: "d", done: true }), blk({ id: "l", kind: "lecture" })], work: [] }, "cg");
		assert.equal(r.likely, null);
		assert.equal(r.choices.length, 1);
		assert.deepEqual(attachChoices(null), { choices: [], likely: null });
	});
});

describe("switching the timer to other work", () => {
	const t = (o: object) => ({ target: { label: "Old", studyflow: { taskId: "t1" } }, since: now - 25 * M, banked: 5 * M, day: "2026-11-05", ...o }) as never;
	it("credits the running timer's minutes (banked plus running)", () => {
		assert.equal(creditOnSwitch(t({}), now), 30);
	});
	it("credits a paused timer's banked minutes", () => {
		assert.equal(creditOnSwitch(t({ since: null }), now), 5);
	});
	it("credits nothing under a minute, from another day, or implausibly long", () => {
		assert.equal(creditOnSwitch(t({ since: now - 10_000, banked: 0 }), now), null);
		assert.equal(creditOnSwitch(t({ day: "2026-11-04" }), now), null);
		assert.equal(creditOnSwitch(t({ target: { label: "x" }, banked: 13 * 3_600_000 }), now), null);
	});
	it("a timer for the same work is not switched", () => {
		assert.equal(sameTarget({ label: "a", studyflow: { taskId: "t1" } }, { label: "b", studyflow: { taskId: "t1" } }), true);
		assert.equal(sameTarget({ label: "a", studyflow: { taskId: "t1" } }, { label: "a", studyflow: { taskId: "t2" } }), false);
		assert.equal(sameTarget({ label: "a" }, { label: "a" }), true);
		assert.equal(sameTarget({ label: "a" }, { label: "a", studyflow: { taskId: "t" } }), false);
	});
});
