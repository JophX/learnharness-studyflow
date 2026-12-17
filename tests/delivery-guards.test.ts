/** Repeat-opener and one-question guards in the delivery guard (11 Nov). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDeliveryGuard, questionSentences } from "../src/agent/tools/send-to-user.ts";
import { sendToUserTool } from "../src/agent/tools/send-to-user.ts";
import { openerKey, ownOpenings, sameOpener } from "../src/core/session-state.ts";

const live = { ...sendToUserTool, execute: async () => ({ content: [{ type: "text" as const, text: "Message received for display." }], details: null }) } as typeof sendToUserTool;
const send = (g: typeof live, message: string) => (g.execute as any)("id", { message }) as Promise<{ isError?: boolean; content: { text: string }[] }>;
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const LONG = " the second step reuses the same table, so the answer comes out of the lookup and nothing else is needed here.";

describe("openers", () => {
	it("keys are lowercase, stop at the first stop, at most three words", () => {
		assert.equal(openerKey("Fair, that is the worst part."), "fair");
		assert.equal(openerKey("**Fair reaction here today.**"), "fair reaction here");
		assert.ok(sameOpener("fair", "fair reaction"));
		assert.ok(!sameOpener("fair", "right"));
	});
	it("ownOpenings reads the last assistant messages, oldest first", () => {
		const h = [assistant("One. a"), assistant("Two. b"), assistant("Three. c"), assistant("Four. d"), assistant("Five. e")];
		assert.deepEqual(ownOpenings(h, 4).map(openerKey), ["two", "three", "four", "five"]);
	});
});

describe("repeat-opener guard", () => {
	it("holds once when the opening matches this chat's recent message, then lets the resend through", async () => {
		const g = createDeliveryGuard([assistant("Fair, that is a reasonable worry.")] as never, { quickBudget: false }).wrapSend(live);
		const held = await send(g, "Fair, so here is how it works:" + LONG);
		assert.equal(held.isError, true);
		assert.match(held.content[0]!.text, /Not shown: it opens like a recent message \("fair"\)\. Open differently/);
		const again = await send(g, "Fair, so here is how it works:" + LONG + " Second try.");
		assert.equal(again.isError, undefined);
	});
	it("matches the other-chat openings that feed the Lately line", async () => {
		const g = createDeliveryGuard([] as never, { quickBudget: false, otherOpenings: ["Right, so the lookup does"] }).wrapSend(live);
		assert.equal((await send(g, "Right, and then the next part goes like this." + LONG)).isError, true);
	});
	it("never blocks a second time in the same turn", async () => {
		const g = createDeliveryGuard([assistant("Fair enough.")] as never, { quickBudget: false }).wrapSend(live);
		assert.equal((await send(g, "Fair, the first draft." + LONG)).isError, true);
		assert.equal((await send(g, "Fair, the second draft is different." + LONG)).isError, undefined);
		assert.equal((await send(g, "Fair, a third message with other words." + LONG + " More.")).isError, undefined);
	});
	it("exempts short replies, code blocks and lists; passes a different opening", async () => {
		const mk = () => createDeliveryGuard([assistant("Fair enough.")] as never, { quickBudget: false }).wrapSend(live);
		assert.equal((await send(mk(), "Fair, yes it is.")).isError, undefined);
		assert.equal((await send(mk(), "```py\nx = 1\n```" + LONG + LONG)).isError, undefined);
		assert.equal((await send(mk(), "- Fair point one" + LONG + LONG)).isError, undefined);
		assert.equal((await send(mk(), "Here, the table lookup works as follows:" + LONG)).isError, undefined);
	});
});

describe("ask-count guard", () => {
	it("counts question sentences outside quotes, code and fences", () => {
		assert.equal(questionSentences("Which one? And why?"), 2);
		assert.equal(questionSentences('You said "is it done? maybe". What now?'), 1);
		assert.equal(questionSentences("Run `a ? b : c` and see. Ready?"), 1);
		assert.equal(questionSentences("```js\nx ? 1 : 2\n```\nGo?"), 1);
		assert.equal(questionSentences("See https://x.org/a?b=1 for it. Fine?"), 1);
	});
	it("holds a two-question message once, with the note", async () => {
		const g = createDeliveryGuard([] as never, { quickBudget: false }).wrapSend(live);
		const held = await send(g, "What does the loop return? And what comes after it?");
		assert.equal(held.isError, true);
		assert.match(held.content[0]!.text, /Not shown: more than one question\. One ask per turn; a teaser question about what comes next counts\. Keep the one you want answered\./);
		assert.equal((await send(g, "What does the loop return? And what comes after it? Third?")).isError, undefined);
	});
	it("passes one question, quoted question marks, and the mock-exam purpose", async () => {
		const g = createDeliveryGuard([] as never, { quickBudget: false }).wrapSend(live);
		assert.equal((await send(g, 'You asked "why is it slow? and why now?". Here is the reason; what do you think?')).isError, undefined);
		const exam = createDeliveryGuard([] as never, { quickBudget: false, purpose: "mock-exam" }).wrapSend(live);
		assert.equal((await send(exam, "Q1. What is a set? Q2. What is a map?")).isError, undefined);
	});
});

describe("plain final text meets the same guards (12 Nov)", () => {
	it("checkPlain holds two questions once, and passes the one-question text", () => {
		const g = createDeliveryGuard([] as never, { quickBudget: false });
		const note = g.checkPlain("Here is the rest of it. What do you think is the catch? What can a recording not do for the planner?");
		assert.match(note ?? "", /more than one question/);
		assert.equal(g.checkPlain("Here is the rest of it. What is the catch?"), null);
	});
	it("checkPlain holds a repeat opener against the chat and other chats", () => {
		const g = createDeliveryGuard([assistant("Fair, that is a reasonable worry.")] as never, { quickBudget: false });
		assert.match(g.checkPlain("Fair, so here is how it works:" + LONG) ?? "", /opens like a recent message/);
	});
	it("a plain text that passed counts as delivered, so a resend through send_to_user is 'Already shown'", async () => {
		const g = createDeliveryGuard([] as never, { quickBudget: false });
		assert.equal(g.checkPlain("The lookup is cached once, then reused on every call."), null);
		const r = await send(g.wrapSend(live), "The lookup is cached once, then reused on every call.");
		assert.match(r.content[0]!.text, /Already shown/);
	});
});

describe("no quizzes covers prose (12 Nov)", () => {
	const g = (extra: object = {}) => createDeliveryGuard([] as never, { quickBudget: false, noQuizzes: true, ...extra });
	it("holds once a message that contains a question to them, then lets the resend through", async () => {
		const w = g().wrapSend(live);
		const held = await send(w, "The map is the planner's world. What do you think is the catch?");
		assert.equal(held.isError, true);
		assert.match(held.content[0]!.text, /they asked for no questions: tell it instead/);
		assert.equal((await send(w, "The map is the planner's world. The catch is drift.")).isError, undefined);
	});
	it("exempts their own quoted question, a mock exam, and a normal chat", async () => {
		assert.equal((await send(g().wrapSend(live), 'You asked "why does it drift?" and the answer is wheel slip.')).isError, undefined);
		assert.equal((await send(g({ purpose: "mock-exam" }).wrapSend(live), "Question 1. What is the catch?")).isError, undefined);
		assert.equal((await send(createDeliveryGuard([] as never, { quickBudget: false }).wrapSend(live), "What is the catch?")).isError, undefined);
	});
	it("applies to plain final text too", () => {
		assert.match(g().checkPlain("It drifts. Does that make sense?") ?? "", /no questions/);
	});
});
