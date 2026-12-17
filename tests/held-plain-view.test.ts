/** A refused send_to_user does not hide the plain reply after it; held plain text is hidden until restored (12 Nov). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { projectView } from "../src/core/view.ts";
import { restoreHeldPlain } from "../src/agent/tools/send-to-user.ts";

const user = { id: "u1", role: "user", content: "explain it", timestamp: 1 };
const sendCall = { type: "toolCall", id: "c1", name: "send_to_user", arguments: { message: "Draft that gets held." } };
const heldResult = { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "send_to_user", isError: true, content: [{ type: "text", text: "Not shown" }], details: { held: true }, timestamp: 3 };
const texts = (view: ReturnType<typeof projectView>) => view.filter((m) => m.role === "assistant").flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => (p as { text: string }).text);

describe("held send_to_user then plain reply", () => {
	it("shows the plain reply", () => {
		const view = projectView([
			user,
			{ id: "a1", role: "assistant", content: [sendCall], stopReason: "toolUse", timestamp: 2 },
			heldResult,
			{ id: "a2", role: "assistant", content: [{ type: "text", text: "Here is the real reply." }], stopReason: "stop", timestamp: 4 },
		] as never);
		assert.deepEqual(texts(view), ["Here is the real reply."]);
	});
	it("still hides the closing remark after a delivered send_to_user", () => {
		const view = projectView([
			user,
			{ id: "a1", role: "assistant", content: [sendCall], stopReason: "toolUse", timestamp: 2 },
			{ ...heldResult, isError: false, details: null },
			{ id: "a2", role: "assistant", content: [{ type: "text", text: "I gave you the short version." }], stopReason: "stop", timestamp: 4 },
		] as never);
		assert.deepEqual(texts(view), ["Draft that gets held."]);
	});
});

describe("held plain text", () => {
	const held = { id: "a1", role: "assistant", content: [{ type: "text", text: "Two? Questions?" }], stopReason: "stop", heldPlain: true, timestamp: 2 };
	it("is hidden from the view", () => {
		assert.deepEqual(texts(projectView([user, held] as never)), []);
	});
	it("is restored when no resend came, kept hidden when one did", () => {
		const a = { ...held };
		assert.equal(restoreHeldPlain([user, a]), 1);
		assert.equal(a.heldPlain, false);
		const b = { ...held };
		const sent = { id: "r", role: "toolResult", toolName: "send_to_user", toolCallId: "c", isError: false };
		assert.equal(restoreHeldPlain([user, b, { id: "a3", role: "assistant", content: [sendCall] }, sent]), 0);
		assert.equal(b.heldPlain, true);
	});
});
