/**
 * D02: before and after an anchor. The same lecture, in each relation to now: ahead (and attended, or not), just
 * attended, missed. The relation is an input to the selector, not a session type. Pure core, plus the attended tap
 * through the real ledger. Faux data only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-anchor-rel-"));

const r = await import("../src/core/anchor-relations.ts");
const att = await import("../src/server/anchor-attendance.ts");
const { skillRecord } = await import("../src/store/learner.ts");
const { observationLog } = await import("../src/store/observe.ts");

const NOW = new Date(2026, 10, 5, 10);
const day = (n: number) => {
	const d = new Date(2026, 10, 5 + n);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const UNITS = [
	{ id: "m2.k1", statement: "can name the parts of a buffer", plannedMin: 10, held: false },
	{ id: "m2.k2", statement: "can lay out three corners in memory", plannedMin: 15, held: false },
	{ id: "m1.k1", statement: "can index an array", plannedMin: 5, held: true },
];
const lecture = (date: string, extra: object = {}) => ({ unit: "L6", kind: "lecture" as const, title: "Lecture 6: Buffers", date, ...extra });

describe("the relation of an anchor to now", () => {
	it("ahead: the date has not passed", () => assert.equal(r.relationOf(lecture(day(2)), NOW).relation, "ahead"));
	it("today still counts as ahead", () => assert.equal(r.relationOf(lecture(day(0)), NOW).relation, "ahead"));
	it("missed: the date passed and no attended tap", () => assert.equal(r.relationOf(lecture(day(-1)), NOW).relation, "missed"));
	it("attended: the tap, whenever the date", () => {
		assert.equal(r.relationOf(lecture(day(-1)), NOW, { attendedAt: NOW.toISOString() }).relation, "attended");
		assert.equal(r.relationOf(lecture(day(0)), NOW, { attendedAt: NOW.toISOString() }).relation, "attended");
	});
	it("they will attend by an attend policy, or because the session is mandatory; a self-taught course does not", () => {
		assert.equal(r.relationOf(lecture(day(2)), NOW, { policy: "attend" }).willAttend, true);
		assert.equal(r.relationOf(lecture(day(2), { mandatory: true }), NOW, { policy: "self" }).willAttend, true);
		assert.equal(r.relationOf(lecture(day(2)), NOW, { policy: "self" }).willAttend, false);
		assert.equal(r.relationOf(lecture(day(2)), NOW).willAttend, false);
	});
});

describe("for the same lecture", () => {
	it("before, and they will attend: prepare moves of 10-20 minutes (pretest and predict, listen for)", () => {
		const moves = r.anchorMoves({ anchor: lecture(day(2)), now: NOW, units: UNITS, policy: "attend" });
		assert.equal(moves.length, 1);
		const m = moves[0]!;
		assert.deepEqual({ kind: m.kind, method: m.method, prepare: m.prepare }, { kind: "learn", method: "pretest-predict", prepare: true });
		assert.ok(m.minutes >= 10 && m.minutes <= 20, String(m.minutes));
		assert.deepEqual(m.units, ["m2.k1", "m2.k2"], "units already held are not prepared");
		assert.deepEqual(m.listenFor, ["name the parts of a buffer", "lay out three corners in memory"]);
		assert.match(m.why, /Lecture 6/);
	});
	it("before, and they will not attend: no prepare moves", () => {
		assert.deepEqual(r.anchorMoves({ anchor: lecture(day(2)), now: NOW, units: UNITS, policy: "self" }), []);
	});
	it("a short session is never longer than the minutes it has", () => {
		const m = r.anchorMoves({ anchor: lecture(day(2)), now: NOW, units: UNITS, policy: "attend", minutes: 7 })[0]!;
		assert.equal(m.minutes, 7);
	});
	it("after attending: a recall-first retain within 48 hours (free recall, then the gaps)", () => {
		const at = new Date(2026, 10, 5, 8).toISOString();
		const moves = r.anchorMoves({ anchor: lecture(day(0)), now: NOW, units: UNITS, attendedAt: at });
		assert.equal(moves.length, 1);
		const m = moves[0]!;
		assert.deepEqual({ kind: m.kind, method: m.method, recallFirst: m.recallFirst }, { kind: "retain", method: "free-recall-then-gaps", recallFirst: true });
		assert.equal(m.by, new Date(new Date(at).getTime() + 48 * 3_600_000).toISOString());
		assert.deepEqual(m.units, ["m2.k1", "m2.k2", "m1.k1"], "everything the lecture covered is recalled, held or not");
	});
	it("after attending, 49 hours later: the special move is over and ordinary retention takes it", () => {
		const at = new Date(2026, 10, 3, 8).toISOString();
		assert.deepEqual(r.anchorMoves({ anchor: lecture(day(-2)), now: NOW, units: UNITS, attendedAt: at }), []);
	});
	it("when missed: learn moves, not-held units only, due before the next anchor that builds on it", () => {
		const moves = r.anchorMoves({ anchor: lecture(day(-1)), now: NOW, units: UNITS, next: { date: day(2), title: "Lab 3" } });
		assert.equal(moves.length, 1);
		const m = moves[0]!;
		assert.deepEqual({ kind: m.kind, units: m.units, minutes: m.minutes, dueBy: m.dueBy }, { kind: "learn", units: ["m2.k1", "m2.k2"], minutes: 25, dueBy: day(2) });
		assert.match(m.why, /Lab 3/);
		assert.equal(m.prepare, undefined);
	});
	it("when missed and everything is held: nothing to learn", () => {
		assert.deepEqual(r.anchorMoves({ anchor: lecture(day(-1)), now: NOW, units: UNITS.map((u) => ({ ...u, held: true })) }), []);
	});
	it("works for every kind (rule 31): a lab or a reading is the same relation", () => {
		for (const kind of ["seminar", "lab", "exercise", "block", "reading", "work", "other"] as const) {
			const m = r.anchorMoves({ anchor: lecture(day(2), { kind, mandatory: true }), now: NOW, units: UNITS });
			assert.equal(m.length, 1, kind);
		}
	});
});

describe("an attended tap is kept apart from the evidence: it changes the relation, not the knowledge", () => {
	it("recording it leaves every unit's record and the observation ledger untouched", () => {
		const before = [skillRecord("cg", "m2.k1"), skillRecord("cg", "m2.k2")];
		const lines = observationLog().length;
		att.recordAttended("cg", "L6", NOW);
		assert.deepEqual([skillRecord("cg", "m2.k1"), skillRecord("cg", "m2.k2")], before);
		assert.equal(observationLog().length, lines);
	});
	it("is read back as the relation", () => {
		assert.equal(att.attendedAt("cg", "L6"), NOW.toISOString());
		assert.equal(att.attendedAt("cg", "L7"), undefined);
		assert.equal(att.attendedAt("other", "L6"), undefined);
	});
	it("tapping twice is one tap (the first time stays)", () => {
		att.recordAttended("cg", "L6", new Date(NOW.getTime() + 3_600_000));
		assert.equal(att.attendedAt("cg", "L6"), NOW.toISOString());
	});
});

describe("self-taught courses: past and unmarked is self-study, not missed", () => {
	it("the relation is the same, the word is not 'missed'", () => {
		const r = relationOf(day(-1), "self");
		assert.deepEqual([r.relation, r.selfStudy], ["missed", true]);
		assert.equal(relationOf(day(-1), "attend").selfStudy, false);
		assert.equal(r2(day(-1), { mandatory: true }).selfStudy, false, "a mandatory session is missed in any mode");
		const m = anchorMovesFor(day(-1), "self")[0]!;
		assert.equal(m.kind, "learn");
		assert.doesNotMatch(m.why, /missed/i);
		assert.match(anchorMovesFor(day(-1), "attend")[0]!.why, /missed/i);
	});
});

describe("attendance comes from StudyFlow first", () => {
	const call = (mode: string, owed: string[]) => async (action: string) =>
		action === "get_course_policy" ? { effectiveLectureMode: mode } : { items: owed.map((id) => ({ id, course: "CG", kind: "lecture" })) };
	it("reads the lecture mode and the owed list through the port", async () => {
		const f = await att.studyflowFacts("CG", call("attend", ["e1"]));
		assert.equal(f!.mode, "attend");
		assert.deepEqual([...f!.owed], ["e1"]);
	});
	it("a past session StudyFlow does not list as owed was attended; a listed one was not", async () => {
		const f = (await att.studyflowFacts("CG", call("attend", ["e1"])))!;
		assert.ok(att.relationInputs("cg", { unit: "L9", eventId: "e2", date: day(-1) }, f, NOW).attendedAt);
		assert.equal(att.relationInputs("cg", { unit: "L9", eventId: "e1", date: day(-1) }, f, NOW).attendedAt, undefined);
		assert.equal(att.relationInputs("cg", { unit: "L9", eventId: "e2", date: day(2) }, f, NOW).attendedAt, undefined, "ahead is not attended");
		assert.equal(att.relationInputs("cg", { unit: "L9", eventId: "e1", date: day(-1) }, f, NOW).policy, "attend");
	});
	it("not connected: the study app's own tap is the fallback, and there is no policy", async () => {
		const f = await att.studyflowFacts("CG", async () => { throw new Error("StudyFlow is not connected."); });
		assert.equal(f, null);
		assert.deepEqual(att.relationInputs("cg", { unit: "L7", eventId: "e1", date: day(-1) }, f, NOW), {});
		att.recordAttended("cg", "L7", NOW);
		assert.deepEqual(att.relationInputs("cg", { unit: "L7", eventId: "e1", date: day(-1) }, f, NOW), { attendedAt: NOW.toISOString() });
	});
});

function relationOf(date: string, policy: "attend" | "self") { return r.relationOf(lecture(date), NOW, { policy }); }
function r2(date: string, extra: object) { return r.relationOf(lecture(date, extra), NOW, { policy: "self" }); }
function anchorMovesFor(date: string, policy: "attend" | "self") {
	return r.anchorMoves({ anchor: lecture(date), now: NOW, units: UNITS, policy, next: { date: day(2), title: "Lab 3" } });
}
