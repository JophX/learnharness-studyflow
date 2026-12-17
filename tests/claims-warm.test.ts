/** The claims check's warm judge (server/claims-warm.ts): one idle CLI per message, one prompt per process, no retry. The CLI is faked. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";

const { createWarmJudge, claudeArgs } = await import("../src/server/claims-warm.ts");
const { CLAUDE_CODE_PROVIDER } = await import("../src/core/contracts/claude-code.ts");

function fakeCli() {
	const child: EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; pid: undefined; killed: boolean; kill(): boolean } = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, killed: false, kill(): boolean { child.killed = true; child.emit("exit", 0); return true; } });
	const written: string[] = [];
	child.stdin.on("data", (d: Buffer) => written.push(d.toString()));
	return { child: child as never, raw: child, written };
}
const engine = { model: { provider: CLAUDE_CODE_PROVIDER, id: "haiku" }, level: "low" } as never;
const result = (text: string, is_error = false) => `${JSON.stringify({ type: "system", subtype: "init" })}\n${JSON.stringify({ type: "result", is_error, result: text })}\n`;

describe("warm claims judge", () => {
	it("is only for the Claude CLI engine", () => {
		assert.equal(createWarmJudge({ model: { provider: "openai", id: "x" } } as never, "sys"), undefined);
	});

	it("warm() starts one process (idempotent); judge writes the prompt to it and returns the answer; the process is ended", async () => {
		const clis: ReturnType<typeof fakeCli>[] = [];
		const j = createWarmJudge(engine, "sys", () => { const c = fakeCli(); clis.push(c); return c.child; })!;
		j.warm(); j.warm();
		assert.equal(clis.length, 1);
		const p = j.judge("sys", "the prompt", new AbortController().signal);
		await new Promise((r) => setImmediate(r));
		assert.match(clis[0]!.written.join(""), /the prompt/);
		clis[0]!.raw.stdout.write(result('{"edits":[]}'));
		assert.equal(await p, '{"edits":[]}');
		assert.equal(clis.length, 1, "the warm process was used, none started");
		assert.equal(clis[0]!.raw.killed, true, "one prompt per process");
	});

	it("without a warm process, judge starts one; a later warm() starts a fresh one (no context carries over)", async () => {
		const clis: ReturnType<typeof fakeCli>[] = [];
		const j = createWarmJudge(engine, "sys", () => { const c = fakeCli(); clis.push(c); return c.child; })!;
		const p = j.judge("sys", "a", new AbortController().signal);
		clis[0]!.raw.stdout.write(result("one"));
		assert.equal(await p, "one");
		j.warm();
		assert.equal(clis.length, 2);
		j.close();
		assert.equal(clis[1]!.raw.killed, true);
	});

	it("an error result, an exit without an answer and an abort each reject, once, with no second process", async () => {
		const clis: ReturnType<typeof fakeCli>[] = [];
		const j = createWarmJudge(engine, "sys", () => { const c = fakeCli(); clis.push(c); return c.child; })!;
		const e = j.judge("sys", "a", new AbortController().signal);
		clis[0]!.raw.stdout.write(result("boom", true));
		await assert.rejects(e, /boom/);
		const x = j.judge("sys", "a", new AbortController().signal);
		clis[1]!.raw.emit("exit", 1);
		await assert.rejects(x, /without an answer/);
		const ctrl = new AbortController();
		const a = j.judge("sys", "a", ctrl.signal);
		ctrl.abort();
		await assert.rejects(a, /aborted/);
		assert.equal(clis.length, 3);
		assert.equal(clis[2]!.raw.killed, true);
	});

	it("no CLI found: judge rejects (the draft goes out unchanged)", async () => {
		const j = createWarmJudge(engine, "sys", () => null)!;
		j.warm();
		await assert.rejects(j.judge("sys", "a", new AbortController().signal), /not found/);
	});

	it("the CLI is told to use the cheap model with no tools, no session and no user settings beyond auth", () => {
		const a = claudeArgs("haiku", "low", "S");
		assert.deepEqual(a.slice(a.indexOf("--model"), a.indexOf("--model") + 2), ["--model", "haiku"]);
		assert.ok(a.includes("--no-session-persistence") && a.includes("--strict-mcp-config"));
		assert.equal(a[a.indexOf("--tools") + 1], "");
	});
});
