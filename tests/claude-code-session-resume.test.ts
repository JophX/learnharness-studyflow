/**
 * Opt-in CLI session resume (src/agent/claude-code/session-resume.ts) against the fake CLI: append-only turns resume
 * and send only the new part; every other case, and any resume failure, starts a fresh session with the full replay;
 * the fingerprint follows; deleting a chat removes the session files. No real CLI, no model.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import type { AssistantMessage, Message, SimpleStreamOptions, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { conversationForReuse } from "../src/agent/claude-code/reuse-context.ts";
import { fingerprint, forgetCliSession, markResumableSession, readSessionState, sessionDir } from "../src/agent/claude-code/session-resume.ts";
import { createClaudeCodeStreamFunction, type RunClaude } from "../src/agent/claude-code/stream.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
let counter = 0;

const streamEvent = (event: object) => JSON.stringify({ type: "stream_event", event });
function answer(text: string): string[] {
	return [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
	];
}
const user = (text: string): Message => ({ role: "user", content: text, timestamp: 0 });

type Call = { args: string[]; stdin: string; cwd: string };

/** A chat on the fake CLI. `resumeScenario` is what a --resume process does instead of answering. */
function setup(t: TestContext, resumeScenario?: string[], firstScenario?: string[]) {
	const dir = mkdtempSync(join(tmpdir(), "lh-resume-test-"));
	const configDir = join(dir, "claude-config");
	mkdirSync(join(configDir, "projects", "p"), { recursive: true });
	const previousConfig = process.env.CLAUDE_CONFIG_DIR;
	const previousFlag = process.env.LH_CLI_SESSION_RESUME;
	process.env.CLAUDE_CONFIG_DIR = configDir;
	process.env.LH_CLI_SESSION_RESUME = "1";
	const sessionId = `resume-chat-${++counter}-${process.pid}`;
	markResumableSession(sessionId);
	t.after(() => {
		forgetCliSession(sessionId);
		if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousConfig;
		if (previousFlag === undefined) delete process.env.LH_CLI_SESSION_RESUME; else process.env.LH_CLI_SESSION_RESUME = previousFlag;
		rmSync(dir, { recursive: true, force: true });
	});
	const calls: Call[] = [];
	let reply = "answer";
	const write = (name: string, lines: string[]) => { const f = join(dir, name); writeFileSync(f, `${lines.join("\n")}\n`); return f; };
	const runClaude: RunClaude = (args, options) => {
		const resuming = args.includes("--resume");
		const scenario = resuming && resumeScenario ? write(`s-${calls.length}.jsonl`, resumeScenario) : write(`s-${calls.length}.jsonl`, calls.length === 0 && firstScenario ? firstScenario : answer(reply));
		const stdinFile = join(dir, `stdin-${calls.length}.txt`);
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_STDIN: stdinFile },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		t.after(() => child.kill("SIGKILL"));
		calls.push({ args, cwd: options.cwd, get stdin() { try { return readFileSync(stdinFile, "utf8"); } catch { return ""; } } } as Call);
		return child;
	};
	const stream = createClaudeCodeStreamFunction(runClaude);
	const model = CLAUDE_CODE_MODELS[0]!;
	async function turn(messages: Message[], systemPrompt = "You are a tutor.\n<!-- session context: changes every turn -->\nclock 10:00", tools: Tool[] = []): Promise<AssistantMessage> {
		const context = normalizeContext({ systemPrompt, messages, tools });
		let last: unknown;
		for await (const event of stream(model, context, { sessionId } as SimpleStreamOptions)) last = event;
		const event = last as { type: string; message?: AssistantMessage; error?: AssistantMessage };
		assert.equal(event.type, "done", `turn ended with ${event.type}: ${event.error?.errorMessage}`);
		return event.message!;
	}
	/** The most recently written slot's state (a chat has one slot per configuration). */
	function state() {
		const root = sessionDir(sessionId, "");
		const newest = (existsSync(root) ? readdirSync(root) : []).map((slot) => ({ slot, at: statSync(join(root, slot, "state.json")).mtimeMs })).sort((a, b) => b.at - a.at)[0];
		return newest ? readSessionState(sessionId, newest.slot) : null;
	}
	/** Waits until the process that served the last call has committed (it exits by itself after its answer). */
	async function settled(): Promise<void> {
		const deadline = Date.now() + 10_000;
		while (Date.now() < deadline) {
			if (state()?.valid) return;
			await new Promise((r) => setTimeout(r, 25));
		}
		assert.fail("session was never committed");
	}
	return { sessionId, calls, turn, settled, state, setReply: (text: string) => { reply = text; }, configDir };
}

const at = (calls: Call[], i: number): Call => { const c = calls[i]; assert.ok(c, `call ${i} missing`); return c; };

const flag = (call: Call, name: string) => call.args[call.args.indexOf(name) + 1];

test("append-only turns resume the session and send only the new part", async (t) => {
	const chat = setup(t);
	const a1 = await chat.turn([user("first question")]);
	await chat.settled();
	const c1 = at(chat.calls, 0);
	assert.ok(c1.args.includes("--session-id") && !c1.args.includes("--no-session-persistence") && !c1.args.includes("--resume"));
	assert.match(c1.stdin, /first question/);
	assert.match(c1.stdin, /session context: current for this turn/);
	const uuid = flag(c1, "--session-id");
	assert.equal(chat.state()?.uuid, uuid);

	const history2 = [user("first question"), a1, user("second question")];
	const a2 = await chat.turn(history2, "You are a tutor.\n<!-- session context: changes every turn -->\nclock 10:05");
	await chat.settled();
	const c2 = at(chat.calls, 1);
	assert.equal(flag(c2, "--resume"), uuid);
	assert.ok(!c2.args.includes("--session-id"));
	assert.equal(c2.cwd, c1.cwd, "a resumed session needs the same working directory");
	assert.match(c2.stdin, /second question/);
	assert.doesNotMatch(c2.stdin, /first question/);
	assert.match(c2.stdin, /updated for this turn[^"]*replaces any earlier/);
	assert.match(c2.stdin, /clock 10:05/);

	// The fingerprint moved on to the longer history, including the answer just given.
	const state = chat.state()!;
	const seen = conversationForReuse([...history2, a2]);
	assert.equal(state.count, seen.length);
	assert.equal(state.hash, fingerprint(seen));
	assert.equal(state.uuid, uuid);

	// Third turn, unchanged session context: it is not sent again.
	await chat.turn([...history2, a2, user("third")], "You are a tutor.\n<!-- session context: changes every turn -->\nclock 10:05");
	const c3 = at(chat.calls, 2);
	assert.equal(flag(c3, "--resume"), uuid);
	assert.match(c3.stdin, /third/);
	assert.doesNotMatch(c3.stdin, /clock/);
});

test("every non-append case falls back to a fresh session with the full replay", async (t) => {
	const cases: { name: string; next: (a1: AssistantMessage) => Message[]; system?: string }[] = [
		{ name: "edited earlier message", next: (a1) => [user("first (edited)"), a1, user("next")] },
		{ name: "regenerated answer", next: () => [user("first"), { role: "assistant", content: [{ type: "text", text: "other" }], api: "x", provider: "x", model: "x", usage: {} as never, stopReason: "stop", timestamp: 0 } as Message, user("next")] },
		{ name: "deleted messages", next: () => [user("first")] },
		{ name: "compaction summary replaces the head", next: () => [user("[summary of earlier chat]"), user("next")] },
		{ name: "rebind (new system prompt)", next: (a1) => [user("first"), a1, user("next")], system: "A different stable prompt.\n<!-- session context: changes every turn -->\nclock" },
		{ name: "appended part is not only user messages", next: (a1) => [user("first"), a1, a1, user("next")] },
	];
	for (const c of cases) {
		await t.test(c.name, async (sub) => {
			const chat = setup(sub);
			const a1 = await chat.turn([user("first")]);
			await chat.settled();
			const oldUuid = chat.state()!.uuid;
			const record = join(chat.configDir, "projects", "p", `${oldUuid}.jsonl`);
			writeFileSync(record, "{}");
			const messages = c.next(a1);
			await chat.turn(messages, c.system);
			await chat.settled();
			const second = at(chat.calls, 1);
			assert.ok(second.args.includes("--session-id") && !second.args.includes("--resume"), `${c.name} must start fresh`);
			assert.notEqual(flag(second, "--session-id"), oldUuid);
			assert.match(second.stdin, /\[user\]|next|first/);
			if (!c.system) assert.ok(!existsSync(record), "the old CLI record is removed");
			const state = chat.state()!;
			assert.equal(state.uuid, flag(second, "--session-id"));
			assert.equal(state.count, conversationForReuse(messages).length + 1, "re-fingerprinted on the new history");
		});
	}
});

test("a failed resume falls back to a fresh replay in the same turn", async (t) => {
	for (const [name, scenario] of [
		["CLI exits with an error", [JSON.stringify({ fake: "exit", code: 1, stderr: "No conversation found with session ID" })]],
		["CLI reports an error result", [JSON.stringify({ type: "result", is_error: true, result: "No conversation found with session ID" }), JSON.stringify({ fake: "exit", code: 1, stderr: "" })]],
	] as const) {
		await t.test(name, async (sub) => {
			const chat = setup(sub, [...scenario]);
			const a1 = await chat.turn([user("first")]);
			await chat.settled();
			const oldUuid = chat.state()!.uuid;
			const history = [user("first"), a1, user("second")];
			await chat.turn(history);
			await chat.settled();
			assert.equal(chat.calls.length, 3, "first, the failed resume, the fresh retry");
			assert.equal(flag(at(chat.calls, 1), "--resume"), oldUuid);
			const retry = at(chat.calls, 2);
			assert.ok(retry.args.includes("--session-id") && !retry.args.includes("--resume"));
			assert.match(retry.stdin, /first/);
			assert.match(retry.stdin, /second/);
			assert.equal(chat.state()!.uuid, flag(retry, "--session-id"));
		});
	}
});

test("a background call under the same chat id does not reset the chat's session (live check, 7 Nov)", async (t) => {
	const chat = setup(t);
	const a1 = await chat.turn([user("first")]);
	await chat.settled();
	const uuid = chat.state()!.uuid;
	// The same chat id, another configuration and history: what the auditor and other background calls do.
	const background = "You audit.\n<!-- session context: changes every turn -->\nnotes";
	const b1 = await chat.turn([user("audit this")], background);
	await chat.settled();
	await chat.turn([user("first"), a1, user("second")]);
	await chat.settled();
	await chat.turn([user("audit this"), b1, user("audit again")], background);
	const resumes = chat.calls.filter((call) => call.args.includes("--resume"));
	assert.equal(resumes.length, 2, "the chat and the background call each resume their own session");
	assert.equal(flag(resumes[0]!, "--resume"), uuid);
	assert.notEqual(flag(resumes[1]!, "--resume"), uuid);
});

test("a chat keeps at most MAX_SLOTS sessions", async (t) => {
	const chat = setup(t);
	for (let i = 0; i < 5; i++) {
		await chat.turn([user("hi")], `Prompt ${i}.\n<!-- session context: changes every turn -->\nx`);
		await chat.settled();
	}
	assert.equal(readdirSync(sessionDir(chat.sessionId, "")).length, 3);
});

test("a session whose previous turn never finished is not resumed", async (t) => {
	const chat = setup(t);
	const a1 = await chat.turn([user("first")]);
	await chat.settled();
	// Simulate a crash mid-turn: the state stays invalid.
	const state = chat.state()!;
	writeFileSync(join(sessionDir(chat.sessionId, ""), readdirSync(sessionDir(chat.sessionId, ""))[0]!, "state.json"), JSON.stringify({ ...state, valid: false }));
	await chat.turn([user("first"), a1, user("second")]);
	assert.ok(at(chat.calls, 1).args.includes("--session-id"));
});

test("without the flag, or for an ineligible id, nothing is persisted", async (t) => {
	const chat = setup(t);
	process.env.LH_CLI_SESSION_RESUME = "0";
	await chat.turn([user("first")]);
	assert.ok(at(chat.calls, 0).args.includes("--no-session-persistence"));
	assert.equal(chat.state(), null);
});

test("deleting a chat removes its session files", async (t) => {
	const chat = setup(t);
	await chat.turn([user("first")]);
	await chat.settled();
	const uuid = chat.state()!.uuid;
	const record = join(chat.configDir, "projects", "p", `${uuid}.jsonl`);
	writeFileSync(record, "{}");
	assert.ok(existsSync(sessionDir(chat.sessionId, "")));
	forgetCliSession(chat.sessionId);
	assert.ok(!existsSync(sessionDir(chat.sessionId, "")));
	assert.ok(!existsSync(record));
});

test("chat deletion calls forgetCliSession", () => {
	const source = readFileSync(fileURLToPath(new URL("../src/server/chats.ts", import.meta.url)), "utf8");
	assert.ok(/deleteChat\(chatId\)\) \{\s*forgetCliSession\(chatId\)/.test(source));
});

test("a turn that ends on a held tool call resumes: the answer arrives as text after the CLI's own interrupted result (measured on the real CLI, 7 Nov)", async (t) => {
	const ask: Tool = { name: "ask", description: "Ask the learner", parameters: { type: "object", properties: {} } };
	const held = { id: "toolu_held1", name: "ask", arguments: { q: "Ready?" } };
	const toolUse = [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: held.id, name: "mcp__learnharness__ask", input: {} } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(held.arguments) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
		JSON.stringify({ fake: "call", id: held.id, name: held.name, arguments: held.arguments }),
		JSON.stringify({ fake: "hold" }),
	];
	const chat = setup(t, undefined, toolUse);
	const tutor = (clock: string) => `You are a tutor.
<!-- session context: changes every turn -->
clock ${clock}`;
	const a1 = await chat.turn([user("start")], tutor("10:00"), [ask]);
	const uuid = chat.state()!.uuid;
	// Committed when the call was admitted, not at exit: the process is still holding it.
	assert.equal(chat.state()!.valid, true);
	assert.equal(chat.state()!.count, 2);
	const result: Message = { role: "toolResult", toolCallId: held.id, toolName: "ask", content: [{ type: "text", text: "Yes, I am ready." }], isError: false, timestamp: 0 };
	// A later clock: the live process cannot be continued, so a new one starts and resumes the session.
	await chat.turn([user("start"), a1, result], tutor("10:07"), [ask]);
	await chat.settled();
	const second = at(chat.calls, 1);
	assert.equal(flag(second, "--resume"), uuid);
	assert.match(second.stdin, /Yes, I am ready./);
	assert.match(second.stdin, /held while this conversation paused/);
	assert.doesNotMatch(second.stdin, /start/);
	assert.match(second.stdin, /clock 10:07/);
	assert.equal(chat.state()!.count, 4);
});
