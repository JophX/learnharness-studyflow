/** The central model-call guard: a length stop is never repeated, the wall cap, the per-run budget, the ledger; and no file may reach a model around it. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-guard-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_TURN_MAX_MS = "150";
process.env.LH_RUN_OUTPUT_BUDGET = "1000";
const { createFauxCore, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
const guard = await import("../src/agent/call-guard.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
const model = faux.getModel();
const ctx = (text: string) => ({ systemPrompt: "s", messages: [{ role: "user", content: text, timestamp: 1 }] }) as never;
const ledgerLines = () => fs.readFileSync(guard.ledgerFile(), "utf8").trim().split("\n").map((l) => JSON.parse(l));

function engine(steps: unknown[]) {
	faux.setResponses(steps as never);
	let calls = 0;
	const inner = ((m: never, c: never, o: never) => { calls++; return faux.streamSimple(m, c, o); }) as never;
	return { stream: guard.guardCalls(inner, true), calls: () => calls };
}
const finish = (s: { result(): Promise<{ stopReason: string; errorMessage?: string }> }) => s.result();

describe("the central call guard", () => {
	it("refuses a call that stopped on the output limit when it is sent again unchanged", async () => {
		const e = engine([() => fauxAssistantMessage("x", { stopReason: "length" })]);
		const first = await finish(e.stream(model, ctx("same"), { sessionId: "a" } as never) as never);
		assert.equal(first.stopReason, "length");
		const again = await finish(e.stream(model, ctx("same"), { sessionId: "a" } as never) as never);
		assert.equal(again.stopReason, "error");
		assert.equal(again.errorMessage, guard.CUT_OFF_AGAIN_MESSAGE);
		assert.equal(e.calls(), 1, "the model was not called the second time");
		faux.setResponses([() => fauxAssistantMessage("ok")] as never);
		const changed = await finish(e.stream(model, ctx("different"), { sessionId: "a" } as never) as never);
		assert.equal(changed.stopReason, "stop");
	});
	it("a lesson-plan run is over after a length stop: no second call of any shape", async () => {
		const e = engine([() => fauxAssistantMessage("x", { stopReason: "length" })]);
		const inside = await guard.withFeature("lesson-plan", "lesson-plan:k2", async () => {
			faux.setResponses([() => fauxAssistantMessage("x", { stopReason: "length" })] as never);
			await finish(e.stream(model, ctx("c"), { sessionId: "q" } as never) as never);
			return finish(e.stream(model, ctx("d-smaller-ask"), { sessionId: "q" } as never) as never);
		});
		assert.equal(inside.errorMessage, guard.CUT_OFF_AGAIN_MESSAGE);
		const rows = ledgerLines().filter((l) => l.session === "q");
		assert.deepEqual(rows.map((r) => r.stop), ["length", "refused-after-length"]);
	});
	it("the planner has its own output cap, above a low generic setting, and no length-retry note", async () => {
		const { maxOutputTokensFor } = await import("../src/agent/claude-code/stream.ts");
		assert.equal(maxOutputTokensFor("lesson-plan", "8000"), "32000");
		assert.equal(maxOutputTokensFor("lesson-plan", "64000"), "64000");
		assert.equal(maxOutputTokensFor("chat", "8000"), "8000");
		assert.equal(maxOutputTokensFor(undefined, undefined), "64000");
		assert.ok(!/lengthNote|LENGTH_NOTE/.test(fs.readFileSync("src/server/lesson-plan/index.ts", "utf8")), "the planner never asks again after a length stop");
	});
	it("ends a call that streams past the wall cap", async () => {
		const e = engine([(_c: unknown, o?: { signal?: AbortSignal }) => new Promise((resolve) => { const t = setTimeout(() => resolve(fauxAssistantMessage("late")), 5000); o?.signal?.addEventListener("abort", () => { clearTimeout(t); resolve(fauxAssistantMessage("late")); }); })]);
		const t0 = Date.now();
		const r = await finish(e.stream(model, ctx("slow"), { sessionId: "b" } as never) as never);
		assert.equal(r.errorMessage, guard.CALL_TOO_LONG_MESSAGE);
		assert.ok(Date.now() - t0 < 2000);
	});
	it("stops a run that has spent its output budget, and a new run starts fresh", async () => {
		const big = () => fauxAssistantMessage("word ".repeat(2000));
		const e = engine([big, big, big]);
		await finish(e.stream(model, ctx("1"), { sessionId: "c" } as never) as never);
		const second = await finish(e.stream(model, ctx("2"), { sessionId: "c" } as never) as never);
		assert.equal(second.errorMessage, guard.OVER_BUDGET_MESSAGE);
		assert.equal(e.calls(), 1);
		const other = await finish(e.stream(model, ctx("4"), { sessionId: "d" } as never) as never);
		assert.notEqual(other.errorMessage, guard.OVER_BUDGET_MESSAGE);
	});
	it("writes every call to the usage ledger", () => {
		const lines = ledgerLines();
		assert.ok(lines.length >= 7);
		for (const l of lines) for (const k of ["feature", "model", "effort", "outputTokens", "ms", "stop"]) assert.ok(k in l, k);
		assert.ok(lines.some((l) => l.stop === "length"));
		assert.ok(lines.some((l) => l.stop === "wall-cap"));
		assert.ok(lines.some((l) => l.stop === "refused-after-length"));
	});
});

describe("no way around the guard", () => {
	const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : /\.tsx?$/.test(d.name) ? [path.join(dir, d.name)] : []);
	const files = walk(path.join(import.meta.dirname, "..", "src")).map((f) => ({ f: f.split(path.sep).join("/"), text: fs.readFileSync(f, "utf8") }));
	it("the Claude CLI stream and launcher are reached only from models.ts and their own folder", () => {
		// claims-warm.ts is the one audited exception (15d09fb7): it pre-spawns the claims judge's Claude CLI so a verdict meets the 3 s
		// wait, which no models.ts entry can do (a model call there starts its process only when the call is made). It takes one permit
		// per process from llm-proc-gate, imports only toEffort from the stream module, and serves Claude CLI engines alone.
		const bad = files.filter(({ f, text }) => !f.includes("/agent/claude-code/") && !f.endsWith("/agent/models.ts") && !f.endsWith("/server/claims-warm.ts") && /claude-code\/(stream|launch)/.test(text));
		assert.deepEqual(bad.map((b) => b.f), []);
	});
	it("provider stream functions are called only inside models.ts and the two bridges models.ts wraps", () => {
		const allowed = ["/agent/models.ts", "/agent/chatgpt-stream.ts", "/agent/subscription-stream.ts", "/agent/claude-code/provider.ts"];
		const bad = files.filter(({ f, text }) => !allowed.some((a) => f.endsWith(a)) && !f.includes("/agent/claude-code/") && /\b(?:streamSimple|completeSimple)\s*\(|from "@earendil-works\/pi-ai\/api\/(?:openai|anthropic|google)[a-z-]*"/.test(text));
		assert.deepEqual(bad.map((b) => b.f), []);
	});
	it("models.ts wraps its engine's stream function with the guard", () => {
		assert.match(files.find((x) => x.f.endsWith("/agent/models.ts"))!.text, /streamFn: guardCalls\(/);
	});
});
