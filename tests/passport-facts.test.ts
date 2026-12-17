import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readPassport } from "../src/core/passport-facts.ts";

const NOW = Date.parse("2026-11-09T12:00:00Z");
const tree = (...children: object[]) => ({ children });

describe("what a passport says about a course", () => {
	it("no parts: nothing known", () => {
		const r = readPassport(tree(), NOW);
		assert.equal(r.sfPlan, "none");
		assert.equal(r.sitting, "none");
	});
	it("a failed first attempt aims at the resit and names the unpassed part", () => {
		const r = readPassport(tree(
			{ name: "Lab 1", state: "done", attempts: [{ n: 1, state: "passed", date: "2026-10-01" }] },
			{ name: "Written exam", kind: "exam", attempts: [{ n: 1, state: "failed", date: "2026-10-20" }], laterSittings: [{ dateMs: Date.parse("2027-01-14") }] },
		), NOW);
		assert.equal(r.history, "failed-before");
		assert.equal(r.sitting, "resit-upcoming");
		assert.deepEqual(r.unpassed, ["Written exam"]);
		assert.deepEqual(r.passed, ["Lab 1"]);
		assert.equal(r.aim?.resit, true);
		assert.equal(r.aim?.attempt, 2);
		assert.equal(r.sfPlan, "parts-with-progress");
	});
	it("an open first sitting is the first sitting", () => {
		const r = readPassport(tree({ name: "Exam", kind: "exam", attempts: [{ n: 1, state: "open", date: "2027-01-10" }] }), NOW);
		assert.equal(r.sitting, "first-upcoming");
		assert.equal(r.history, "first-time");
	});
	it("everything passed is past", () => {
		const r = readPassport(tree({ name: "Exam", attempts: [{ n: 1, state: "passed", date: "2026-10-20" }] }), NOW);
		assert.equal(r.sitting, "all-past");
		assert.deepEqual(r.unpassed, []);
	});
	it("an exam part with no date is date-unknown", () => {
		assert.equal(readPassport(tree({ name: "Exam", kind: "exam" }), NOW).sitting, "date-unknown");
	});
	it("exam passed on the second attempt, assignment left: no exam is unpassed", () => {
		const r = readPassport(tree(
			{ name: "Written exam", kind: "exam", attempts: [{ n: 1, state: "failed", date: "2026-10-23" }, { n: 2, state: "passed" }], laterSittings: [{ dateMs: Date.parse("2026-12-11") }] },
			{ name: "Assignment: String Hash Tables", kind: "assignment", attempts: [{ n: 1, state: "submitted", date: "2026-10-31" }] },
		), NOW);
		assert.deepEqual(r.unpassed, ["Assignment: String Hash Tables"]);
		assert.deepEqual(r.unpassedExams, []);
	});
	it("an unpassed exam is named in unpassedExams", () => {
		const r = readPassport(tree({ name: "Written exam", kind: "exam", attempts: [{ n: 1, state: "failed", date: "2026-10-20" }] }), NOW);
		assert.deepEqual(r.unpassedExams, ["Written exam"]);
	});
});
