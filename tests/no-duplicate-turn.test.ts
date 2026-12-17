/** One turn never posts the same assistant text twice; the tab title follows the chat title; the ledger records input and cache tokens. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-nodup-"));
process.env.LH_DATA_DIR = DATA;
const { projectView } = await import("../src/core/view.ts");
const { tabTitleOf } = await import("../src/core/tab-title.ts");
const guard = await import("../src/agent/call-guard.ts");
const { fauxAssistantMessage, createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const asst = (id: string, content: unknown[], stopReason = "toolUse") => ({ id, role: "assistant", content, stopReason, timestamp: 1 }) as never;
const text = "Switching to MB. The paper is still open.\n\nPick a topic.";
const ask = { type: "toolCall", id: "q1", name: "ask_user_question", arguments: { question: "Which?" } };
const texts = (m: unknown[]) => projectView(m as never).flatMap((v) => v.parts).filter((p) => p.type === "text").map((p) => (p as { text: string }).text);

describe("no turn posts the same text twice", () => {
	it("text, a rejected question, then the same words through send_to_user: shown once", () => {
		const msgs = [
			{ id: "u1", role: "user", content: "ok now let's do MB instead", timestamp: 1 } as never,
			asst("a1", [{ type: "text", text }, ask]),
			{ id: "r1", role: "toolResult", toolCallId: "q1", toolName: "ask_user_question", content: [{ type: "text", text: "Not asked yet" }], isError: true, timestamp: 1 } as never,
			asst("a2", [{ type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: text } }]),
		];
		assert.deepEqual(texts(msgs), ["ok now let's do MB instead", text]);
	});
	it("a held send is never shown, and loose text after a delivered send_to_user is not a second bubble", () => {
		const held = { id: "r1", role: "toolResult", toolCallId: "s1", toolName: "send_to_user", content: [{ type: "text", text: "Not shown: first lesson turn ends with a question." }], isError: true, timestamp: 1 } as never;
		const okay = { id: "r2", role: "toolResult", toolCallId: "s2", toolName: "send_to_user", content: [{ type: "text", text: "Message received for display." }], isError: false, timestamp: 1 } as never;
		const msgs = [
			{ id: "u1", role: "user", content: "okay, let's pick a paper.", timestamp: 1 } as never,
			asst("a1", [{ type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: "Which area interests you?" } }]),
			held,
			asst("a2", [{ type: "toolCall", id: "s2", name: "send_to_user", arguments: { message: "Picking a paper starts with the rubric." } }]),
			okay,
			asst("a3", [{ type: "text", text: "Tell me how your scout rule works." }], "stop"),
		];
		assert.deepEqual(texts(msgs), ["okay, let's pick a paper.", "Picking a paper starts with the rubric."]);
	});
	it("the same words in a later turn (after the learner answers) still show", () => {
		const msgs = [
			asst("a1", [{ type: "text", text: "Same." }], "stop"),
			{ id: "u2", role: "user", content: "again", timestamp: 1 } as never,
			asst("a2", [{ type: "text", text: "Same." }], "stop"),
		];
		assert.deepEqual(texts(msgs), ["Same.", "again", "Same."]);
	});
});

describe("tab title", () => {
	it("follows the chat title, without a kind prefix", () => {
		assert.equal(tabTitleOf("Catch-up: Paper selection"), "Paper selection · Learning Harness");
		assert.equal(tabTitleOf(undefined), "Session · Learning Harness");
	});
});

describe("usage ledger", () => {
	it("records input and cache tokens, and marks a replayed tool step as a continuation", async () => {
		const model = { id: "faux-1", api: "faux", provider: "faux" } as never;
		const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		const replies = [{ input: 2, output: 446, cacheRead: 50236, cacheWrite: 1386 }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }];
		// the faux provider invents its own usage numbers, so this inner stream reports exactly the ones the test sets
		const inner = (() => {
			const s = createAssistantMessageEventStream();
			const message = { ...fauxAssistantMessage("x", { stopReason: "toolUse" }), usage: { ...replies.shift()!, totalTokens: 0, cost: zero } };
			queueMicrotask(() => s.push({ type: "done", reason: "toolUse", message } as never));
			return s;
		}) as never;
		const stream = guard.guardCalls(inner, true);
		const ctx = (t: string) => ({ systemPrompt: "s", messages: [{ role: "user", content: t, timestamp: 1 }] }) as never;
		await (stream(model, ctx("a"), { sessionId: "s" } as never) as never as { result(): Promise<unknown> }).result();
		await (stream(model, ctx("b"), { sessionId: "s" } as never) as never as { result(): Promise<unknown> }).result();
		const lines = fs.readFileSync(guard.ledgerFile(), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		assert.equal(lines[0].inputTokens, 2);
		assert.equal(lines[0].cacheReadTokens, 50236);
		assert.equal(lines[0].cacheWriteTokens, 1386);
		assert.equal(lines[0].outputTokens, 446);
		assert.equal(lines[0].continuation, undefined);
		assert.equal(lines[1].continuation, true);
	});
});
