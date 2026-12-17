/**
 * Every claude CLI process a headless run starts must end with that run (user, 6 Nov: 17 `claude -p --model haiku`
 * children, ~240 MB each, stayed alive for ever after their scripts had finished).
 *
 * Root cause pinned here: a one-shot run (runSubagent / runSubmitAgent) ends on a tool call. The stream keeps that
 * process "live" for the tool result, but a one-shot run never calls back, and nothing aborted the stream's signal,
 * so the process waited for the 10 minute idle timeout (and held its node script open). The kill must not depend
 * on a caller's abort.
 *
 * The runClaude seam spawns tests/fixtures/claude-code/fake-claude.mjs, so real children are started and killed.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { Type } from "typebox";

import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { LIVE_PROCESS_CAP, LIVE_PROCESS_IDLE_TIMEOUT_MS, liveProcessCap, liveProcessCount, liveProcessIdleTimeoutMs, releaseSession } from "../src/agent/claude-code/live-processes.ts";
import { createClaudeCodeStreamFunction, type RunClaude } from "../src/agent/claude-code/stream.ts";
import { runSubagent } from "../src/agent/subagents/pi-run.ts";
import { runSubmitAgent } from "../src/agent/subagents/submit-agent.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/claude-code/fake-claude.mjs", import.meta.url));
const EXIT_TIMEOUT_MS = 5000;

const streamEvent = (event: object) => JSON.stringify({ type: "stream_event", event });
const callTool = (id: string, name: string, args: object) => JSON.stringify({ fake: "call", id, name, arguments: args });
const HOLD = JSON.stringify({ fake: "hold" });

function toolUseScenario(id: string, name: string, args: object): string[] {
	return [
		streamEvent({ type: "message_start", message: { usage: {} } }),
		streamEvent({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: `mcp__learnharness__${name}`, input: {} } }),
		streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(args) } }),
		streamEvent({ type: "content_block_stop", index: 0 }),
		streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: {} }),
		streamEvent({ type: "message_stop" }),
		callTool(id, name, args),
		HOLD,
	];
}

/** A runClaude that spawns the fake CLI and remembers every child. A fresh scenario file per spawn (distinct tool ids). */
function fakeCli(t: TestContext, scenario: (n: number) => string[]): { runClaude: RunClaude; children: ChildProcessWithoutNullStreams[] } {
	const dir = mkdtempSync(join(tmpdir(), "claude-lifecycle-test-"));
	const children: ChildProcessWithoutNullStreams[] = [];
	t.after(() => { for (const child of children) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
	const runClaude: RunClaude = (args, options) => {
		const file = join(dir, `scenario-${children.length}.jsonl`);
		writeFileSync(file, `${scenario(children.length).join("\n")}\n`);
		const child = spawn(process.execPath, [FAKE_CLAUDE, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_CLAUDE_SCENARIO: file },
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		}) as ChildProcessWithoutNullStreams;
		children.push(child);
		return child;
	};
	return { runClaude, children };
}

const hasExited = (child: ChildProcessWithoutNullStreams) => child.exitCode !== null || child.signalCode !== null;

async function waitForExit(child: ChildProcessWithoutNullStreams, what: string): Promise<void> {
	if (hasExited(child)) return;
	await assert.doesNotReject(once(child, "exit", { signal: AbortSignal.timeout(EXIT_TIMEOUT_MS) }), `${what}: claude process still alive`);
}

const engineOn = (runClaude: RunClaude) => ({ model: CLAUDE_CODE_MODELS[0]!, streamFn: createClaudeCodeStreamFunction(runClaude) });

function submitTool(seen: string[]) {
	return {
		name: "read",
		label: "read",
		description: "Submit",
		parameters: Type.Object({ path: Type.String() }),
		execute: async (_id: string, input: unknown) => {
			seen.push((input as { path: string }).path);
			return { content: [{ type: "text" as const, text: "ok" }], details: {} };
		},
	};
}

function oneShot(runClaude: RunClaude, seen: string[], signal?: AbortSignal) {
	return runSubagent([submitTool(seen)], {
		role: "extractor",
		engine: engineOn(runClaude),
		systemPrompt: "x",
		prompt: "go",
		maxTurns: 3,
		abortSignal: signal,
		shouldStop: (_m: AssistantMessage, results) => results.some((r) => r.toolName === "read" && !r.isError),
	});
}

test("after N one-shot runs no claude child is left alive and no live process is registered", async (t) => {
	const { runClaude, children } = fakeCli(t, (n) => toolUseScenario(`toolu_one_shot_${n}`, "read", { path: String(n) }));
	const seen: string[] = [];

	for (let i = 0; i < 4; i++) await oneShot(runClaude, seen);

	assert.deepEqual(seen, ["0", "1", "2", "3"]);
	assert.equal(children.length, 4);
	for (const [i, child] of children.entries()) await waitForExit(child, `run ${i}`);
	assert.equal(liveProcessCount(), 0);
});

test("runSubmitAgent (what cheapAsk uses) ends its process on success without any caller abort", async (t) => {
	const { runClaude, children } = fakeCli(t, () => toolUseScenario("toolu_submit", "submit_it", { answer: "yes" }));

	const value = await runSubmitAgent<{ answer: string }>({
		role: "extractor",
		toolName: "submit_it",
		toolDescription: "Submit",
		parameters: Type.Object({ answer: Type.String() }),
		fill: (i) => i,
		systemPrompt: "x",
		prompt: "go",
		engine: engineOn(runClaude),
		signal: undefined,
		onStep: () => {},
		neverSubmitted: "none",
		maxTurns: 3,
	});

	assert.equal(value.answer, "yes");
	assert.equal(children.length, 1);
	await waitForExit(children[0]!, "submit run");
	assert.equal(liveProcessCount(), 0);
});

test("a run that fails still ends its process", async (t) => {
	// The tool throws inside the run's own error path: the abort signal is already dead, the process must still go.
	const { runClaude, children } = fakeCli(t, () => toolUseScenario("toolu_fail", "read", { path: "a" }));
	const controller = new AbortController();
	const run = runSubagent([{ ...submitTool([]), execute: async () => { controller.abort(); throw new Error("tool blew up"); } }], {
		role: "extractor",
		engine: engineOn(runClaude),
		systemPrompt: "x",
		prompt: "go",
		maxTurns: 3,
		abortSignal: controller.signal,
	});

	await assert.rejects(run);
	await waitForExit(children[0]!, "failed run");
	assert.equal(liveProcessCount(), 0);
});

test("an abort after the run finished is harmless and the process is already gone", async (t) => {
	const { runClaude, children } = fakeCli(t, () => toolUseScenario("toolu_late_abort", "read", { path: "a" }));
	const controller = new AbortController();

	await oneShot(runClaude, [], controller.signal);
	controller.abort();

	await waitForExit(children[0]!, "late abort");
	assert.equal(liveProcessCount(), 0);
});

test("releaseSession ends a process that is waiting for tool results", async (t) => {
	const { runClaude, children } = fakeCli(t, () => toolUseScenario("toolu_release", "read", { path: "a" }));
	const stream = createClaudeCodeStreamFunction(runClaude);
	const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }], tools: [{ name: "read", description: "Read", parameters: { type: "object", properties: {} } }] });
	for await (const _ of stream(CLAUDE_CODE_MODELS[0]!, context, { sessionId: "release-me" })) void _;

	assert.equal(liveProcessCount(), 1);
	releaseSession("release-me");

	await waitForExit(children[0]!, "released session");
	assert.equal(liveProcessCount(), 0);
});

test("the cap evicts the oldest waiting process, so waiting processes never exceed it", async (t) => {
	liveProcessCap.current = 2;
	t.after(() => (liveProcessCap.current = LIVE_PROCESS_CAP));
	const { runClaude, children } = fakeCli(t, (n) => toolUseScenario(`toolu_cap_${n}`, "read", { path: String(n) }));
	const stream = createClaudeCodeStreamFunction(runClaude);
	const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }], tools: [{ name: "read", description: "Read", parameters: { type: "object", properties: {} } }] });

	for (let i = 0; i < 4; i++) {
		for await (const _ of stream(CLAUDE_CODE_MODELS[0]!, context, { sessionId: `chat-${i}` })) void _;
		assert.ok(liveProcessCount() <= 2, `live processes after turn ${i}: ${liveProcessCount()}`);
	}

	await waitForExit(children[0]!, "oldest");
	await waitForExit(children[1]!, "second oldest");
	assert.equal(hasExited(children[2]!), false, "the newest two stay for chat continuity");
	assert.equal(hasExited(children[3]!), false);
	assert.equal(liveProcessCount(), 2);
	releaseSession("chat-2");
	releaseSession("chat-3");
	await waitForExit(children[2]!, "chat-2");
	await waitForExit(children[3]!, "chat-3");
});

test("the idle timeout still ends a waiting chat process", async (t) => {
	liveProcessIdleTimeoutMs.current = 80;
	t.after(() => (liveProcessIdleTimeoutMs.current = LIVE_PROCESS_IDLE_TIMEOUT_MS));
	const { runClaude, children } = fakeCli(t, () => toolUseScenario("toolu_idle", "read", { path: "a" }));
	const stream = createClaudeCodeStreamFunction(runClaude);
	const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }], tools: [{ name: "read", description: "Read", parameters: { type: "object", properties: {} } }] });
	for await (const _ of stream(CLAUDE_CODE_MODELS[0]!, context, { sessionId: "idle" })) void _;

	assert.equal(hasExited(children[0]!), false);
	await sleep(0);
	await waitForExit(children[0]!, "idle");
	assert.equal(liveProcessCount(), 0);
});
