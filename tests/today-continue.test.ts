import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pickContinue, pickCourseNext } from "../components/today-continue.ts";

const now = new Date(2026, 10, 5, 12).getTime();
const H = 3_600_000;
const blk = (o: Record<string, unknown>) => ({ id: "b", title: "Lecture notes", course: "CG", startMs: now + H, endMs: now + 2 * H, durationMin: 60, kind: "study", isPast: false, isActive: false, folder: "cg", ...o });
const sf = (o: Record<string, unknown>) => ({ connected: true, ok: true, blocks: [], work: [], exams: [], courses: ["CG"], courseFolders: { CG: "cg" }, outbox: 0, execUrl: null, pending: [], ...o }) as never;
const folder = (o: Record<string, unknown>) => ({ slug: "perf", title: "Performance", kind: "course", lessons: [{ id: "l1", title: "Caches" }], done: 0, next: "l1", ...o }) as never;

describe("Today's one-tap continue", () => {
	it("the block on now wins over a later one, and it is tied to its StudyFlow block", () => {
		const c = pickContinue(sf({ blocks: [blk({ id: "later" }), blk({ id: "now", isActive: true, startMs: now - H })] }), [], now)!;
		assert.equal(c.target.studyflow?.blockId, "now");
		assert.equal(c.target.folder, "cg");
		assert.equal(c.to, "/folder/cg");
		assert.match(c.why, /on now/);
		assert.doesNotMatch(c.why, /[AP]M/i, "24-hour like the rest of the app");
	});
	it("else the next planned block, skipping done ones and lectures", () => {
		const c = pickContinue(sf({ blocks: [blk({ id: "done", done: true }), blk({ id: "lec", kind: "lecture" }), blk({ id: "b2", startMs: now + 3 * H }), blk({ id: "b1" })] }), [], now)!;
		assert.equal(c.target.studyflow?.blockId, "b1");
	});
	it("else the open work due soonest; a document opens the document", () => {
		const c = pickContinue(sf({ work: [{ taskId: "a", course: "CG", title: "Far", daysLeft: 9 }, { taskId: "b", course: "CG", title: "Soon", daysLeft: 2, doc: { id: "d1", title: "Spec" } }] }), [], now)!;
		assert.equal(c.target.studyflow?.taskId, "b");
		assert.equal(c.to, "/doc/d1");
		assert.equal(c.hasDoc, true);
	});
	it("a missed block comes after upcoming work", () => {
		const c = pickContinue(sf({ blocks: [blk({ id: "m", isPast: true, startMs: now - 3 * H })], work: [{ taskId: "w", course: "CG", title: "W", daysLeft: 5 }] }), [], now)!;
		assert.equal(c.target.studyflow?.taskId, "w");
	});
	it("without StudyFlow: the course with the nearest exam that has a next lesson", () => {
		const c = pickContinue(null, [folder({ slug: "a", title: "A", examDate: "2026-12-20" }), folder({ slug: "b", title: "B", examDate: "2026-11-12" }), folder({ slug: "c", title: "C", next: undefined })], now)!;
		assert.equal(c.target.folder, "b");
		assert.match(c.why, /exam in 7 d/);
		assert.equal(c.target.studyflow, undefined);
	});
	it("nothing to offer gives null; a block with nowhere to open is skipped", () => {
		assert.equal(pickContinue(null, [], now), null);
		assert.equal(pickContinue(sf({ blocks: [blk({ folder: undefined, course: "ZZ" })], courseFolders: {} }), [], now), null);
	});
});

describe("a course page's own next thing", () => {
	const cg = folder({ slug: "cg", title: "Computer Graphics", studyflowCode: "CG" });
	it("today's planned task leads: Continue: <task>", () => {
		const n = pickCourseNext(sf({ blocks: [blk({ title: "OpenGL 4.5 pipeline and GLFW", kind: "study" })] }), cg, now)!;
		assert.equal(n.label, "Continue: OpenGL 4.5 pipeline and GLFW");
		assert.match(n.detail, /planned/i);
	});
	it("else the nearest deadline, worded as work", () => {
		const n = pickCourseNext(sf({ work: [{ taskId: "a", course: "CG", title: "Assignment 2 – Scientific papers", daysLeft: 1, kind: "assignment" }] }), cg, now)!;
		assert.match(n.label, /^Work on Assignment 2/);
		assert.match(n.detail, /tomorrow/);
	});
	it("other courses' plans do not lead here; nothing planned gives null", () => {
		assert.equal(pickCourseNext(sf({ blocks: [blk({ folder: "other", course: "OT" })], courseFolders: { OT: "other" } }), cg, now), null);
		assert.equal(pickCourseNext(sf({}), cg, now), null);
	});
});
