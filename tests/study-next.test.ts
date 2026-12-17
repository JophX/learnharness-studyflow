/** Study next comes from what StudyFlow has coming up and what is missing underneath; Today's progress and bridges follow the same rules. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { comingFrom, studyNextFor, type NextConcept } from "../src/core/study-next.ts";
import { movedToday, movedText, dueText } from "../src/core/moved-today.ts";
import { courseBridges, todayBridges, type BridgeConcept } from "../src/core/link-trust.ts";

const titleOf = (f: string) => ({ cg: "CG", mb: "MB" })[f] ?? f;
const c = (name: string, folders: string[], o: Partial<NextConcept> = {}): NextConcept => ({ name, folders, state: "planned", docs: 3, links: [], ...o });
const needs = (other: string, o: object = {}) => ({ other, role: "needs", source: "claude", ...o });

describe("study next", () => {
	it("comes from today's items and says why", () => {
		const now = Date.now();
		const coming = comingFrom({
			blocks: [
				{ title: "CG · Föreläsning", kind: "lecture", startMs: now + 1, folder: "cg" },
				{ title: "MB · Laboration", kind: "lecture", startMs: now + 2, folder: "mb" },
				{ title: "Deep Work", kind: "study", startMs: now + 3, folder: "mb", taskId: "t1" },
				{ title: "old", kind: "lecture", startMs: now - 5, folder: "cg", isPast: true },
			],
			work: [{ taskId: "t1", title: "Assignment 2 ROS nodes", kind: "assignment", daysLeft: 7, folder: "mb" }, { taskId: "t2", title: "Exam", kind: "exam", daysLeft: 20, folder: "cg" }],
		});
		assert.deepEqual(coming.map((x) => [x.course, x.kind]), [["cg", "lecture"], ["mb", "lab"], ["mb", "work"], ["cg", "exam"]]);
		const concepts = [
			c("rasterizer", ["cg"], { links: [needs("vertex")] }), c("vertex", ["cg"], { state: "shaky" }), c("blend", ["cg"]),
			c("ros node", ["mb"]), c("cost function", ["mb"]),
		];
		const next = studyNextFor({ coming, concepts, titleOf });
		const by = Object.fromEntries(next.map((n) => [n.name, n.reasons.join(" | ")]));
		// A named idea first (the work block says "ros nodes"), with the plain reason.
		assert.match(by["ros node"]!, /For Assignment 2 ROS nodes/);
		// The lecture: the prerequisite is chosen over the idea that needs it, and it says so.
		assert.match(by["vertex"]!, /Before today's CG lecture.*shaky/);
		assert.ok(!("rasterizer" in by));
		assert.match(by["cost function"]!, /Before today's MB lab/);
	});

	it("never leads with a generic word and falls back to specific unheld ideas", () => {
		const concepts = [c("array", ["cg"], { docs: 40 }), c("array access", ["cg"]), c("tessellation", ["cg"], { docs: 2 })];
		const next = studyNextFor({ coming: [{ course: "cg", kind: "lecture", title: "CG" }], concepts, titleOf });
		assert.deepEqual(next.map((n) => n.name), ["array access"]);
		assert.ok(!next.some((n) => n.name === "array"));
	});

	it("skips what is held, honours only verified needs, and counts what builds on it", () => {
		const concepts = [
			c("alpha", ["cg"], { state: "solid" }),
			c("beta", ["cg"], { links: [needs("alpha"), needs("gamma", { evidence: "suggested" })] }),
			c("gamma", ["cg"]), c("delta", ["cg"], { links: [needs("beta")] }), c("eps", ["cg"], { links: [needs("beta")] }),
		];
		const next = studyNextFor({ coming: [{ course: "cg", kind: "assignment", title: "Project", daysLeft: 5 }], concepts, titleOf });
		assert.equal(next[0]!.name, "beta");
		assert.match(next[0]!.reasons.join(" | "), /^Core idea of CG \|.*2 ideas in CG build on it/);
	});

	it("uses the agenda's moves for a course first", () => {
		const concepts = [c("zeta", ["cg"], { docs: 9 }), c("eta", ["cg"], { docs: 1 })];
		const next = studyNextFor({ coming: [{ course: "cg", kind: "lecture", title: "x" }], concepts, titleOf, moves: { cg: [{ name: "eta", why: "weak, and the exam needs it" }] } });
		assert.equal(next[0]!.name, "eta");
		assert.ok(next[0]!.reasons.includes("weak, and the exam needs it"));
	});
});

describe("progress today", () => {
	it("counts ideas checked and strengthened today, not minutes", () => {
		const now = new Date(2026, 10, 6, 15);
		const t = (u: string, role = "primary") => ({ folder: "cg", unit: u, role });
		const m = movedToday([
			{ at: new Date(2026, 10, 6, 9).toISOString(), correct: true, targets: [t("a"), t("b", "link")] },
			{ at: new Date(2026, 10, 6, 10).toISOString(), correct: false, targets: [t("c")] },
			{ at: new Date(2026, 10, 6, 11).toISOString(), correct: true, hinted: true, targets: [t("d")] },
			{ at: new Date(2026, 10, 5, 11).toISOString(), correct: true, targets: [t("e")] },
		], now);
		assert.deepEqual(m, { checked: 3, strengthened: 1 });
		assert.equal(movedText(m), "3 ideas checked today, 1 stronger");
		assert.equal(movedText({ checked: 0, strengthened: 0 }), "");
		assert.equal(movedText(null), "", "nothing is claimed before the answer is in");
		assert.equal(dueText(null), "Checking what is fading...");
		assert.equal(dueText(0), "Nothing is fading right now");
		assert.equal(dueText(1), "1 concept to review");
	});
});

describe("bridges", () => {
	const b = (name: string, folders: string[], o: Partial<BridgeConcept> = {}): BridgeConcept => ({ name, state: "planned", folders, docs: [1, 2, 3], links: [], ...o });
	const t = (f: string) => f.toUpperCase();
	it("a shared word counts only when its meaning is judged the same, it is not generic, and it is not solid", () => {
		const cs = [
			b("average speed", ["cg", "mb"], { sameMeaning: true }),
			b("unjudged term", ["cg", "mb"]),
			b("array", ["cg", "mb"], { sameMeaning: true }), b("array access", ["cg"]),
			b("held thing", ["cg", "mb"], { sameMeaning: true, state: "solid" }),
		];
		assert.deepEqual(todayBridges(cs, t).map((x) => x.name), ["average speed"]);
		assert.deepEqual(courseBridges(cs, "cg", t).flatMap((x) => x.pairs), ["average speed"]);
	});
	it("a split homonym is two concepts and bridges nothing by name; a vouched link still does", () => {
		const cs = [b("vector (cg)", ["cg"]), b("vector (mb)", ["mb"]), b("pose", ["mb"]), b("transform", ["cg"], { links: [{ other: "pose", role: "same-as", source: "claude" }] })];
		const got = todayBridges(cs, t);
		assert.deepEqual(got.map((x) => x.name), ["transform"]);
		assert.deepEqual(got[0]!.courses.sort(), ["CG", "MB"]);
	});
});

describe("study next: a reason is only given when it is true", () => {
	it("does not attach a deadline to an idea the deadline is not about", () => {
		const concepts = [{ name: "pure pursuit", state: "planned" as const, folders: ["mb"], links: [], docs: 3 }];
		const next = studyNextFor({ coming: [{ course: "mb", kind: "assignment", title: "Assignment 2- Scientific papers", daysLeft: 1.4 }], concepts, titleOf: () => "MR" });
		assert.equal(next[0]!.name, "pure pursuit");
		assert.ok(!/Assignment 2|due/.test(next[0]!.reasons.join(" | ")), next[0]!.reasons.join(" | "));
		assert.equal(next[0]!.reasons[0], "Core idea of MR");
	});
	it("keeps the deadline when the item names the idea", () => {
		const concepts = [{ name: "paper selection", state: "planned" as const, folders: ["mb"], links: [], docs: 3 }];
		const next = studyNextFor({ coming: [{ course: "mb", kind: "assignment", title: "Assignment 2: paper selection", daysLeft: 1.4 }], concepts, titleOf: () => "MR" });
		assert.match(next[0]!.reasons[0]!, /due tomorrow/);
	});
});
