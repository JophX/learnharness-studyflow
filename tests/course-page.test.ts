/**
 * The course page (user, 11 Nov): it never asks the learner what they know, shows the course by its name, says hours the way a
 * person does, and does not list an exam already sat as work to do.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allFacts, courseView, type CourseContext, type CourseFacts } from "../src/core/course-state.ts";
import { shownCourseCode, shownCourseName } from "../src/core/course-name.ts";
import { fmtHours, isSatExam } from "../src/core/when.ts";
import { courseLede, daysTo, ledeText, runwayDays } from "../src/core/course-lede.ts";

const ctx: CourseContext = { slug: "prestanda", title: "PRESTANDA", dateText: "11 Dec", attempt: 3, passed: [], unpassed: ["Written exam", "Assignment: String Hash Tables"], partsTotal: 2, openWork: 0 };

describe("course actions (the view itself: every consumer gets the same)", () => {
	it("never offer the know-check, in any combination of the course's facts", () => {
		let n = 0;
		for (const f of allFacts()) {
			const a = courseView(f, ctx);
			const all = [a.primary, ...a.secondary];
			assert.ok(!all.some((x) => (x.kind as string) === "probe" || /\?probe=/.test(x.href) || /what you (still|already) know|said you know|remember of it/i.test(x.label)), JSON.stringify(f));
			assert.ok(a.primary.label.trim().length > 0);
			assert.ok(new Set(all.map((x) => x.kind)).size === all.length, `one action per kind: ${JSON.stringify(f)}`);
			n++;
		}
		assert.ok(n > 1000);
	});
	it("PRESTANDA (re-exam ahead, nothing known, no plan): set it up first (user, 12 Nov); studying for the re-exam stays beside it", () => {
		const f: CourseFacts = { link: "linked", sfPlan: "parts-with-progress", sitting: "resit-upcoming", history: "failed-before", material: "some", knowledge: "unknown", appPlan: "none", time: "plenty", setup: "idle", walk: "idle" };
		const a = courseView(f, ctx);
		assert.deepEqual(a.primary, { kind: "setup", href: "/course/new?folder=prestanda", label: "Set up this course" });
		assert.deepEqual(a.secondary.map((x) => x.label), ["Study for the re-exam"]);
		assert.equal(courseView({ ...f, appPlan: "built" }, ctx).primary.label, "Study for the re-exam");
		assert.equal(courseView({ ...f, appPlan: "built", link: "none" }, ctx).primary.label, "Start studying");
	});
	it("a lesson plan keeps its own step; a setup waiting for the check is continued on the setup page", () => {
		const f: CourseFacts = { link: "none", sfPlan: "none", sitting: "none", history: "first-time", material: "some", knowledge: "unknown", appPlan: "built", time: "plenty", setup: "idle", walk: "idle" };
		const withLesson = { ...ctx, lesson: { title: "Caches", started: false, first: true } };
		assert.equal(courseView({ ...f, knowledge: "shown" }, withLesson).primary.label, "Start: Caches");
		const waiting = courseView({ ...f, setup: "awaiting-probe" }, ctx);
		assert.deepEqual(waiting.primary, { kind: "progress", href: "/course/new?folder=prestanda", label: "Continue setting up: create the plan" });
	});
});

describe("course name", () => {
	it("the full name when the folder holds one, with the code beside it; else the title", () => {
		assert.equal(shownCourseName({ title: "PRESTANDA", name: "Performance Programming" }), "Performance Programming");
		assert.equal(shownCourseCode({ title: "PRESTANDA", name: "Performance Programming", studyflowCode: "PRESTANDA" }), "PRESTANDA");
		assert.equal(shownCourseName({ title: "CG" }), "CG");
		assert.equal(shownCourseCode({ title: "CG", studyflowCode: "CG" }), undefined);
		assert.equal(shownCourseCode({ title: "AI", name: "ai" }), undefined);
	});
	it("a calendar name's leading mark is not part of the name", () => {
		assert.equal(shownCourseName({ title: "· Sleep" }), "Sleep");
		assert.equal(shownCourseName({ title: "•  Gym - legs" }), "Gym - legs");
		assert.equal(shownCourseName({ title: "·" }), "·");
		assert.equal(shownCourseName({ title: "C++ basics" }), "C++ basics");
	});
});

describe("work left, as a person says it", () => {
	it("hours are rounded: never StudyFlow's raw 44.33", () => {
		assert.equal(fmtHours(44.33), "about 44 h");
		assert.equal(fmtHours(2.4), "about 2.5 h");
		assert.equal(fmtHours(3), "about 3 h");
		assert.equal(fmtHours(0.66), "about 40 min");
		assert.equal(fmtHours(0.01), "about 5 min");
		assert.equal(fmtHours(0), undefined);
		assert.equal(fmtHours(undefined), undefined);
	});
	it("an exam whose day has gone by is not open work; one today or ahead, and any hand-in, still is", () => {
		const now = new Date(2026, 10, 11, 15, 0).getTime();
		assert.equal(isSatExam({ kind: "exam", dueAtMs: new Date(2026, 9, 23, 2, 0).getTime() }, now), true);
		assert.equal(isSatExam({ kind: "exam", dueAtMs: new Date(2026, 10, 11, 8, 0).getTime() }, now), false);
		assert.equal(isSatExam({ kind: "exam", dueAtMs: new Date(2026, 11, 11, 8, 0).getTime() }, now), false);
		assert.equal(isSatExam({ kind: "task", dueAtMs: new Date(2026, 9, 23).getTime() }, now), false);
		assert.equal(isSatExam({ kind: "exam" }, now), false);
	});
});

describe("the sentence under the course name", () => {
	const now = new Date(2026, 10, 11, 15, 30);
	const prep = { flags: { fromSf: true, resit: true, examPrep: true, tight: false } };
	it("PRESTANDA: the re-exam, its day in full, how far off, which attempt", () => {
		const parts = courseLede(prep, { attempt: 3, dateText: "11 Dec" }, "2026-12-11", now);
		assert.equal(ledeText(parts), "Re-exam on Friday 11 December, 30 days from now. Your third attempt.");
		assert.deepEqual(parts.filter((p) => p.strong).map((p) => p.text), ["Friday 11 December"]);
	});
	it("a first exam says no attempt; today and tomorrow are said as such; no sitting, no sentence", () => {
		const first = { flags: { ...prep.flags, resit: false } };
		assert.equal(ledeText(courseLede(first, { attempt: 1 }, "2026-11-12", now)), "Exam on Thursday 12 November, tomorrow.");
		assert.equal(ledeText(courseLede(first, {}, "2026-11-11", now)), "Exam on Wednesday 11 November, today.");
		assert.equal(ledeText(courseLede(first, {}, undefined, now)), "Exam ahead; its date is not in StudyFlow yet.");
		assert.equal(ledeText(courseLede({ flags: { ...prep.flags, examPrep: false } }, {}, "2026-12-11", now)), "");
		assert.equal(ledeText(courseLede({ flags: { ...prep.flags, examPrep: false } }, { awaiting: { what: "Written exam", dateText: "23 Oct", sat: true } }, undefined, now)), "Written exam sat 23 Oct; the result is not in yet.");
	});
	it("the runway has one mark per day from today to the sitting, and is not drawn when it would not help", () => {
		assert.equal(daysTo("2026-12-11", now), 30);
		const r = runwayDays("2026-12-11", now)!;
		assert.equal(r.length, 31);
		assert.deepEqual(r.slice(0, 5).map((d) => d.weekend), [false, false, false, true, true]);
		assert.equal(runwayDays("2026-11-12", now), null);
		assert.equal(runwayDays("2027-06-01", now), null);
		assert.equal(runwayDays(undefined, now), null);
	});
});

describe("names across the app", () => {
	it("a course code is said by the course's name wherever its folder holds one; an unknown code stays as it is", async () => {
		const { courseNamer } = await import("../src/core/course-name.ts");
		const nameOf = courseNamer([{ slug: "mb", title: "MB", name: "Mobile Robotics" }, { slug: "ai", title: "AI" }, { slug: "sleep", title: "· Sleep" }], { MB: "mb", AI: "ai", "· SLEEP": "sleep" });
		assert.equal(nameOf("MB"), "Mobile Robotics");
		assert.equal(nameOf("mb"), "Mobile Robotics");
		assert.equal(nameOf("XYZ", "mb"), "Mobile Robotics");
		assert.equal(nameOf("AI"), "AI");
		assert.equal(nameOf("· Sleep"), "Sleep");
		assert.equal(nameOf("General"), "General");
	});
	it("Today's pick says the course by name and rounds the hours; an exam already sat is not the thing to carry on with", async () => {
		const { pickContinue } = await import("../components/today-continue.ts");
		const now = new Date(2026, 10, 11, 15, 0).getTime();
		const folders = [{ slug: "mb", title: "MB", name: "Mobile Robotics", kind: "topic", lessons: [], done: 0 }] as never;
		const data = { courseFolders: { MB: "mb" }, blocks: [], exams: [], work: [
			{ taskId: "x", course: "MB", title: "Old exam", kind: "exam", daysLeft: 0.1, dueAtMs: new Date(2026, 9, 23).getTime(), remainingHours: 44.33, folder: "mb" },
			{ taskId: "a", course: "MB", title: "Assignment 2", daysLeft: 2, dueAtMs: new Date(2026, 10, 13, 17).getTime(), remainingHours: 14.75, folder: "mb" },
		] } as never;
		const c = pickContinue(data, folders, now)!;
		assert.equal(c.title, "Assignment 2");
		assert.match(c.why, /^Mobile Robotics · /);
		assert.match(c.why, /about 15 h to do$/);
	});
	it("the setup link beside the main step is in plain words, and a bare lowercase file name gets a capital", async () => {
		const f: CourseFacts = { link: "linked", sfPlan: "parts", sitting: "first-upcoming", history: "first-time", material: "some", knowledge: "unknown", appPlan: "none", time: "plenty", setup: "idle", walk: "idle" };
		for (const facts of allFacts()) {
			const a = courseView(facts, ctx);
			for (const x of [a.primary, ...a.secondary]) assert.doesNotMatch(x.label, /^Adding to /, JSON.stringify(facts));
		}
		assert.equal(courseView(f, { ...ctx, title: "MB" }).primary.label, "Set up this course");
		const { readableDocTitle } = await import("../src/core/doc-title.ts");
		assert.equal(readableDocTitle("compendium"), "Compendium");
		assert.equal(readableDocTitle("Compendia/notes"), "Compendia/Notes");
		assert.equal(readableDocTitle("iPhone"), "iPhone");
		assert.equal(readableDocTitle("l00-opengl-intro-slides"), "L00 opengl intro slides");
	});
});
