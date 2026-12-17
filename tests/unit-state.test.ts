/**
 * U03: the unit state, pure. Fixtures computed by hand.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Evidence } from "../src/core/bkt.ts";
import { FIRST_GOOD_STABILITY_DAYS, conceptStateFromUnits, issuesWithStatus, unitState, type UnitRecord } from "../src/core/unit-state.ts";

const T0 = Date.UTC(2026, 9, 1, 12);
const day = (n: number) => new Date(T0 + n * 86_400_000).toISOString();
const ev = (item: string, at: number, o: Partial<Evidence> = {}): Evidence => ({ at: day(at), item, correct: true, hinted: false, source: "teacher", kind: "free", weight: 1, ...o });
const rec = (o: Partial<UnitRecord> & { evidence: Evidence[] }): UnitRecord => ({ p: 0.5, lastAt: o.evidence.at(-1)?.at ?? day(0), ...o });

describe("unitState numbers", () => {
	it("p 0.5 with S 10 days last reviewed 10 days ago: R = 1/(1 + 10/90) = 0.9, can 0.45, entropy 0.9928 bits", () => {
		const s = unitState(rec({ p: 0.5, evidence: [ev("a", 0)], mem: { card: { stability: 10, lastReviewAt: day(0) } } }), null, day(10));
		assert.ok(Math.abs(s.R - 0.9) < 1e-12);
		assert.ok(Math.abs(s.can - 0.45) < 1e-12);
		// -(0.45 log2 0.45 + 0.55 log2 0.55) = 0.518401 + 0.474373
		assert.ok(Math.abs(s.uncertainty - 0.992774) < 1e-5, String(s.uncertainty));
		assert.equal(s.S, 10);
	});
	it("with no card, S is first-Good stability from the last right unhelped answer", () => {
		const s = unitState(rec({ p: 0.8, evidence: [ev("a", 0), ev("b", 2, { correct: false })] }), null, day(6));
		assert.equal(s.S, FIRST_GOOD_STABILITY_DAYS);
		assert.equal(s.holdFrom, day(0));
		const R = 1 / (1 + 6 / (9 * FIRST_GOOD_STABILITY_DAYS));
		assert.ok(Math.abs(s.R - R) < 1e-12);
	});
	it("no right answer yet: R is 1 and the entropy is that of p", () => {
		const s = unitState(rec({ p: 0.5, evidence: [ev("a", 0, { correct: false })] }), null, day(30));
		assert.equal(s.R, 1);
		assert.equal(s.uncertainty, 1);
	});
});

describe("level and target depth", () => {
	it("is the highest level shown unhelped, from the row's level or else the item kind", () => {
		const s = unitState(rec({ evidence: [ev("a", 0, { kind: "choice" }), ev("b", 0, { kind: "number" }), ev("c", 0, { level: "connect", hinted: true }), ev("d", 0, { level: "transfer", correct: false })] }), null, day(1));
		assert.equal(s.level, "apply", "a hinted connect and a wrong transfer do not count");
		const s2 = unitState(rec({ evidence: [ev("a", 0, { level: "explain" })] }), null, day(1));
		assert.equal(s2.level, "explain");
	});
	it("a level counts while R >= 0.7: with S 4 it is gone after 0.7 recall, 14.1 days", () => {
		const r = rec({ evidence: [ev("a", 0, { level: "explain" })], mem: { card: { stability: 4, lastReviewAt: day(0) } } });
		assert.equal(unitState(r, null, day(10)).level, "explain");
		// R = 0.7 at t = 9 * 4 * (1/0.7 - 1) = 15.43 days
		assert.equal(unitState(r, null, day(16)).level, undefined);
	});
	it("the plan's depth is the target: survey recall, working apply, deep explain", () => {
		const plan: any = { modules: [{ skills: [{ id: "s1", depth: "working" }, { id: "s2", depth: "deep" }] }] };
		assert.equal(unitState(rec({ unit: "s1", evidence: [] }), plan, day(0)).targetDepth, "apply");
		assert.equal(unitState(rec({ unit: "s2", evidence: [] }), plan, day(0)).targetDepth, "explain");
		assert.equal(unitState(rec({ unit: "x", evidence: [] }), plan, day(0)).targetDepth, undefined);
	});
});

describe("issue status", () => {
	const issue = { kind: "misconception" as const, text: "rows commute" };
	it("one item is suspected; the same issue on a second item is confirmed", () => {
		assert.equal(issuesWithStatus([ev("q1", 0, { correct: false, issue })])[0]!.status, "suspected");
		const two = issuesWithStatus([ev("q1", 0, { correct: false, issue }), ev("q2", 1, { correct: false, issue: { ...issue, text: "Rows  commute" } })]);
		assert.equal(two.length, 1);
		assert.equal(two[0]!.status, "confirmed");
	});
	it("one item whose wrong option encodes it (a choice) is confirmed at once", () => {
		assert.equal(issuesWithStatus([ev("q1", 0, { correct: false, kind: "choice", issue })])[0]!.status, "confirmed");
	});
	it("a right unhelped answer on another item repairs it; a hinted one or the same item does not", () => {
		const wrong = ev("q1", 0, { correct: false, issue });
		assert.equal(issuesWithStatus([wrong, ev("q1", 1)])[0]!.status, "suspected");
		assert.equal(issuesWithStatus([wrong, ev("q2", 1, { hinted: true })])[0]!.status, "suspected");
		assert.equal(issuesWithStatus([wrong, ev("q2", 1)])[0]!.status, "repaired");
	});
	it("a repaired issue seen again is regressed", () => {
		const out = issuesWithStatus([ev("q1", 0, { correct: false, issue }), ev("q2", 1), ev("q3", 2, { correct: false, issue })]);
		assert.equal(out[0]!.status, "regressed");
		assert.equal(issuesWithStatus([...[ev("q1", 0, { correct: false, issue }), ev("q2", 1), ev("q3", 2, { correct: false, issue })], ev("q4", 3)])[0]!.status, "repaired");
	});
});

describe("a concept from its units", () => {
	const state = (o: Partial<UnitRecord> & { evidence: Evidence[] }) => unitState(rec(o), null, day(1));
	const solidUnit = state({ p: 0.97, state: "mastered", evidence: [ev("a", 0), ev("b", 0)], mem: { card: { stability: 30, lastReviewAt: day(0) } } });
	const shakyUnit = state({ p: 0.3, evidence: [ev("a", 0, { correct: false, kind: "choice", issue: { kind: "misconception", text: "x" } })] });
	it("none: planned; some evidence: learning; all mastered with 21-day stability: solid", () => {
		assert.equal(conceptStateFromUnits([]), "planned");
		assert.equal(conceptStateFromUnits([state({ evidence: [ev("a", 0)] })]), "learning");
		assert.equal(conceptStateFromUnits([solidUnit, solidUnit]), "solid");
	});
	it("one shaky unit makes the concept shaky: an open confirmed misconception", () => {
		assert.equal(conceptStateFromUnits([solidUnit, shakyUnit]), "shaky");
	});
	it("a mastered unit with R < 0.7 is shaky: S 10, 40 days later R = 0.69", () => {
		const old = unitState(rec({ p: 0.97, state: "mastered", evidence: [ev("a", 0)], mem: { card: { stability: 10, lastReviewAt: day(0) } } }), null, day(40));
		assert.ok(old.R < 0.7 && old.R > 0.68, String(old.R));
		assert.equal(conceptStateFromUnits([old]), "shaky");
	});
	it("mastered but only 10 days of stability is learning, not solid", () => {
		const s = state({ p: 0.97, state: "mastered", evidence: [ev("a", 0)], mem: { card: { stability: 10, lastReviewAt: day(0) } } });
		assert.equal(conceptStateFromUnits([s]), "learning");
	});
});

describe("pinned to the scheduler", () => {
	it("FIRST_GOOD_STABILITY_DAYS is what ts-fsrs gives after a first Good", async () => {
		const { schedulerReady, Rating } = await import("../src/store/fsrs-scheduler.ts");
		const s = await schedulerReady;
		const now = new Date(T0);
		const card = s.review({ card: s.newCard({ now }) as never, grade: Rating.Good, now }).card as unknown as { stability: number };
		assert.ok(Math.abs(card.stability - FIRST_GOOD_STABILITY_DAYS) < 5e-5, String(card.stability));
	});
});
