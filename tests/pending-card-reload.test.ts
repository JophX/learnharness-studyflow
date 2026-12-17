/** G-19 (F-D-05): a record holding an unanswered question must give the card back after reload. The pending
 *  question is rebuilt from the saved messages alone (no client state), in both the native and the projected view. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";

const { pendingQuestionOf, newUserMessage, newAnswerResult } = await import("../src/core/native-messages.ts");
const { findPendingToolCall } = await import("../src/core/pending.ts");
const { projectView } = await import("../src/core/view.ts");

const valid = { type: "check", nodeId: "n1", question: "Which is even?", options: [{ label: "2", value: "a" }, { label: "3", value: "b" }], correctAnswer: "a", explanation: "2 is divisible by 2." };
const asked = (stopReason = "toolUse"): LhMessage => ({
	id: "msg_a1", role: "assistant", api: "openai-completions", provider: "x", model: "x", stopReason, timestamp: 1,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	content: [{ type: "text", text: "Try this." }, { type: "toolCall", id: "call_1", name: "quiz", arguments: valid }],
} as unknown as LhMessage);

test("a record with an unanswered question has a pending card after reload", () => {
	const record = JSON.parse(JSON.stringify([newUserMessage("teach me"), asked()])) as LhMessage[];
	const pending = pendingQuestionOf(record);
	assert.equal(pending?.toolCallId, "call_1");
	assert.ok(findPendingToolCall(projectView(record), pending), "the projected view must carry the pending call");
});

test("once answered, the card is gone", () => {
	const record = [newUserMessage("teach me"), asked(), newAnswerResult("call_1", "quiz", { selected: "a", correct: true })];
	assert.equal(pendingQuestionOf(record), null);
});

const later = (id: string, content: unknown[], stopReason = "stop"): LhMessage => ({ ...(asked() as object), id, stopReason, content } as unknown as LhMessage);

test("a later message without a question (a wake, a resend, an empty reply) never drops the pending card", async () => {
	const { toLlmMessages, INTERRUPTED_TEXT } = await import("../src/core/native-messages.ts");
	for (const tail of [
		later("msg_a2", [{ type: "text", text: "Here is that again." }]),
		later("msg_a3", [{ type: "thinking", thinking: "nothing shown" }]),
		later("msg_a4", [], "error"),
	]) {
		const record = JSON.parse(JSON.stringify([newUserMessage("teach me"), asked(), tail])) as LhMessage[];
		assert.equal(pendingQuestionOf(record)?.toolCallId, "call_1", `still pending after ${tail.id}`);
		assert.ok(findPendingToolCall(projectView(record), pendingQuestionOf(record)));
	}
	// A newer question supersedes it: only the newer one is pending.
	const newer = later("msg_a5", [{ type: "toolCall", id: "call_2", name: "quiz", arguments: valid }], "toolUse");
	assert.equal(pendingQuestionOf([newUserMessage("teach me"), asked(), later("msg_a2", [{ type: "text", text: "x" }]), newer])?.toolCallId, "call_2");
	// The late answer is valid on the wire: one interrupted result right after the call, the answer later as the learner's words.
	const record = [newUserMessage("teach me"), asked(), later("msg_a2", [{ type: "text", text: "Here is that again." }]), newAnswerResult("call_1", "quiz", { selected: "a", correct: true })];
	assert.equal(pendingQuestionOf(record), null, "answered at last");
	const wire = toLlmMessages(record as never) as Array<{ role: string; toolCallId?: string; content: unknown }>;
	const results = wire.filter((m) => m.role === "toolResult" && m.toolCallId === "call_1");
	assert.equal(results.length, 1, "never two results for one call");
	assert.ok(JSON.stringify(results[0]!.content).includes(JSON.stringify(INTERRUPTED_TEXT).slice(1, 21)));
	assert.equal(wire[wire.indexOf(results[0]!) - 1]!.role, "assistant", "the result sits right after its call");
	assert.match(JSON.stringify(wire[wire.length - 1]!.content), /answered your earlier quiz question/);
});

test("C1: once the learner types any message after the card, the dock no longer shows it as pending", () => {
	const record = [newUserMessage("teach me"), asked()];
	assert.equal(pendingQuestionOf(record)?.toolCallId, "call_1");
	assert.equal(pendingQuestionOf([...record, newUserMessage("10 divided by 2.8, so 3.6")]), null);
	// A newer card after that message is pending again.
	const newer = later("msg_a9", [{ type: "toolCall", id: "call_9", name: "quiz", arguments: valid }], "toolUse");
	assert.equal(pendingQuestionOf([...record, newUserMessage("typed"), newer])?.toolCallId, "call_9");
});
