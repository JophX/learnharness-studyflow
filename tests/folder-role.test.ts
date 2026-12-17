import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { folderRole, groupFolders, isCalendarLabel } from "../src/core/folder-role.ts";
import { isCourseFolder } from "../src/store/folders.ts";

describe("what a folder is", () => {
	it("a StudyFlow course is a course, with or without a lesson plan here", () => {
		assert.equal(folderRole({ slug: "prestanda", kind: "topic", studyflowCourse: "PRESTANDA", studyflowCode: "PRESTANDA" }), "course");
		assert.equal(folderRole({ slug: "new", kind: "topic", studyflowCourse: "NEWCOURSE" }), "course");
		assert.equal(folderRole({ slug: "planned", kind: "course" }), "course");
	});
	it("a StudyFlow calendar label is not a course", () => {
		assert.equal(isCalendarLabel("· Sleep"), true);
		assert.equal(isCalendarLabel("· SLEEP"), true);
		assert.equal(isCalendarLabel("CG"), false);
		assert.equal(isCalendarLabel("5DV123"), false);
		assert.equal(folderRole({ slug: "sleep", kind: "topic", studyflowCourse: "· SLEEP" }), "calendar");
		assert.equal(isCourseFolder({ kind: "topic", studyflowCourse: "· SLEEP" }), false);
		assert.equal(folderRole({ slug: "sleep", kind: "topic", studyflowCourse: "· SLEEP", studyflowCode: "· Sleep" }), "calendar");
	});
	it("the review bucket and the learner's own folders are neither", () => {
		assert.equal(folderRole({ slug: "mixed-review", kind: "topic" }), "review");
		assert.equal(folderRole({ slug: "zero-hour-bot", kind: "topic" }), "own");
	});
	it("lists group courses first and leave calendar labels out", () => {
		const g = groupFolders([
			{ slug: "sleep", kind: "topic" as const, studyflowCourse: "· SLEEP" },
			{ slug: "cg", kind: "topic" as const, studyflowCode: "CG" },
			{ slug: "mixed-review", kind: "topic" as const },
			{ slug: "zero-hour-bot", kind: "topic" as const },
		]);
		assert.deepEqual(g.courses.map((f) => f.slug), ["cg"]);
		assert.deepEqual(g.own.map((f) => f.slug), ["zero-hour-bot"]);
		assert.deepEqual(g.review.map((f) => f.slug), ["mixed-review"]);
	});
});
