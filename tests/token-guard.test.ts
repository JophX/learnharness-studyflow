/** The token boundary: the tool-result ceiling (also at the wire seam) and the per-chat cost meter. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHAT_TOKENS_WARN, TOOL_RESULT_MAX_CHARS, TURN_TOKENS_WARN, capToolResultContent, capToolResultText, cumulativeBefore, meterTurn, turnTokens } from "../src/core/token-guard.ts";
import { toLlmMessages } from "../src/core/native-messages.ts";
import { meterEntry } from "../src/server/token-meter.ts";

describe("tool-result ceiling", () => {
	it("leaves a result under the ceiling untouched (same string, same array)", () => {
		assert.equal(capToolResultText("short"), "short");
		const c = [{ type: "text", text: "x".repeat(TOOL_RESULT_MAX_CHARS) }];
		assert.equal(capToolResultContent(c), c);
	});
	it("cuts an oversized result to the ceiling plus a short note", () => {
		const big = ("line of text\n").repeat(5000);
		const out = capToolResultText(big);
		assert.ok(out.length < TOOL_RESULT_MAX_CHARS + 250);
		assert.match(out, /\[cut: this result was \d+ tokens, over the 6000-token limit/);
	});
	it("caps text parts and keeps images", () => {
		const out = capToolResultContent([{ type: "image" }, { type: "text", text: "y".repeat(100_000) }]);
		assert.equal(out[0]!.type, "image");
		assert.ok(out[1]!.text!.length < TOOL_RESULT_MAX_CHARS + 250);
	});
	it("applies at the wire seam only: toLlmMessages cuts, the record message is not mutated", () => {
		const text = "z".repeat(100_000);
		const msgs = [
			{ role: "user", content: "hi", timestamp: 1, id: "u" },
			{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }], stopReason: "toolUse", timestamp: 2, id: "a" },
			{ role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text }], isError: false, timestamp: 3, id: "t" },
		];
		const wire = toLlmMessages(msgs as never) as { role: string; content: { text: string }[] }[];
		const r = wire.find((m) => m.role === "toolResult")!;
		assert.ok(r.content[0]!.text.length < TOOL_RESULT_MAX_CHARS + 250);
		assert.equal((msgs[2]!.content as { text: string }[])[0]!.text.length, 100_000);
	});
});

describe("cost meter", () => {
	const step = (n: number) => ({ inputTokens: 2, cacheReadTokens: n, cacheWriteTokens: 5, outputTokens: 3 });
	it("sums input + cacheRead + cacheWrite + output over the steps", () => assert.equal(turnTokens([step(90), step(190)]), 100 + 200));
	it("is quiet for a healthy turn", () => assert.deepEqual(meterTurn(300_000, [step(150_000)]).warnings, []));
	it("warns when one turn passes the turn bound", () => {
		const r = meterTurn(0, [step(TURN_TOKENS_WARN)]);
		assert.equal(r.warnings.length, 1);
		assert.match(r.warnings[0]!, /one turn used/);
	});
	it("warns once when the chat crosses its bound, and again at each further million", () => {
		const s = [step(100_000)];
		assert.equal(meterTurn(CHAT_TOKENS_WARN - 50_000, s).warnings.length, 1);
		assert.equal(meterTurn(CHAT_TOKENS_WARN + 100_000, s).warnings.length, 0);
		assert.equal(meterTurn(CHAT_TOKENS_WARN + 950_000, s).warnings.length, 1);
	});
	it("reads the running total from the last snapshot, or folds older logs", () => {
		assert.equal(cumulativeBefore(undefined), 0);
		assert.equal(cumulativeBefore([{ steps: [step(90)] }, { steps: [step(90)] }]), 200);
		assert.equal(cumulativeBefore([{ steps: [step(90)] }, { cumulativeTokens: 777, steps: [] }]), 777);
	});
	it("meterEntry records tokens and cumulative on the entry and alerts once per breach", () => {
		let alerts = 0;
		const base = { id: "t", messageId: "m", at: "", model: "x", steps: [step(TURN_TOKENS_WARN)] } as never;
		const e = meterEntry("chat_x", [{ cumulativeTokens: 1000, steps: [] }] as never, base, () => alerts++);
		assert.equal(e.cumulativeTokens, 1000 + TURN_TOKENS_WARN + 10);
		assert.equal(e.tokens, TURN_TOKENS_WARN + 10);
		assert.equal(alerts, 1);
		meterEntry("chat_x", [], { ...(base as object), steps: [step(10)] } as never, () => alerts++);
		assert.equal(alerts, 1);
	});
});
