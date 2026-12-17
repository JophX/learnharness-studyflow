/** B03: Bayesian Knowledge Tracing with the defaults of DESIGN 4.4. Expected values computed by hand (see comments). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BKT, evidenceFromTranscript, traceSkill, type Evidence } from "../src/core/bkt.ts";

const ev = (item: string, extra: Partial<Evidence> = {}): Evidence => ({ at: "2026-11-05T10:00:00Z", item, correct: true, hinted: false, source: "teacher", kind: "free", weight: 1, ...extra });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-4, `${a} vs ${b}`);

describe("the defaults", () => {
	it("are those of DESIGN 4.4", () => {
		assert.deepEqual({ prior: BKT.prior, learn: BKT.learn, slip: BKT.slip, threshold: BKT.threshold }, { prior: 0.15, learn: 0.15, slip: 0.1, threshold: 0.95 });
		assert.deepEqual(BKT.guess, { choice: 0.25, free: 0.1, number: 0.05 });
	});
});

describe("reaching the 0.95 threshold", () => {
	it("two free-recall answers on different items master: 0.15 -> 0.67159 -> 0.95620", () => {
		// post = .15*.9 / (.15*.9 + .85*.1) = .61364; p = .61364 + .38636*.15 = .67159; again: post .94847, p .95620
		const one = traceSkill(0.15, [ev("a")]);
		near(one.p, 0.67159);
		assert.equal(one.state, "learning");
		const two = traceSkill(0.15, [ev("a"), ev("b")]);
		near(two.p, 0.9562);
		assert.equal(two.state, "mastered");
		assert.equal(two.masteredAt, "2026-11-05T10:00:00Z");
	});
	it("multiple choice needs four: 0.48022, 0.80345, 0.94591 (not yet), 0.98671", () => {
		const c = (n: number) => traceSkill(0.15, Array.from({ length: n }, (_, i) => ev(`q${i}`, { kind: "choice" })));
		near(c(1).p, 0.48022);
		near(c(2).p, 0.80345);
		near(c(3).p, 0.94591);
		assert.equal(c(3).state, "learning");
		near(c(4).p, 0.98671);
		assert.equal(c(4).state, "mastered");
	});
	it("numbers guess less: two correct give 0.98810", () => {
		near(traceSkill(0.15, [ev("a", { kind: "number" }), ev("b", { kind: "number" })]).p, 0.9881);
	});
});

describe("what never masters", () => {
	it("one lucky guess, however it is graded", () => {
		for (const kind of ["choice", "free", "number"] as const) assert.notEqual(traceSkill(0.15, [ev("a", { kind })]).state, "mastered");
		assert.notEqual(traceSkill(0.9, [ev("a")]).state, "mastered");
	});
	it("the same item answered over and over: p is high but it is one item", () => {
		const t = traceSkill(0.15, [ev("a"), ev("a"), ev("a")]);
		assert.ok(t.p > 0.95);
		assert.equal(t.state, "learning");
	});
	it("a right answer after a hint counts as a miss: 0.15 -> 0.16635, never masters, and flags no misconception", () => {
		// miss: post = .15*.1 / (.15*.1 + .85*.9) = .019231; p = .019231 + .980769*.15 = .16635
		const hinted = ev("a", { hinted: true });
		near(traceSkill(0.15, [hinted]).p, 0.16635);
		const t = traceSkill(0.15, [hinted, ev("b", { hinted: true }), ev("c", { hinted: true })]);
		assert.equal(t.state, "learning");
		assert.equal(t.misconceptions, 0);
	});
	it("a real miss counts as a misconception", () => {
		assert.equal(traceSkill(0.15, [ev("a", { correct: false })]).misconceptions, 1);
	});
});

describe("weight, prior and the latch", () => {
	it("a weight of 0.5 moves half the way: 0.15 -> 0.41080", () => {
		near(traceSkill(0.15, [ev("a", { weight: 0.5, source: "bridge" })]).p, 0.4108);
	});
	it("starts from the belief of the probe: 0.5 then one correct answer -> 0.915", () => {
		near(traceSkill(0.5, [ev("a")]).p, 0.915);
	});
	it("a mastered skill stays mastered when later evidence is a miss; p falls", () => {
		const t = traceSkill(0.15, [ev("a"), ev("b"), ev("c", { correct: false, source: "card" })]);
		assert.equal(t.state, "mastered");
		assert.ok(t.p < 0.9562);
	});
	it("no evidence is unknown", () => assert.deepEqual(traceSkill(0.15, []).state, "unknown"));
});

describe("graded quiz answers in a transcript", () => {
	const call = (id: string, name: string, nodeId?: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: { question: "q", ...(nodeId ? { nodeId } : {}) } }] });
	const result = (id: string, name: string, details: object) => ({ role: "toolResult", toolCallId: id, toolName: name, isError: false, details });
	it("reads quiz verdicts by the node they are about, and nothing else", () => {
		const got = evidenceFromTranscript([
			call("t1", "quiz", "m4.k3"), result("t1", "quiz", { kind: "quiz", correct: true, dontKnow: false, answeredAt: "2026-11-05T10:01:00Z" }),
			call("t2", "quiz", "m4.k3"), result("t2", "quiz", { kind: "quiz", correct: false, dontKnow: false, answeredAt: "2026-11-05T10:02:00Z" }),
			call("t3", "quiz", "m4.k4"), result("t3", "quiz", { kind: "quiz", correct: true, dontKnow: true, answeredAt: "2026-11-05T10:03:00Z" }),
			call("t4", "explain", "m4.k3"), result("t4", "explain", { kind: "explain", dontKnow: false, answeredAt: "2026-11-05T10:04:00Z" }),
			call("t5", "quiz"), result("t5", "quiz", { kind: "quiz", correct: true, dontKnow: false, answeredAt: "2026-11-05T10:05:00Z" }),
			call("t6", "quiz", "m4.k3"), result("t6", "quiz", { kind: "quiz", dismissed: true, answeredAt: "2026-11-05T10:06:00Z" }),
		] as never);
		assert.deepEqual(got.map((g) => [g.skill, g.evidence.item, g.evidence.correct, g.evidence.kind, g.evidence.source, g.evidence.at]), [
			["m4.k3", "t1", true, "choice", "quiz", "2026-11-05T10:01:00Z"],
			["m4.k3", "t2", false, "choice", "quiz", "2026-11-05T10:02:00Z"],
			["m4.k4", "t3", false, "choice", "quiz", "2026-11-05T10:03:00Z"],
		]);
	});
});

describe("misconceptions and gaps are evidence too", () => {
	it("an issue stays open, with where it came from, until a later right answer on another item", async () => {
		const { issuesOf } = await import("../src/core/bkt.ts");
		const evs = [
			ev("a", { correct: false, source: "exam", ref: "2024-01-12:3b", issue: { kind: "misconception", text: "thinks det(A+B)=det A+det B" } }),
			ev("b", { correct: false, source: "teacher", ref: "chat1", issue: { kind: "gap", text: "never saw cofactor expansion" } }),
		];
		assert.deepEqual(issuesOf(evs).map((i) => [i.kind, i.source, i.ref, i.open]), [["misconception", "exam", "2024-01-12:3b", true], ["gap", "teacher", "chat1", true]]);
		const later = [...evs, ev("c", { source: "quiz" }), ev("a")];
		assert.deepEqual(issuesOf(later).map((i) => i.open), [false, false]);
		// A self-graded card is no judged answer: it repairs nothing.
		assert.deepEqual(issuesOf([...evs, ev("c", { source: "card" })]).map((i) => i.open), [true, true]);
		assert.deepEqual(issuesOf([...evs, ev("a", { hinted: true }), ev("b")]).map((i) => i.open), [false, true]);
	});
});
