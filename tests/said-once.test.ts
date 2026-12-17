/** A text that repeats a message already sent to the learner this turn is never shown or spoken again (core/said-before.ts). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repeatsAny } from "../src/core/said-before.ts";
import { projectView } from "../src/core/view.ts";

// The 10 Nov replay (chat_mwb5qrmg): the opening, then the same opening again in other words.
const OPENING = "Your Zero Hour bot copies pro replays first, then plays itself. Here is the whole course as a tech tree.\n\n```mermaid\nflowchart TD\nA[\"ROS\"] --> B[\"Planning\"]\n```\n\nRead through the boxes once. Then tell me which one box pulls you most, and one sentence on why. A gut pick is fine, and you can dictate it.";
const REPEAT = "Your Zero Hour bot copies pro replays first, then plays itself. Here is the whole course as a tech tree.\n\n```mermaid\nflowchart TD\nA[\"ROS\"] --> B[\"Planning\"]\n```\n\nLook through the boxes once. Then tell me which one box pulls you most, and one sentence on why. A gut pick is fine, and you can dictate it.";

const asst = (id: string, content: unknown[], stopReason = "toolUse") => ({ id, role: "assistant", content, stopReason, timestamp: 1 }) as never;
const user = { id: "u1", role: "user", content: "okay, let's pick a paper.", timestamp: 1 } as never;
const send = (id: string, message: string) => asst(`a_${id}`, [{ type: "toolCall", id, name: "send_to_user", arguments: { message } }]);
const ack = (id: string) => ({ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: "send_to_user", content: [{ type: "text", text: "Message received for display." }], isError: false, timestamp: 1 }) as never;
const texts = (messages: unknown[], live?: Parameters<typeof projectView>[1]) =>
	projectView(messages as never, live).filter((m) => m.role === "assistant").flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => (p as { text: string }).text);

describe("said once", () => {
	it("the replay: the opening sent, then written again as the final text, is read once", () => {
		assert.deepEqual(texts([user, send("s1", OPENING), ack("s1"), asst("a2", [{ type: "text", text: REPEAT }], "stop")]), [OPENING]);
	});
	it("the repeat beside the next card is hidden too (not a closing message, so the closing rule does not apply)", () => {
		const card = { type: "toolCall", id: "q1", name: "ask_user_question", arguments: { question: "Which box?", options: ["A", "B"] } };
		assert.deepEqual(texts([user, send("s1", OPENING), ack("s1"), asst("a2", [{ type: "text", text: REPEAT }, card])]), [OPENING]);
	});
	it("a plain text first and the same words through send_to_user after are read once", () => {
		assert.deepEqual(texts([user, asst("a1", [{ type: "text", text: OPENING }], "toolUse"), send("s1", REPEAT), ack("s1")]), [OPENING]);
	});
	it("a distinct trailing text still shows", () => {
		const trailer = "Take your time with it. If none of the boxes fits, name the thing you wish the course covered.";
		const card = { type: "toolCall", id: "q1", name: "ask_user_question", arguments: { question: "Which box?", options: ["A", "B"] } };
		assert.deepEqual(texts([user, send("s1", OPENING), ack("s1"), asst("a2", [{ type: "text", text: trailer }, card])]), [OPENING, trailer]);
	});
	it("the same words in a later turn (after the learner spoke) show again", () => {
		const later = { id: "u2", role: "user", content: "again please", timestamp: 2 } as never;
		assert.deepEqual(texts([user, send("s1", OPENING), ack("s1"), later, send("s2", REPEAT), ack("s2")]), [OPENING, REPEAT]);
	});
	it("a repeat that is still being written is held from its first words, not shown and then hidden", () => {
		const partial = "Your Zero Hour bot copies";
		const card = { type: "toolCall", id: "q1", name: "ask_user_question", arguments: { question: "Which box?" } };
		const live = { executions: new Map(), inFlight: true, streamingIds: new Set(["a2"]) };
		assert.deepEqual(texts([user, send("s1", OPENING), ack("s1"), asst("a2", [{ type: "text", text: partial }, card])], live as never), [OPENING]);
		// the same words once settled (not growing) and unrelated to anything earlier are plain text
		assert.deepEqual(texts([user, asst("a3", [{ type: "text", text: partial }], "stop")]), [partial]);
	});
	it("repeatsAny: containment of the shorter, exact copies for short lines, nothing for two lines that only share a topic", () => {
		assert.equal(repeatsAny(REPEAT, [OPENING]), true);
		assert.equal(repeatsAny("Pick the one box that pulls you most, and say why. A gut pick is fine; dictate it if you like.", [OPENING]), true);
		assert.equal(repeatsAny("Short line.", ["Short line."]), true);
		assert.equal(repeatsAny("Go ahead.", [OPENING]), false);
		assert.equal(repeatsAny("The scout rule walks the ring and stops at the first gap it finds.", [OPENING]), false);
	});
});

describe("the card wins over a trailing ask", () => {
	const MSG = "Here's the whole course as a tech tree.\n\n```mermaid\nflowchart TD\nA[\"ROS\"] --> B[\"Planning\"]\n```\n\nLook at the tree and dictate which one box pulls you most, plus one sentence on why. Gut pick, no wrong answer.";
	const card = { type: "toolCall", id: "q1", name: "ask_user_question", arguments: { question: "Which one box on the tech tree pulls you most, and why in one sentence?", details: "Pick one, or dictate your own answer under Other.", options: ["ROS", "Planning"] } };
	it("a message ending in the ask the card repeats loses only that ask", () => {
		assert.deepEqual(texts([user, send("s1", MSG), ack("s1"), asst("a2", [card])]), [MSG.split("```\n\n")[0] + "```"]);
	});
	it("a message ending in something the card does not ask stays whole", () => {
		const other = MSG.replace(/Look at the tree.*$/s, "Take your time; the scout rule comes back in week three.");
		assert.deepEqual(texts([user, send("s1", other), ack("s1"), asst("a2", [card])]), [other]);
	});
});
