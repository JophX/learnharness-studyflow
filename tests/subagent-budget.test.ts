/**
 * A sub-agent's turn budget counts model work, not replays; a research run always ends with a brief
 * (10 Nov 2026: "RESEARCH BRIEF FAILED - the researcher produced no text" after 3 real calls, because the Claude CLI's
 * batched tool calls came back as zero-token replay turns and spent the 12-turn budget).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";
import { isReplayTurn, runSubagent } from "../src/agent/subagents/pi-run.ts";
import { partialBrief, researchDigest, researchTrail, runResearcherAgent } from "../src/agent/subagents/researcher.ts";
import type { PiEngine } from "../src/agent/models.ts";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const paid = { ...zero, input: 10, output: 200, totalTokens: 210 };

/** An engine that plays the scripted messages with exactly the usage given (the faux provider invents its own). */
function engine(script: { message: AssistantMessage; usage: typeof zero }[]): PiEngine & { calls: number } {
	const queue = [...script];
	const out = {
		calls: 0,
		model: { id: "scripted", api: "faux", provider: "faux", name: "scripted", reasoning: false, input: ["text"], cost: zero, contextWindow: 100000, maxTokens: 8000 } as never,
		streamFn: (() => {
			out.calls++;
			const s = createAssistantMessageEventStream();
			const next = queue.shift();
			const message = next ? ({ ...next.message, usage: next.usage } as AssistantMessage) : ({ ...fauxAssistantMessage("", { stopReason: "stop" }), usage: zero } as AssistantMessage);
			queueMicrotask(() => s.push({ type: "done", reason: message.stopReason, message } as never));
			return s;
		}) as never,
	};
	return out as never;
}
const call = (n: number, name = "web_search", args: Record<string, string> = { query: `q${n}` }) => fauxAssistantMessage([fauxToolCall(name, args, { id: `c${n}` })], { stopReason: "toolUse" });

describe("replay turns do not spend the budget", () => {
	it("isReplayTurn: tool use with no usage at all", () => {
		assert.equal(isReplayTurn({ stopReason: "toolUse", usage: zero }), true);
		assert.equal(isReplayTurn({ stopReason: "toolUse", usage: paid }), false);
		assert.equal(isReplayTurn({ stopReason: "stop", usage: zero }), false);
	});

	it("a run of 1 paid call + 8 replays still reaches its closing text within maxTurns 3", async () => {
		const script = [
			{ message: call(1), usage: paid },
			...Array.from({ length: 8 }, (_, i) => ({ message: call(i + 2), usage: zero })),
			{ message: fauxAssistantMessage([fauxText("The answer.")]), usage: paid },
		];
		const eng = engine(script);
		const noSearch = { name: "web_search", label: "s", description: "s", parameters: { type: "object", properties: { query: { type: "string" } } } as never, execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }) };
		const r = await runSubagent([noSearch as never], { role: "researcher", prompt: "go", engine: eng, systemPrompt: "x", maxTurns: 3 });
		assert.equal(r.text, "The answer.");
	});
});

describe("a research run always ends with a brief", () => {
	const search = () => ({ id: "tavily" as const, async search() { return [{ title: "T", url: "https://example.com/a", snippet: "s" }]; } });

	it("a budget spent on real calls with no closing text gets one wrap-up call, never more", async () => {
		const real = Array.from({ length: 12 }, (_, i) => ({ message: call(i + 1), usage: paid }));
		const wrap = { message: fauxAssistantMessage([fauxText("## Summary\nWrapped up. [A](https://example.com/a)")]), usage: paid };
		const eng = engine([...real, wrap]);
		const brief = await runResearcherAgent("which paper?", { engine: eng, search });
		assert.match(brief, /Wrapped up/);
		assert.equal(eng.calls, 13, "12 turns, one wrap-up call, nothing retried");
	});

	it("when the wrap-up also returns nothing, the brief is a plain partial listing of what was looked at", async () => {
		const real = Array.from({ length: 12 }, (_, i) => ({ message: call(i + 1), usage: paid }));
		const eng = engine(real);
		const brief = await runResearcherAgent("which paper?", { engine: eng, search });
		assert.match(brief, /## Summary/);
		assert.match(brief, /q1/);
		assert.match(brief, /Nothing below has been checked/);
		assert.equal(eng.calls, 13);
	});

	it("a run that ends on a length stop is not asked again", async () => {
		const cut = { message: fauxAssistantMessage([fauxText("The brief starts and")], { stopReason: "length" }), usage: paid };
		const eng = engine([{ message: call(1), usage: paid }, cut]);
		const brief = await runResearcherAgent("q", { engine: eng, search });
		assert.match(brief, /starts and/);
		assert.equal(eng.calls, 2);
	});
});

describe("partial brief pieces", () => {
	it("trail and digest read the run's own messages; the partial brief is never empty", () => {
		const msgs = [
			{ role: "assistant", content: [{ type: "toolCall", id: "1", name: "web_search", arguments: { query: "mb papers" } }, { type: "toolCall", id: "2", name: "web_fetch", arguments: { url: "https://x.test/p" } }] },
			{ role: "toolResult", toolName: "web_search", content: [{ type: "text", text: "1. Paper A" }] },
		] as never[];
		assert.deepEqual(researchTrail(msgs), { searches: ["mb papers"], urls: ["https://x.test/p"] });
		assert.match(researchDigest(msgs), /Paper A/);
		assert.equal(researchDigest([]), "");
		const out = partialBrief("q", { searches: [], urls: [] }, "why");
		assert.match(out, /No page was opened/);
		assert.match(out, /No search was made/);
	});
});

describe("a length stop with no text", () => {
	it("goes straight to the partial listing, with no further model call", async () => {
		const search = () => ({ id: "tavily" as const, async search() { return []; } });
		const cut = { message: fauxAssistantMessage([], { stopReason: "length" }), usage: paid };
		const eng = engine([{ message: call(1), usage: paid }, cut]);
		const brief = await runResearcherAgent("q", { engine: eng, search });
		assert.match(brief, /cut off/);
		assert.equal(eng.calls, 2);
	});
});
