import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { folderAliases, itemBelongsToFolder, itemsOfFolder, studyflowCodeOf } from "../src/core/studyflow-tie.ts";
import { blockClock, withClock, workClock } from "../src/core/studyflow-clock.ts";

// The real shapes (data/courses/mb.json, GET /api/studyflow, 12 Nov 2026).
const mb = { slug: "mb", title: "MR", name: "Mobile Robotics", studyflowCourse: "MR", studyflowCode: "MB" };
const cg = { slug: "cg", title: "CG", name: "Computer Graphics", studyflowCourse: "CG", studyflowCode: "CG" };
const courseFolders = { MB: "mb", CG: "cg", AI: "ai" };
const work = [
	{ taskId: "t1", course: "MB", title: "Assignment 2- Scientific papers", folder: "mb" },
	{ taskId: "t2", course: "CG", title: "Project - Part 1", folder: "cg" },
	{ taskId: "t3", course: "MB", title: "Assignment 1", folder: "mb" },
];

describe("StudyFlow items of a folder", () => {
	it("MB items belong to the folder StudyFlow calls MR here", () => {
		assert.deepEqual(itemsOfFolder(work, mb, courseFolders).map((w) => w.taskId), ["t1", "t3"]);
		assert.equal(studyflowCodeOf(mb), "MB");
	});
	it("matches by code when the item has no folder stamp, however the folder was tied", () => {
		const bare = { course: "MB" };
		assert.ok(itemBelongsToFolder(bare, mb));
		assert.ok(itemBelongsToFolder(bare, { slug: "x", title: "Robots", studyflowCourse: "MB" }));
		assert.ok(itemBelongsToFolder(bare, { slug: "mb", title: "MR" }, courseFolders));
		assert.ok(itemBelongsToFolder({ course: "mr" }, mb), "the calendar name is an alias");
		assert.ok(!itemBelongsToFolder(bare, cg, courseFolders));
	});
	it("the code comes from the course map when the folder carries no tie", () => {
		assert.equal(studyflowCodeOf({ slug: "mb", title: "Mobile Robotics" }, courseFolders), "MB");
		assert.equal(studyflowCodeOf({ slug: "zz", title: "Nothing" }, courseFolders), undefined);
	});
	it("a folder stamp from the server wins over labels", () => {
		assert.ok(!itemBelongsToFolder({ course: "MB", folder: "other" }, mb, courseFolders));
	});
	it("aliases hold code, calendar name, title and full name", () => {
		assert.deepEqual([...folderAliases(mb)].sort(), ["MB", "MOBILE ROBOTICS", "MR"]);
	});
});

describe("StudyFlow time-derived state follows the clock", () => {
	const block = (startMs: number, endMs: number) => ({ id: "b", startMs, endMs, isPast: false, isActive: false });
	const at = (h: number, m = 0) => new Date(2026, 10, 12, h, m).getTime();
	it("a block is upcoming, active, then past as time passes, from a read that never changed", () => {
		const b = block(at(8), at(9, 50));
		assert.deepEqual([blockClock(b, at(7)).isPast, blockClock(b, at(7)).isActive], [false, false]);
		assert.deepEqual([blockClock(b, at(9)).isPast, blockClock(b, at(9)).isActive], [false, true]);
		assert.deepEqual([blockClock(b, at(11, 38)).isPast, blockClock(b, at(11, 38)).isActive], [true, false]);
	});
	it("a flag stored as past is corrected too when the clock is before the block", () => {
		assert.equal(blockClock({ ...block(at(13), at(14)), isPast: true }, at(9)).isPast, false);
	});
	it("daysLeft is recomputed from the due time", () => {
		const w = { daysLeft: 1.4, dueAtMs: at(17) + 86_400_000 };
		assert.equal(workClock(w, at(17)).daysLeft, 1);
		assert.equal(workClock(w, at(17) + 86_400_000 / 2).daysLeft, 0.5);
		assert.equal(workClock({ daysLeft: 3 }, at(9)).daysLeft, 3, "no due time: StudyFlow's figure stands");
	});
	it("withClock leaves the cached read untouched", () => {
		const read = { blocks: [block(at(8), at(9))], work: [] as { daysLeft?: number }[] };
		const out = withClock(read, at(12));
		assert.equal(out.blocks[0]!.isPast, true);
		assert.equal(read.blocks[0]!.isPast, false);
	});
});
