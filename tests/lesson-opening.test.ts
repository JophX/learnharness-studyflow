/**
 * G17 (docs/LESSON_ARCHITECTURE.md 8.3): logistics stay out of lessons. The
 * boring opening (a deadline countdown, a table, a step list) is held, a self-rating is refused before the first graded
 * activity, and the lesson map is never drawn inline in the chat.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { matchesLogistics, matchesSelfRating, matchesYesNo } from "../src/core/lesson-logistics.ts";
import { createSectionGuard, sendToUserTool } from "../src/agent/tools/send-to-user.ts";
import { SEND_TO_USER_TOOL } from "../src/core/native-messages.ts";

const read = (p: string) => fs.readFileSync(p, "utf8");

const BORING = `**Exam in 19 days.** Your C++ self-rating is 3.

| Part | Due |
|---|---|
| Project Part 1 | 17 Nov |
| Lab 2 | 24 Nov |

The lesson is 45 minutes in 5 steps: pipeline, buffers, shaders, GLFW, wrap-up.`;
const HOOK = "Your program hands the GPU nine floats, three corners, and a filled triangle appears; it never touched a pixel. Predict how many pixel centres get coloured for corners (2,2), (14,2), (2,8) on a 16x16 grid.";

type Guard = ReturnType<typeof createSectionGuard>;
const sendTool = async (g: Guard, message: string) => {
	const r = await g.wrapSend(sendToUserTool).execute("c", { message } as never, undefined as never, undefined as never);
	return { error: Boolean(r.isError), text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
};
const askTool = async (g: Guard, name: string, question: string) => {
	const tool = { name, execute: async () => ({ content: [{ type: "text", text: "Question posed" }], details: null }) } as never;
	const r = await (g.wrapQuestion(tool) as unknown as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean }> }).execute("q", { question });
	return { error: Boolean(r.isError), text: r.content[0]!.text };
};

describe("G17: the logistics sets", () => {
	it("match the boring opening and not the hook", () => {
		assert.ok(matchesLogistics(BORING));
		assert.ok(!matchesLogistics(HOOK));
		for (const t of ["19 days until the exam", "5 days to the deadline", "Next 14 days: Lab 1", "Lab 2 is due on Friday", "45 minutes in 5 steps", "| Project Part 1 | 17 Nov |"]) assert.ok(matchesLogistics(t), t);
		assert.ok(!matchesLogistics("The loop runs 5 times in 3 steps"));
	});
	it("self-rating and yes/no sets", () => {
		for (const t of ["How comfortable are you with C++?", "Rate yourself from 1 to 5", "What do you already know about OpenGL?"]) assert.ok(matchesSelfRating(t), t);
		assert.ok(!matchesSelfRating("Predict how many pixel centres are coloured."));
		assert.ok(matchesYesNo("Does that make sense?"));
	});
});

describe("G17: the guards", () => {
	it("the boring first message is held once, and the hook goes through", async () => {
		const g = createSectionGuard([]);
		const held = await sendTool(g, BORING);
		assert.equal(held.error, true);
		assert.match(held.text, /a lesson opens on the case, not on dates; the dates are on the course page/);
		assert.equal((await sendTool(g, HOOK)).error, false, "the rewrite is delivered");
	});
	it("the same text later in the lesson is not held", async () => {
		const history = [{ role: "assistant", content: [{ type: "toolCall", id: "a", name: SEND_TO_USER_TOOL, arguments: { message: HOOK } }] }];
		assert.equal((await sendTool(createSectionGuard(history as never), BORING)).error, false);
	});
	it("'How comfortable are you with C++?' is refused in turn 1, once", async () => {
		const g = createSectionGuard([]);
		const first = await askTool(g, "ask_user_question", "How comfortable are you with C++?");
		assert.equal(first.error, true);
		assert.match(first.text, /find their level from a question in the lesson/i);
		assert.equal((await askTool(g, "ask_user_question", "How comfortable are you with C++?")).error, false, "once");
	});
	it("a production question and a later self-rating are not refused", async () => {
		assert.equal((await askTool(createSectionGuard([]), "ask_user_question", "Predict how many pixel centres get coloured.")).error, false);
		const history = [{ role: "assistant", content: [{ type: "toolCall", id: "q", name: "quiz", arguments: { question: "How many?" } }] }];
		assert.equal((await askTool(createSectionGuard(history as never), "ask_user_question", "How comfortable are you with the answer?")).error, false);
	});
});

describe("G17: no inline lesson map", () => {
	it("chat.tsx never renders LessonMap or LessonMapView; the tree is its own panel", () => {
		const chat = read("components/chat.tsx");
		assert.doesNotMatch(chat, /<LessonMap/);
		assert.doesNotMatch(chat, /components\/lesson-map/);
	});
});
