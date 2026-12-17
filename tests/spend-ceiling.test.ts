/** The global spend ceiling and the weighted run budget in the call guard (13 Nov: a plan looped on paid calls overnight-style,
 *  97 calls, and no rule could see what it cost): read from the ledger, so a restart or another process does not reset it. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-spend-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_SPEND_HOUR_CEILING = "100000";
process.env.LH_SPEND_DAY_CEILING = "300000";
process.env.LH_RUN_BUDGET = "50000";
const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
const guard = await import("../src/agent/call-guard.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const model = { id: "opus", api: "faux", provider: "faux" } as never;
const ctx = (text: string) => ({ systemPrompt: "s", messages: [{ role: "user", content: text, timestamp: 1 }] }) as never;
/** An engine whose every call reports `usage`, counting the calls that reached it. */
function engine(usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }, background: boolean) {
	let calls = 0;
	const inner = (() => {
		calls++;
		const s = createAssistantMessageEventStream();
		const message = { role: "assistant", content: [{ type: "text", text: "ok" }], api: "faux", provider: "faux", model: "opus", stopReason: "stop", timestamp: Date.now(),
			usage: { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
		queueMicrotask(() => s.push({ type: "done", reason: "stop", message } as never));
		return s;
	}) as never;
	return { stream: guard.guardCalls(inner, background), calls: () => calls };
}
const result = (s: unknown) => (s as { result(): Promise<{ stopReason: string; errorMessage?: string }> }).result();
const alerts = () => { try { return fs.readFileSync(guard.alertsFile(), "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
/** Lines another process (or this one before a restart) wrote to the ledger. */
const prior = (rows: object[]) => { fs.mkdirSync(path.dirname(guard.ledgerFile()), { recursive: true }); fs.appendFileSync(guard.ledgerFile(), rows.map((r) => JSON.stringify(r) + "\n").join("")); };
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const reset = () => { fs.rmSync(guard.ledgerFile(), { force: true }); fs.rmSync(guard.alertsFile(), { force: true }); };

describe("what a call costs", () => {
	it("weighs input 1, cache write 1.25, cache read 0.1, output 5, times the model (Sonnet 0.6, Haiku 0.2, unknown as Opus)", () => {
		const t = { inputTokens: 1000, cacheWriteTokens: 1000, cacheReadTokens: 1000, outputTokens: 1000 };
		assert.equal(guard.callCost(t, "opus"), 7350);
		assert.equal(guard.callCost(t, "claude-sonnet-4-5"), Math.round(7350 * 0.6));
		assert.equal(guard.callCost(t, "haiku"), Math.round(7350 * 0.2));
		assert.equal(guard.callCost(t, "some-new-model"), 7350);
		// The 13 Nov MB loop's rounds: 147k output and 2.5M cache read cost far more than the output alone said.
		assert.ok(guard.callCost({ outputTokens: 147_000, cacheReadTokens: 2_500_000 }, "opus") > 147_000 * 5);
	});
});

describe("the global spend ceiling", () => {
	beforeEach(reset);
	it("over the hour ceiling (from ledger lines it did not write: a restart, another process) background calls are refused, with one alert line each", async () => {
		prior([{ at: ago(10 * 60_000), feature: "setup:plan", model: "opus", outputTokens: 30_000 }]); // 150k > 100k
		const bg = engine({ output: 10 }, true);
		const r = await result(guard.withFeature("setup:plan", "setup:x:plan", () => bg.stream(model, ctx("a"), {} as never)));
		assert.equal(r.errorMessage, guard.SPEND_CEILING_MESSAGE);
		assert.match(r.errorMessage!, /usage limit/, "a setup stage shows it as a usage pause");
		assert.equal(bg.calls(), 0, "the model was not called");
		const unscoped = await result(bg.stream(model, ctx("b"), { sessionId: "s1" } as never));
		assert.equal(unscoped.errorMessage, guard.SPEND_CEILING_MESSAGE);
		const lines = alerts();
		assert.equal(lines.length, 2);
		assert.match(lines[0]!, /spend ceiling \(hour\): refused setup:plan/);
		const ledger = fs.readFileSync(guard.ledgerFile(), "utf8");
		assert.match(ledger, /refused-spend-ceiling/);
	});
	it("the learner's own chat turn is never refused, but a warning is recorded; background work through the chat engine is refused", async () => {
		prior([{ at: ago(60_000), feature: "lesson-plan", model: "opus", outputTokens: 30_000 }]);
		const chat = engine({ output: 10 }, false);
		const r = await result(chat.stream(model, ctx("hi"), { sessionId: "chat-1" } as never));
		assert.equal(r.stopReason, "stop");
		assert.equal(chat.calls(), 1);
		assert.match(alerts().join("\n"), /learner's own chat turn went ahead/);
		const inside = await result(guard.withFeature("compaction", "compaction:chat-1", () => chat.stream(model, ctx("sum"), {} as never)));
		assert.equal(inside.errorMessage, guard.SPEND_CEILING_MESSAGE, "a summary is background work, whatever engine it uses");
		assert.equal(chat.calls(), 1);
	});
	it("the day ceiling holds when the hour is quiet, and calls older than a day do not count", async () => {
		prior([{ at: ago(5 * 3600_000), feature: "background", model: "opus", outputTokens: 70_000 }]); // 350k in the day, 0 in the hour
		const bg = engine({ output: 10 }, true);
		assert.equal((await result(bg.stream(model, ctx("c"), { sessionId: "s2" } as never))).errorMessage, guard.SPEND_CEILING_MESSAGE);
		assert.match(alerts()[0]!, /spend ceiling \(day\)/);
		reset();
		prior([{ at: ago(25 * 3600_000), feature: "background", model: "opus", outputTokens: 70_000 }]);
		assert.equal((await result(bg.stream(model, ctx("d"), { sessionId: "s3" } as never))).stopReason, "stop");
	});
	it("the call that crosses a ceiling writes one 'crossed' line, and the next background call is refused", async () => {
		prior([{ at: ago(60_000), feature: "background", model: "opus", outputTokens: 18_000 }]); // 90k of 100k
		const bg = engine({ output: 3000 }, true); // 15k: crosses
		assert.equal((await result(bg.stream(model, ctx("e"), { sessionId: "s4" } as never))).stopReason, "stop");
		const crossed = alerts().filter((l) => /crossed/.test(l));
		assert.equal(crossed.length, 1);
		assert.match(crossed[0]!, /spend ceiling \(hour\) crossed/);
		assert.equal((await result(bg.stream(model, ctx("f"), { sessionId: "s5" } as never))).errorMessage, guard.SPEND_CEILING_MESSAGE);
		assert.equal(bg.calls(), 1);
	});
	it("no sound and no notification of its own: the guard only writes the alerts file", () => {
		const text = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "agent", "call-guard.ts"), "utf8");
		assert.doesNotMatch(text, /child_process|powershell|SoundPlayer|\[console\]::beep|notif(y|ication)\(/i);
	});
});

describe("the run budget", () => {
	beforeEach(reset);
	it("counts the weighted cost, not output only: cache reads alone can spend it", async () => {
		const bg = engine({ cacheRead: 400_000 }, true); // 40k a call, 0 output
		await guard.withFeature("lesson-plan", "lesson-plan:k1", async () => {
			assert.equal((await result(bg.stream(model, ctx("1"), {} as never))).stopReason, "stop");
			assert.equal((await result(bg.stream(model, ctx("2"), {} as never))).stopReason, "stop");
			assert.equal((await result(bg.stream(model, ctx("3"), {} as never))).errorMessage, guard.OVER_BUDGET_MESSAGE);
		});
		assert.equal(bg.calls(), 2);
		assert.match(alerts().join("\n"), /run budget: refused lesson-plan/);
	});
	it("a resumed run keeps what it spent, also when the spending was written before a restart; a new run starts fresh", async () => {
		const start = ago(30 * 60_000);
		prior([
			{ at: ago(20 * 60_000), feature: "setup:plan", model: "opus", outputTokens: 6_000, run: "setup:mb:plan", runStart: start },
			{ at: ago(10 * 60_000), feature: "setup:plan", model: "opus", outputTokens: 6_000, run: "setup:mb:plan", runStart: start },
		]); // 60k of 50k
		const bg = engine({ output: 10 }, true);
		const resumed = await result(guard.withFeature("setup:plan", "setup:mb:plan", () => bg.stream(model, ctx("r"), {} as never), { resume: true }));
		assert.equal(resumed.errorMessage, guard.OVER_BUDGET_MESSAGE, "pressing Resume buys no fresh budget");
		assert.equal(bg.calls(), 0);
		const fresh = await result(guard.withFeature("setup:plan", "setup:mb:plan", () => bg.stream(model, ctx("n"), {} as never)));
		assert.equal(fresh.stopReason, "stop");
		const last = fs.readFileSync(guard.ledgerFile(), "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
		assert.equal(last.run, "setup:mb:plan");
		assert.notEqual(last.runStart, start);
		assert.equal(typeof last.cost, "number");
	});
});
