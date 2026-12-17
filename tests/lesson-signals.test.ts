/**
 * P9d: the pace line for a lesson with no runbook, from its own graded answers.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { paceAnswers, paceHint, paceHintFor, QUICK_SECS } from "../src/core/lesson-signals.ts";

const T0 = Date.parse("2026-11-10T10:00:00Z");
/** A quiz call and its answer, `secs` apart. */
function pair(id: string, correct: boolean, secs: number, extra: Record<string, unknown> = {}, at = T0) {
	const start = at + Number(id.replace(/\D/g, "")) * 120_000;
	return [
		{ role: "assistant", timestamp: start, content: [{ type: "toolCall", id, name: "quiz", arguments: { question: "q" } }] },
		{ role: "toolResult", toolCallId: id, toolName: "quiz", isError: false, details: { kind: "quiz", correct, dontKnow: false, answeredAt: new Date(start + secs * 1000).toISOString(), ...extra } },
	];
}

describe("pace line", () => {
	it("three right and quick: fewer checks, bigger steps", () => {
		const m = [...pair("a1", true, 8), ...pair("a2", true, 12), ...pair("a3", true, 15)];
		assert.equal(paceHintFor(m), "Pace: the last 3 checks were right and quick → fewer checks, bigger steps.");
	});
	it("three right but slow or untimed: no 'quick'", () => {
		const slow = [...pair("a1", true, 8), ...pair("a2", true, QUICK_SECS + 5), ...pair("a3", true, 9)];
		assert.match(paceHintFor(slow)!, /right → fewer checks/);
		assert.match(paceHint([{ correct: true }, { correct: true }, { correct: true }])!, /right → fewer checks/);
	});
	it("two misses in a row (a don't-know is a miss): smaller step, re-teach", () => {
		const m = [...pair("a1", true, 5), ...pair("a2", false, 20), ...pair("a3", true, 9, { dontKnow: true })];
		assert.match(paceHintFor(m)!, /last 2 checks were missed → a smaller step/);
	});
	it("no line when the run is mixed, short, or empty", () => {
		assert.equal(paceHintFor([...pair("a1", true, 5), ...pair("a2", false, 5), ...pair("a3", true, 5)]), undefined);
		assert.equal(paceHintFor([...pair("a1", true, 5), ...pair("a2", true, 5)]), undefined);
		assert.equal(paceHintFor([]), undefined);
		assert.equal(paceHintFor([...pair("a1", false, 5), ...pair("a2", true, 5)]), undefined, "the newest answer decides");
	});
	it("predictions, dismissed questions, errors and other tools do not count", () => {
		const m = [...pair("a1", true, 5), ...pair("a2", true, 5), ...pair("a3", false, 5, { questionType: "predict" }), ...pair("a4", false, 5, { dismissed: true })];
		assert.equal(paceAnswers(m).length, 2);
		assert.equal(paceHintFor(m), undefined);
		const other = { role: "toolResult", toolCallId: "z", toolName: "explain", details: { kind: "explain", answeredAt: new Date().toISOString() } };
		assert.equal(paceAnswers([other]).length, 0);
	});
	it("an order or point answer counts like a pick (the answer record carries correct)", () => {
		const m = [...pair("a1", true, 8, { form: "order", score: 1 }), ...pair("a2", true, 8, { form: "order", score: 1 }), ...pair("a3", true, 8)];
		assert.match(paceHintFor(m)!, /right and quick/);
	});
});
