/**
 * G27 (docs/LESSON_ARCHITECTURE.md 10.7): probing is never said aloud. PROBE_TALK is held once by the section guard, and the validator rejects
 * a block of probe questions, two questions in one message and a probe phrased about the learner.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import { PROBE_TALK, matchesProbeTalk } from "../src/core/lesson-logistics.ts";
import { validateRunbook } from "../src/core/runbook-validate.ts";
import { createSectionGuard, sendToUserTool } from "../src/agent/tools/send-to-user.ts";

const good = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const problems = (mut: (rb: Runbook) => void, opts = {}) => { const rb = good(); mut(rb); return validateRunbook(rb, opts).join("\n"); };

type Guard = ReturnType<typeof createSectionGuard>;
const send = async (g: Guard, message: string) => {
	const r = await g.wrapSend(sendToUserTool).execute("c", { message } as never, undefined as never, undefined as never);
	return { error: Boolean(r.isError), text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
};
const TALK = "You said you know pointers, so let's see how much you remember. Say what *p does.";
const CASE = "Look at the three corners on the grid. Before you press Step, predict how many pixel centres get coloured.";

describe("G27: PROBE_TALK", () => {
	it("matches talk about checking the learner and not the case on screen", () => {
		assert.equal(PROBE_TALK.length >= 5, true);
		for (const t of ["You said you know pointers", "You told me that you did this before", "Let's see if you remember", "Prove it", "I will quiz you on this", "How well do you know C++?", "let's check how much you know"]) assert.ok(matchesProbeTalk(t), t);
		for (const t of [CASE, "The loop runs three times. What is c after it?", "Let's look at the shader."]) assert.ok(!matchesProbeTalk(t), t);
	});
	it("the guard holds it once, and the rewrite goes through", async () => {
		const g = createSectionGuard([]);
		const held = await send(g, TALK);
		assert.equal(held.error, true);
		assert.match(held.text, /case in front of them/);
		assert.equal((await send(g, CASE)).error, false, "the rewrite is delivered");
	});
	it("a second probe-talk message in the same turn is not held again (no loop)", async () => {
		const g = createSectionGuard([]);
		assert.equal((await send(g, TALK)).error, true);
		assert.equal((await send(g, "Prove it, then: what the first two lines do to p is the whole story here.")).error, false);
	});
});

describe("G27: the probing checks in the validator", () => {
	const item = (probes?: string[]) => ({ level: "L1" as const, form: "trace" as const, q: "What is p after line 2?", expected: "the address of x", ...(probes ? { probes } : {}) });
	it("rejects a block of probe questions (more than three tagged items in step 1)", () => {
		assert.match(problems((r) => { r.steps[0]!.check.items = [item(["a"]), item(["b"]), item(["c"]), item(["d"])]; }), /at most 3/);
		assert.doesNotMatch(problems((r) => { r.steps[0]!.check.items = [item(["a"]), item(["b"]), item(["c"])].concat(r.steps[0]!.check.items as never[]); }), /at most 3/);
	});
	it("wants an unevidenced prerequisite probed in step 1, and accepts it once tagged", () => {
		const opts = { unprobed: ["pointers"] };
		assert.match(problems(() => undefined, opts), /no item probes any of them/);
		assert.doesNotMatch(problems((r) => { r.steps[0]!.check.items[0]!.probes = ["Pointers"]; }, opts), /no item probes any of them/);
		assert.doesNotMatch(problems(() => undefined, { unprobed: [] }), /no item probes any/);
	});
	it("rejects two questions in one message", () => {
		assert.match(problems((r) => { r.steps[0]!.say = ["Nine floats, 3 corners. What is a vertex? What is a pixel?"]; }), /asks 2 questions/);
	});
	it("rejects a probe phrased about the learner, in a message, an activity or an item", () => {
		assert.match(problems((r) => { r.steps[1]!.say = ["Three corners, 9 floats. You said you know pointers, so prove it."]; }), /talks about checking/);
		assert.match(problems((r) => { r.steps[0]!.activity.instruction = "Let's see how much you know about the pipeline."; }), /talks about checking/);
		assert.match(problems((r) => { r.steps[0]!.check.items[0]!.q = "Prove it: what is p after line 2?"; }), /talks about checking/);
	});
	it("covered must name real steps and leave one to teach", () => {
		assert.match(problems((r) => { r.covered = ["s99"]; }), /not one of the steps/);
		assert.match(problems((r) => { r.covered = r.steps.map((s) => s.id); }), /every step/);
		assert.deepEqual(validateRunbook({ ...good(), covered: ["s1"] }), []);
	});
});
