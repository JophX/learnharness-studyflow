/**
 * Batch D guards: every turn ends visibly, a held draft is never referenced by its resend, a pending question
 * survives into the lesson page, and Listen reads the newest block on the lesson page too.
 *  F-D-01 a turn whose server process died is closed as interrupted on the next read (page render and poll alike)
 *  F-D-08 a stopped turn says "Stopped."
 *  F-D-03 held drafts carry HELD_NOTE; replayed tool steps are not model calls
 *  F-D-05 a question after feedback keeps its own section; F-D-02 sections carry their newest block
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ends-visibly-"));
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const { pendingTurnError } = await import("../src/server/turn-state.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { INTERRUPTED_REPLY_MESSAGE } = await import("../src/core/input-events.ts");
const { endsStopped, STOPPED_REPLY_MESSAGE } = await import("../src/core/visible-reply.ts");
const { projectLessonPage } = await import("../src/core/lesson-page.ts");
const { SEND_TO_USER_TOOL } = await import("../src/core/native-messages.ts");
const { isContinuation } = await import("../src/agent/call-guard.ts");

const user = (text: string, id = "u1") => ({ id, role: "user", content: text, timestamp: 1 }) as never;
const asst = (content: unknown[], stopReason = "stop", id = "a1") => ({ id, role: "assistant", content, stopReason, timestamp: 2 }) as never;

describe("F-D-01 a turn whose server process died is interrupted, with Retry", () => {
	it("a record ending in the learner's message, with no live turn, owes the interrupted banner", () => {
		const record = [user("summarise what a vertex shader does")];
		assert.equal(pendingTurnError("chat_dead", record), INTERRUPTED_REPLY_MESSAGE);
	});
	it("a live turn owes nothing; once it ends without a reply the banner is owed", () => {
		const record = [user("hello there")];
		assert.ok(beginTurn("chat_live"));
		assert.equal(pendingTurnError("chat_live", record), undefined);
		endTurn("chat_live");
		assert.equal(pendingTurnError("chat_live", record), INTERRUPTED_REPLY_MESSAGE);
	});
	it("an answered record owes nothing", () => {
		assert.equal(pendingTurnError("chat_ok", [user("hi"), asst([{ type: "text", text: "hello" }])]), undefined);
	});
	it("the page render and the GET route use the one function (a reload equals a poll)", () => {
		const page = fs.readFileSync("app/chat/[id]/page.tsx", "utf8");
		const route = fs.readFileSync("app/api/chats/[id]/route.ts", "utf8");
		assert.match(page, /initialError=\{pendingTurnError\(/);
		assert.match(route, /turnError: pendingTurnError\(/);
	});
});

describe("F-D-08 a stopped turn is marked", () => {
	it("an aborted assistant at the tail reads Stopped; the next message closes it", () => {
		const stopped = [user("explain the pipeline"), asst([], "aborted")];
		assert.equal(endsStopped(stopped), true);
		assert.equal(STOPPED_REPLY_MESSAGE, "Stopped.");
		assert.equal(endsStopped([...stopped, user("ok, shorter", "u2")]), false);
		assert.equal(endsStopped([user("hi"), asst([{ type: "text", text: "hello" }])]), false);
	});
	it("the chat renders the marker", () => {
		assert.match(fs.readFileSync("components/chat.tsx", "utf8"), /data-testid="turn-stopped"/);
	});
});

describe("F-D-03 one submit, one voice", () => {
	it("every held-draft bounce in the section guard carries the learner-never-saw-it note", () => {
		const src = fs.readFileSync("src/agent/tools/send-to-user.ts", "utf8");
		const guard = src.slice(src.indexOf("export function createSectionGuard"));
		assert.ok(!/invalidInputResult\(tool\.name, \[\s*[`"]Not shown/.test(guard.slice(0, guard.indexOf("export function withSectionLength"))), "a held (Not shown) bounce bypasses HELD_NOTE");
		assert.ok((guard.match(/return holdDraft\(tool\.name/g) ?? []).length >= 5);
		assert.match(src, /HELD_NOTE = "The learner never saw the held text/);
	});
	it("a replayed tool step (0 output, instant) is not counted as a model call", () => {
		const msg = (output: number) => ({ stopReason: "toolUse", usage: { output, input: 0, cacheRead: 0 } }) as never;
		assert.equal(isContinuation(msg(0), 40), true);
		assert.equal(isContinuation(msg(316), 1873), false);
	});
});

describe("F-D-05 a pending question survives in the lesson page", () => {
	const send = (id: string, text: string) => ({ type: "toolCall", id, name: SEND_TO_USER_TOOL, arguments: { message: text } });
	const ask = (callId: string) => ({ type: "toolCall", id: callId, name: "explain", arguments: { question: "Explain a topic in your words." } });
	it("a question right after the answer's feedback is open, not dropped", () => {
		const long = Array.from({ length: 120 }, (_, i) => `w${i}`).join(" ");
		const page = projectLessonPage([
			asst([send("s1", long), ask("q1")], "toolUse", "m1"),
			{ id: "m2", role: "toolResult", toolCallId: "q1", toolName: "explain", content: [{ type: "text", text: "x" }], isError: false, timestamp: 3 } as never,
			asst([send("s2", "Not quite: a topic is a named channel."), ask("q2")], "toolUse", "m3"),
		]);
		assert.equal(page.openActivity?.toolCallId, "q2");
	});
});

describe("F-D-02 Listen reads the newest block on the lesson page", () => {
	it("a section keeps its newest block and the page listens to it", () => {
		const a = Array.from({ length: 40 }, (_, i) => `first${i}`).join(" ");
		const b = Array.from({ length: 40 }, (_, i) => `newest${i}`).join(" ");
		const page = projectLessonPage([
			asst([
				{ type: "toolCall", id: "s1", name: SEND_TO_USER_TOOL, arguments: { message: a } },
				{ type: "toolCall", id: "s2", name: SEND_TO_USER_TOOL, arguments: { message: b } },
			], "stop"),
		]);
		const section = page.sections[0]!;
		assert.ok(section.text.startsWith("first0"));
		assert.ok(section.lastBlock.startsWith("newest0"));
		assert.match(fs.readFileSync("components/lesson-page.tsx", "utf8"), /<MessageListen text=\{section\.lastBlock\} \/>/);
	});
});

describe("F-F-05 a connection that drops before any reply is retried once, and never shown raw", async () => {
	const { createFauxCore, fauxAssistantMessage } = await import("@earendil-works/pi-ai");
	const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
	const { newUserMessage } = await import("../src/core/native-messages.ts");
	const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
	const { retryableFailure, plainTurnError } = await import("../src/core/visible-reply.ts");
	const RAW = "claude CLI refused a harness tool call before MCP admission (studyflow: ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch())";
	const dropped = () => fauxAssistantMessage([], { stopReason: "error", errorMessage: RAW });
	const send = (message: string) => ({ type: "toolCall" as const, id: "s1", name: SEND_TO_USER_TOOL, arguments: { message } });
	async function run(steps: unknown[]) {
		const faux = createFauxCore({ provider: "anthropic", models: [{ id: "claude-opus-5-5" }] });
		faux.setResponses(steps as never);
		const agent = createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, messages: [newUserMessage("set the note on my MB block")] as never });
		let saved: unknown[] = [];
		const handle = runPiTurn({ agent, updateFlushMs: 0, onFinish: (messages) => { saved = messages; } });
		const wire = await new Response(handle.subscribe()).text();
		return { faux, saved: saved as Array<{ role: string; stopReason?: string; errorMessage?: string }>, wire };
	}

	it("dropped before anything showed or ran: one automatic retry, and the reply arrives with no trace of the failure", async () => {
		const { faux, saved, wire } = await run([dropped(), fauxAssistantMessage([send("Set it.")], { stopReason: "toolUse" }), fauxAssistantMessage("")]);
		assert.equal(faux.state.callCount, 3);
		assert.ok(!saved.some((m) => m.role === "assistant" && m.stopReason === "error"), "the failed attempt is not in the record");
		assert.ok(!/ECONNRESET|MCP admission|claude CLI/.test(wire), "the views never saw the raw failure");
		assert.ok(wire.endsWith("data: [DONE]\n\n"));
	});

	it("only once: a second drop ends the turn with a plain message and Retry", async () => {
		const { faux, saved, wire } = await run([dropped(), dropped(), dropped()]);
		assert.equal(faux.state.callCount, 2);
		const last = saved.filter((m) => m.role === "assistant").pop()!;
		assert.equal(last.stopReason, "error");
		assert.equal(last.errorMessage, "The connection dropped before the reply came back. Try again.");
		assert.ok(!/ECONNRESET|MCP admission|claude CLI/.test(wire));
	});

	it("never after output or a tool ran, never on a cut-off, and other failures keep their words", () => {
		const fail = { id: "a2", role: "assistant", content: [], stopReason: "error", errorMessage: RAW, timestamp: 3 } as never;
		assert.equal(retryableFailure([fail]), true);
		assert.equal(retryableFailure([asst([{ type: "text", text: "Half a repl" }], "error", "a3") as never, fail].map((m, i) => (i === 0 ? { ...(m as object), errorMessage: RAW } : m)) as never), false, "visible text streamed");
		assert.equal(retryableFailure([asst([{ type: "toolCall", id: "t1", name: "studyflow", arguments: {} }], "toolUse"), { id: "r1", role: "toolResult", toolCallId: "t1", toolName: "studyflow", content: [], isError: false, timestamp: 2 } as never, fail]), false, "a tool ran");
		assert.equal(retryableFailure([{ ...(fail as object), stopReason: "length" } as never]), false, "a cut-off is never retried");
		assert.equal(retryableFailure([{ ...(fail as object), errorMessage: "authentication_failed" } as never]), false);
		assert.equal(plainTurnError("claude CLI emitted an invalid tool batch"), "The reply broke off before it was finished. Try again.");
		assert.equal(plainTurnError("Not signed in to Claude."), "Not signed in to Claude.");
	});

	it("the MCP bridge never closes an idle keep-alive socket under the CLI (the ECONNRESET's cause)", () => {
		assert.match(fs.readFileSync("src/agent/claude-code/tool-bridge.ts", "utf8"), /keepAliveTimeout = 0/);
	});
});
