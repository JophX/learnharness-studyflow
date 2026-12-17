/** The model's closing remark after send_to_user ("I've given you the short version...") renders as reasoning, never as text. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { projectView } from "../src/core/view.ts";

const asst = (id: string, content: unknown[], stopReason = "toolUse") => ({ id, role: "assistant", content, stopReason, timestamp: 1 }) as never;
const msgs = [
	{ id: "u1", role: "user", content: "teach me", timestamp: 1 } as never,
	asst("a1", [{ type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: "The lesson text." } }]),
	{ id: "r1", role: "toolResult", toolCallId: "s1", toolName: "send_to_user", content: [{ type: "text", text: "Message received for display." }], isError: false, timestamp: 1 } as never,
	asst("a2", [{ type: "text", text: "I have given you the short version. Say go." }], "stop"),
];

describe("closing narration after send_to_user", () => {
	it("is a reasoning part, not text", () => {
		const parts = projectView(msgs).flatMap((m) => m.parts);
		const texts = parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text);
		assert.deepEqual(texts, ["teach me", "The lesson text."]);
		assert.ok(parts.some((p) => p.type === "reasoning" && (p as { text: string }).text.includes("short version")));
	});
	it("a plain reply with no earlier send_to_user is still text", () => {
		const parts = projectView([msgs[0]!, asst("a3", [{ type: "text", text: "Plain answer." }], "stop")]).flatMap((m) => m.parts);
		assert.ok(parts.some((p) => p.type === "text" && (p as { text: string }).text === "Plain answer."));
	});
});
