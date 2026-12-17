// THE VISIBLE-REPLY INVARIANT (8 Nov 2026): a learner's message once got a thinking-only reply and the chat showed
// nothing. A turn that leaves the learner nothing to see must be caught by the same view the chat renders with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { leavesLearnerNothing } from "../src/core/visible-reply.ts";
import { endsUnanswered } from "../src/core/input-events.ts";

const base = { api: "claude-code-cli", provider: "claude-code", model: "haiku", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 1 };
const assistant = (content: unknown[], stopReason = "stop", id = "msg_a") => ({ ...base, id, role: "assistant", content, stopReason }) as never;

test("the 8 Nov record: a thinking-only reply leaves the learner nothing", () => {
	// Verbatim shape of chat_mw719hh4's reply to "man, i missed the whole week".
	assert.equal(leavesLearnerNothing([assistant([{ type: "thinking", thinking: "" }])]), true);
});

test("blank text is nothing too", () => {
	assert.equal(leavesLearnerNothing([assistant([{ type: "thinking", thinking: "x" }, { type: "text", text: "  \n" }])]), true);
});

test("prose, send_to_user and a question each count as a reply", () => {
	assert.equal(leavesLearnerNothing([assistant([{ type: "text", text: "A missed week is recoverable." }])]), false);
	assert.equal(leavesLearnerNothing([assistant([{ type: "toolCall", id: "t1", name: "send_to_user", arguments: { message: "Here is the week." } }], "toolUse")]), false);
	assert.equal(leavesLearnerNothing([assistant([{ type: "toolCall", id: "t2", name: "ask_user_question", arguments: { question: "Which first?", options: [{ label: "MB" }, { label: "CG" }] } }], "toolUse")]), false);
});

test("a failed or stopped reply already shows its own banner, and a turn with no reply is not this check's case", () => {
	assert.equal(leavesLearnerNothing([assistant([{ type: "thinking", thinking: "" }], "error")]), false);
	assert.equal(leavesLearnerNothing([assistant([], "aborted")]), false);
	assert.equal(leavesLearnerNothing([]), false);
});

test("a record ending in the learner's message is unanswered; a reply or an answer tail is not", () => {
	const user = { id: "u1", role: "user", content: "man, i missed the whole week", timestamp: 1 } as never;
	assert.equal(endsUnanswered([user]), true);
	assert.equal(endsUnanswered([user, assistant([{ type: "text", text: "Here is your week." }])]), false);
	const answer = { id: "tr", role: "toolResult", toolCallId: "q", toolName: "ask_user_question", content: [], isError: false, timestamp: 2 } as never;
	assert.equal(endsUnanswered([user, answer]), false, "an answer tail resumes through needsContinuation");
	assert.equal(endsUnanswered([]), false);
});

test("only internal file reads, then an empty end, is still nothing", () => {
	const call = assistant([{ type: "toolCall", id: "r1", name: "read", arguments: { path: "notes.md" } }], "toolUse", "msg_1");
	const result = { id: "tr1", role: "toolResult", toolCallId: "r1", toolName: "read", content: [{ type: "text", text: "..." }], isError: false, timestamp: 2 } as never;
	assert.equal(leavesLearnerNothing([call, result, assistant([{ type: "thinking", thinking: "" }], "stop", "msg_2")]), true);
});
