import test from "node:test";
import assert from "node:assert/strict";
import { matchWork } from "../src/core/work-match.ts";

const W = [
	{ taskId: "a", course: "CG", title: "Assignment 1", dueAtMs: 1 },
	{ taskId: "b", course: "CG", title: "Assignment 2", dueAtMs: 2 },
	{ taskId: "c", course: "MB", title: "Lab report", dueAtMs: 3 },
];
test("a clear fit is the item", () => {
	const m = matchWork("I handed in the lab report", W);
	assert.equal(m.kind === "one" && m.item.taskId, "c");
	const n = matchWork("assignment 2 is done", W);
	assert.equal(n.kind === "one" && n.item.taskId, "b");
});
test("a tie is a question, nothing matching is none", () => {
	const m = matchWork("my CG assignment is approved", W);
	assert.equal(m.kind, "ask");
	assert.equal(matchWork("the garden", W).kind, "none");
});
