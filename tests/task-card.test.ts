/** The task card (docs/LESSON_ARCHITECTURE.md 5.7): the command, what to look for, and a pasted answer that goes back as the learner's turn. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { taskCardTools } from "../src/agent/tools/task-card.ts";
import { taskAnswerText } from "../src/core/task-card.ts";

const run = async (args: Record<string, unknown>) => (await (taskCardTools().task!.execute as (id: string, a: unknown) => Promise<{ details: Record<string, unknown>; content?: unknown }>)("t1", args)).details;

describe("task tool", () => {
	it("builds a run card from a command and what to look for", async () => {
		const d = await run({ kind: "run", title: "Build and run the triangle", command: "make triangle && ./triangle", path: "workshop1", lookFor: "A window with one orange triangle", predictFirst: "Where will the top vertex land?" });
		assert.equal(d.ok, true);
		assert.equal(d.command, "make triangle && ./triangle");
		assert.equal(d.predictFirst, "Where will the top vertex land?");
	});
	it("refuses a run card with no command, a web card with no address, and a destructive command", async () => {
		assert.equal((await run({ kind: "run", title: "x", lookFor: "y" })).ok, false);
		assert.equal((await run({ kind: "web", title: "x", url: "file:///c:/x", lookFor: "y" })).ok, false);
		assert.equal((await run({ kind: "run", title: "x", command: "rm -rf build", lookFor: "y" })).ok, false);
	});
	it("turns the pasted output into the learner's message, with the command and the output fenced", () => {
		const t = taskAnswerText({ kind: "run", title: "Build the triangle", command: "make triangle" }, "  error: glfw3.h not found  ");
		assert.match(t, /I ran `make triangle` \(Build the triangle\)/);
		assert.match(t, /```\nerror: glfw3\.h not found\n```/);
	});
});
