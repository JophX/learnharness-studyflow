/** Missing course material: one short ask in the companion, once per gap, for any course with an exam ahead. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companionContext, materialGap, type CompanionCourse, type CompanionInput } from "../src/core/companion.ts";
import { recentTalk } from "../src/server/companion.ts";
import { markMaterialAsked, materialAsked } from "../src/store/material-asks.ts";

const now = new Date(2026, 10, 10, 10, 0);
const course = (over: Partial<CompanionCourse>): CompanionCourse => ({ slug: "c", title: "Course", lessonsDone: 0, lessonsTotal: 0, shaky: [], fading: [], examDate: "2026-12-12", docCount: 5, oldExams: 1, ...over });
const input = (courses: CompanionCourse[], asked: string[] = []): CompanionInput => ({ now, connected: true, stale: false, blocks: [], work: [], studied: [], courses, recent: [], materialAsked: asked });

describe("material gap", () => {
	it("names a course with an exam ahead and an empty folder, one document, or no old exams", () => {
		assert.match(materialGap([course({ docCount: 0, oldExams: 0 })], [], now)!.missing, /empty/);
		assert.match(materialGap([course({ docCount: 1, oldExams: 0 })], [], now)!.missing, /only one document/);
		assert.match(materialGap([course({ docCount: 9, oldExams: 0 })], [], now)!.missing, /no old exams/);
	});
	it("says nothing for a course that is covered, has no exam, or whose exam has passed", () => {
		assert.equal(materialGap([course({})], [], now), null);
		assert.equal(materialGap([course({ examDate: undefined, docCount: 0 })], [], now), null);
		assert.equal(materialGap([course({ examDate: "2026-11-01", docCount: 0 })], [], now), null);
		assert.equal(materialGap([course({ docCount: undefined })], [], now), null);
	});
	it("takes the soonest exam first, and never a gap already asked", () => {
		const a = course({ slug: "a", title: "A", docCount: 0, examDate: "2027-01-20" });
		const b = course({ slug: "b", title: "B", docCount: 1, oldExams: 0, examDate: "2026-12-01" });
		assert.equal(materialGap([a, b], [], now)!.slug, "b");
		assert.equal(materialGap([a, b], ["b:one"], now)!.slug, "a");
		assert.equal(materialGap([a, b], ["b:one", "a:none"], now), null);
	});
	it("reaches the context as one short instruction with the way to add files, and only until asked", () => {
		const c = course({ docCount: 1, oldExams: 0 });
		const text = companionContext(input([c]));
		assert.match(text, /Something missing, to say once/);
		assert.match(text, /only one document/);
		assert.match(text, /Add files/);
		assert.doesNotMatch(companionContext(input([c], ["c:one"])), /Something missing/);
	});
});

describe("material gap follows the conversation (11 Nov 2026, P3)", () => {
	const soon = course({ slug: "a", title: "Algorithms", docCount: 9, oldExams: 0, examDate: "2026-11-20" });
	const pp = course({ slug: "pp", title: "Performance Programming", code: "PP1", docCount: 1, oldExams: 0, examDate: "2026-12-20" });
	it("offers the course the learner names, not the soonest, and asks now when they talk about its exam", () => {
		assert.equal(materialGap([soon, pp], [], now)!.slug, "a");
		const g = materialGap([soon, pp], [], now, "when is my performance programming exam? I feel like I know nothing")!;
		assert.equal(g.slug, "pp");
		assert.equal(g.asking, true);
		assert.match(companionContext({ ...input([soon, pp]), talk: "when is my performance programming exam?" }), /ask now[\s\S]*old exams[\s\S]*kind course/);
	});
	it("a course named without its exam is offered but not asked now", () => {
		const g = materialGap([soon, pp], [], now, "let's study performance programming")!;
		assert.equal(g.slug, "pp");
		assert.notEqual(g.asking, true);
		assert.match(companionContext({ ...input([soon, pp]), talk: "performance programming" }), /If it fits/);
	});
	it("reads the learner's last messages from a thread", () => {
		const t = [{ role: "user", content: "hi" }, { role: "assistant", content: [{ type: "text", text: "hello" }] }, { role: "user", content: [{ type: "text", text: "exam?" }] }];
		assert.equal(recentTalk(t, "user", 2), "exam? hi");
		assert.equal(recentTalk(t, "assistant", 1), "hello");
	});
});

describe("material asks are remembered", () => {
	it("each key is stored once", () => {
		const before = materialAsked();
		markMaterialAsked("zz-test:none");
		markMaterialAsked("zz-test:none");
		assert.equal(materialAsked().filter((k) => k === "zz-test:none").length, 1);
		assert.equal(materialAsked().length, before.length + (before.includes("zz-test:none") ? 0 : 1));
	});
});
