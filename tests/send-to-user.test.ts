/** Explicit Claude output: closed-network synthetic fixtures only. Native
 * history stays native; UI, extraction, and Markdown read the same prose. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { Value } from "typebox/value";
import {
	createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

// Set the data/auth seams BEFORE importing app modules. Do not read local
// keys, recordings, or learner sessions, even if a dev server is running.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-send-to-user-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	HOME: path.join(scratch, "home"),
};
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };
after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { SEND_TO_USER_ACK, sendToUserTool } = await import("../src/agent/tools/send-to-user.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { planningDoctrine } = await import("../src/agent/prompt-segments.ts");
const { NARRATION_BLOCK_REASON, NARRATION_GUARD_MAX_BLOCKS, SEND_TO_USER_DELIVERY_RULE } = await import("../src/agent/narration-guard.ts");
const { bareQuestionTools, createProberAgent, createTeacherAgent, createPracticeAgent, composeInstructions, fillToolPlaceholders } = await import("../src/agent/teacher-agent.ts");
const { SEND_TO_USER_TOOL, activeProblemOf, asAgentMessages, danglingQuestionOf, newUserMessage, sendToUserText, toLlmMessages, userFacingTextOf } = await import("../src/core/native-messages.ts");
const { coverageOf, messageFingerprint, messageViewLines, teacherProseBlocks } = await import("../src/core/coverage.ts");
const { projectView } = await import("../src/core/view.ts");
const { sessionMarkdown } = await import("../src/core/session-markdown.ts");
const { transcriptView } = await import("../src/agent/subagents/extraction.ts");
const { runSubagent } = await import("../src/agent/subagents/pi-run.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { SessionModel } = await import("../components/session-core.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

function scripted(provider: string, id: string, steps: FauxResponseStep[] = []) {
	const faux = createFauxCore({ provider, models: [{ id }] });
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux };
}

const chatId = chatStore.createChat("Synthetic output gate").id;
const factories = {
	prober: (opts: AgentBuildOptions) => createProberAgent({ chatId, chatStore, jobStore, deliver: () => {}, spawn: () => {} }, opts),
	teacher: (opts: AgentBuildOptions) => createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, opts),
	practice: (opts: AgentBuildOptions) => createPracticeAgent({ chatId, chatStore }, opts),
};

function outputCall(message: string | number | null = "An explanation.", id = "send-1") {
	return { type: "toolCall" as const, id, name: SEND_TO_USER_TOOL, arguments: { message } };
}
function assistant(content: unknown[], id = "a1"): LhMessage {
	return { ...fauxAssistantMessage(""), content, id } as LhMessage;
}
function ack(callId = "send-1", isError = false): LhMessage {
	return {
		id: `result-${callId}`, role: "toolResult", toolCallId: callId, toolName: SEND_TO_USER_TOOL,
		content: [{ type: "text", text: isError ? "Invalid tool input" : "Message received for display." }],
		details: null, isError, timestamp: 1,
	};
}
function prose(messages: ReturnType<typeof projectView>): string[] {
	return messages.filter((m) => m.role === "assistant").flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => p.text!));
}

describe("send_to_user model gate", () => {
	for (const [provider, id, enabled] of [
		["anthropic", "claude-opus-5-5", true],
		["anthropic", "claude-haiku-4-5-20251001", true],
		["openrouter", "anthropic/claude-opus-5.5", true],
		["openrouter", "anthropic/claude-sonnet-5.5", true],
		["amazon-bedrock", "us.anthropic.claude-opus-5-5-v1:0", true],
		["fixture", "CLAUDE-fixture", true],
		["claude-code", "opus", true],
		["claude-code", "sonnet", true],
		["claude-code", "haiku", true],
		["openrouter", "z-ai/glm-5.3-flash", false],
		["openai", "gpt-4o-mini", false],
		["anthropic", "opaque-alias", false],
	] as const) {
		it(`${provider}/${id}: ${enabled ? "includes" : "omits"} teaching output, never adds it to practice`, () => {
			const { engine } = scripted(provider, id);
			for (const [kind, factory] of Object.entries(factories)) {
				const agent = factory({ engine });
				const offered = enabled && kind !== "practice";
				const guarded = offered && kind === "teacher";
				const output = agent.state.tools.find((tool) => tool.name === SEND_TO_USER_TOOL);
				assert.equal(Boolean(output), offered, kind);
				if (offered) {
					assert.equal(output!.description, sendToUserTool.description);
					assert.equal(typeof output!.prepareArguments, "function", "standard argument healing is wired");
				}
				const composed = composeInstructions(kind as keyof typeof factories);
				// fbf743c: the session fills {{quiz_tool}} / {{if tool}} from its own tool list after the guard is appended. A teacher
				// with no lesson plan in its context also carries the planning doctrine, between its base and the guard (10 Nov).
				const planning = kind === "teacher" ? planningDoctrine({}) : undefined;
				// Every agent that teaches ends with the State block of its first turn ("# This turn"); the rest is the composed prompt.
				const prompt = agent.state.systemPrompt.replace(/\n\n<!-- session context: changes every turn -->\n\n# This turn\n[\s\S]*$/, "");
				assert.equal(prompt, fillToolPlaceholders([composed, planning, guarded ? SEND_TO_USER_DELIVERY_RULE : undefined].filter(Boolean).join("\n\n---\n\n"), agent.state.tools));
			}
		});
	}

	it("explicitly injected teacher/practice test registries remain unchanged", () => {
		const { engine } = scripted("anthropic", "claude-opus-5-5");
		for (const factory of [factories.teacher, factories.practice]) {
			const agent = factory({ engine, tools: {} });
			assert.deepEqual(agent.state.tools, []);
			assert.ok(!agent.state.systemPrompt.includes(SEND_TO_USER_DELIVERY_RULE));
		}
	});

	it("background agents do not acquire a learner-output tool", async () => {
		let calls = 0;
		const { engine } = scripted("anthropic", "claude-opus-5-5", [(context) => {
			calls++;
			assert.ok(!context.messages.some((m) => m.role === "system" && m.toolsAdded?.some((t) => t.name === SEND_TO_USER_TOOL)));
			return fauxAssistantMessage("Synthetic background result.");
		}]);
		await runSubagent([], { role: "researcher", engine, systemPrompt: "Synthetic fixture.", prompt: "Finish.", maxTurns: 2 });
		assert.equal(calls, 1);
	});
});

describe("send_to_user mechanics", () => {
	it("requires nonblank text and acknowledges without echoing or terminating", async () => {
		assert.equal(sendToUserTool.name, SEND_TO_USER_TOOL);
		for (const input of [{}, { message: "" }, { message: " \n\t" }, { message: 3 }, { message: null }]) {
			assert.equal(Value.Check(sendToUserTool.parameters, input), false);
		}
		const message = "**A full explanation**\n\n$$a = b$$";
		assert.equal(Value.Check(sendToUserTool.parameters, { message }), true);
		const result = await sendToUserTool.execute("send-1", { message });
		assert.ok(!result.isError);
		assert.ok(!result.terminate);
		assert.ok(!JSON.stringify(result).includes(message));
		assert.deepEqual(result.content, [{ type: "text", text: SEND_TO_USER_ACK }]);
	});

	it("only extracts the output tool's nonblank message, without modifying it", () => {
		const message = "  **Keep spacing and math** $x$\n";
		assert.equal(sendToUserText(outputCall(message)), message);
		for (const block of [null, {}, { type: "text", text: "ordinary" }, outputCall(2), outputCall("  "), { ...outputCall(), name: "other" }]) {
			assert.equal(sendToUserText(block), undefined);
		}
		assert.deepEqual(userFacingTextOf([null, fauxThinking("Not lesson prose."), fauxText("First"), outputCall(message), fauxToolCall("quiz", { question: "Q?" })]), ["First", message]);
	});
});

describe("send_to_user transcript projection", () => {
	it("renders in place as prose, with thinking unchanged and no tool/ack duplication", () => {
		const messages = [assistant([
			fauxText("Before."), outputCall("**The lesson.** $x = 1$"),
			fauxThinking("Private reasoning."), fauxToolCall("quiz", { question: "Q?" }, { id: "quiz-1" }),
			fauxText("After."),
		]), ack()];
		const before = structuredClone(messages);
		const view = projectView(messages);
		assert.deepEqual(view[0]!.parts.map((p) => p.type), ["step-start", "reasoning", "text", "text", "tool-quiz", "text"]);
		assert.deepEqual(prose(view), ["Before.", "**The lesson.** $x = 1$", "After."]);
		assert.equal(view[0]!.parts.find((p) => p.type === "reasoning")!.text, "Private reasoning.");
		assert.deepEqual(view[0]!.parts.filter((p) => p.type === "text").map((p) => p.id), ["a1-t0", "a1-t1", "a1-t2"]);
		assert.deepEqual(messages, before, "projection never rewrites native content");
		assert.deepEqual(projectView(JSON.parse(JSON.stringify(messages))), view, "reload is identical, without consulting a provider gate");
	});

	it("streams available arguments as replacing prose, never as a live tool card", () => {
		const live = { inFlight: true, streamingIds: new Set(["a1"]), executions: new Map() };
		for (const text of ["A", "A growing", "A growing explanation."]) {
			const view = projectView([assistant([outputCall(text)])], live);
			assert.deepEqual(prose(view), [text]);
			assert.ok(!view[0]!.parts.some((p) => p.type.startsWith("tool-")));
		}
		const empty = projectView([assistant([{ ...outputCall(), arguments: {} }])], live);
		assert.deepEqual(prose(empty), []);
		assert.ok(!empty[0]!.parts.some((p) => p.type.startsWith("tool-")));
	});

	it("malformed messages contain no prose; failures keep the existing error path live and after reload", () => {
		assert.deepEqual(prose(projectView([assistant([outputCall(3)])])), []);
		const messages = [assistant([outputCall("Incomplete teaching.")]), ack("send-1", true)];
		const settled = projectView(messages);
		assert.deepEqual(prose(settled), []);
		assert.equal(settled[0]!.parts[1]!.type, "tool-send_to_user");
		assert.equal(settled[0]!.parts[1]!.state, "output-error");
		const live = projectView(messages.slice(0, 1), {
			inFlight: true, streamingIds: new Set(["a1"]),
			executions: new Map([["send-1", { isError: true, errorText: "Invalid tool input" }]]),
		});
		assert.deepEqual(prose(live), []);
		assert.equal(live[0]!.parts[1]!.state, "output-error");
	});
});

describe("send_to_user extraction and Markdown", () => {
	it("selects output prose once and in order, preserving old fingerprints", () => {
		const message = assistant([fauxText("First."), outputCall("Second."), fauxThinking("Hidden."), outputCall("Third.", "send-2")]);
		const messages = [message, ack(), ack("send-2")];
		assert.deepEqual(messageViewLines(message, "a1"), ["TEACHER [a1] First.", "TEACHER [a1] Second.", "TEACHER [a1] Third."]);
		assert.deepEqual(teacherProseBlocks(messages), ["First.", "Second.", "Third."]);
		assert.equal(coverageOf(messages, [], "fixture").uncoveredCount, 1);
		const md = sessionMarkdown(messages, { anchors: false });
		assert.equal(md, "### Teacher\n\nFirst.\n\n### Teacher\n\nSecond.\n\n### Teacher\n\nThird.");
		const record = chatStore.createChat("Synthetic extraction");
		assert.equal(transcriptView({ ...record, messages }), "# Synthetic extraction\n\nTEACHER [a1] First.\n\nTEACHER [a1] Second.\n\nTEACHER [a1] Third.");
		const legacy = assistant([fauxText("Old text."), fauxThinking("Old thinking.")], "legacy");
		const oldFingerprint = createHash("sha256").update(JSON.stringify(["assistant", ["TEACHER [legacy] Old text."]])).digest("hex");
		assert.equal(messageFingerprint(legacy), oldFingerprint, "no re-extraction/migration of legacy prose");
	});

	it("does not extract/export failed output calls, including partial calls from truncated responses", () => {
		const message = assistant([fauxText("Keep this."), outputCall("Do not treat this as delivered.")]);
		const messages = [message, ack("send-1", true)];
		assert.deepEqual(teacherProseBlocks(messages), ["Keep this."]);
		assert.equal(sessionMarkdown(messages, { anchors: false }), "### Teacher\n\nKeep this.");
		const record = chatStore.createChat("Failed output fixture");
		assert.ok(!transcriptView({ ...record, messages }).includes("Do not treat"));
		const coverage = coverageOf([assistant([outputCall()]), ack("send-1", true)], [], "fixture");
		assert.equal(coverage.uncoveredCount, 0);
		assert.equal(coverage.uncoveredTokens, 0);
	});
});

describe("send_to_user interrupted generations", () => {
	for (const stopReason of ["error", "aborted"] as const) {
		it(`${stopReason} without a tool result never becomes delivered teaching; ordinary text stays unchanged`, () => {
			const message = { ...assistant([fauxText("Keep ordinary text."), outputCall("Unfinished output.")]), stopReason };
			const messages = [message];
			assert.deepEqual(prose(projectView(messages)), ["Keep ordinary text."]);
			assert.deepEqual(prose(projectView(JSON.parse(JSON.stringify(messages)))), ["Keep ordinary text."]);
			assert.deepEqual(messageViewLines(message, message.id), ["TEACHER [a1] Keep ordinary text."]);
			assert.deepEqual(teacherProseBlocks(messages), ["Keep ordinary text."]);
			assert.equal(sessionMarkdown(messages, { anchors: false }), "### Teacher\n\nKeep ordinary text.");
			const onlyOutput = { ...assistant([outputCall("Unfinished output.")]), stopReason };
			assert.equal(coverageOf([onlyOutput], [], "fixture").uncoveredCount, 0);
		});
	}
});

// Legacy/caller-owned practice batches keep their existing stop semantics,
// even though new production practice agents no longer offer the output tool.
function legacyPracticeAgent(engine: PiEngine) {
	return createPracticeAgent({ chatId, chatStore }, {
		engine,
		tools: { ...practiceTools({ chatId, chatStore }), [SEND_TO_USER_TOOL]: sendToUserTool },
	});
}

describe("send_to_user native flow (offline)", () => {
	it("practice uses one ordinary final response without offering an output channel", async () => {
		const lesson = "A synthetic practice explanation.";
		const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", [(context) => {
			assert.ok(!context.messages.some((m) => m.role === "system" && m.toolsAdded?.some((t) => t.name === SEND_TO_USER_TOOL)));
			return fauxAssistantMessage(lesson);
		}]);
		const agent = createPracticeAgent({ chatId, chatStore }, { engine });
		await agent.prompt("Explain this synthetic practice attempt.");
		assert.equal(faux.state.callCount, 1);
		const messages = agent.state.messages.map((m, i) => ({ ...m, id: `practice-${i}` })) as LhMessage[];
		assert.deepEqual(prose(projectView(messages)), [lesson]);
		assert.ok(!agent.state.messages.some((m) => m.role === "toolResult"));
	});
	it("output alone continues the loop, so the model receives its native acknowledgement", async () => {
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall("Read this first.")], { stopReason: "toolUse" }),
			(context) => {
				assert.ok(context.messages.some((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL));
				return fauxAssistantMessage([fauxText("Final plain reply.")]);
			},
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 2);
	});
	it("a message that ends on its ask does not end the run by a guessed verb list; the repeated closing text is hidden by the view", async () => {
		const opening = "Your bot copies pro replays first, then plays itself. Here is the whole course as a tech tree. Read through the boxes once. Then tell me which one box pulls you most, and one sentence on why. A gut pick is fine, and you can dictate it.";
		const closing = "Your bot copies pro replays first, then plays itself. Here is the whole course as a tech tree. Look through the boxes once. Then tell me which one box pulls you most, and one sentence on why. A gut pick is fine, and you can dictate it.";
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(opening)], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText(closing)]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 2);
		const { projectView } = await import("../src/core/view.ts");
		const shown = projectView(agent.state.messages as never).filter((m) => m.role === "assistant").flatMap((m) => m.parts).filter((p) => p.type === "text");
		assert.equal(shown.length, 1, "the learner reads the opening once");
	});
	it("a teaching sentence that starts with a verb does not end the run before the question card", async () => {
		const message = "The scout walks the ring and stops at the first gap. Think of the ring as a clock face.";
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(message)], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Done.")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 2);
	});

	for (const outputFirst of [true, false]) {
		it(`output + practice problem stops after the pose (${outputFirst ? "output first" : "problem first"})`, async () => {
			const output = outputCall("Try this practice problem.");
			const problem = fauxToolCall("problem", {
				statement: "What is two plus two?", mode: "recall", modelSolution: "Four.",
			}, { id: "problem-1" });
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage(outputFirst ? [output, problem] : [problem, output], { stopReason: "toolUse" }),
				fauxAssistantMessage("Premature continuation must not run."),
			]);
			const agent = legacyPracticeAgent(engine);
			await agent.prompt("Pose a synthetic problem.");
			assert.equal(faux.state.callCount, 1, "wait for the learner after a successful mixed-batch pose");
			const results = agent.state.messages.filter((m) => m.role === "toolResult");
			assert.equal(results.length, 2);
			assert.ok(results.every((m) => !m.isError));
		});
	}

	for (const stopReason of ["error", "aborted"] as const) {
		it(`${stopReason} mixed output/problem generation never executes or activates the pose`, async () => {
			const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
				fauxAssistantMessage([
					outputCall("Undelivered introduction."),
					fauxToolCall("problem", {
						statement: "What is two plus two?", mode: "recall", modelSolution: "Four.",
					}, { id: "unfinished-problem" }),
				], { stopReason }),
			]);
			const agent = legacyPracticeAgent(engine);
			await agent.prompt("Pose a synthetic problem.");
			assert.equal(faux.state.callCount, 1);
			assert.ok(!agent.state.messages.some((m) => m.role === "toolResult"));
			const messages = agent.state.messages.map((m, i) => ({ ...m, id: `interrupted-${i}` })) as LhMessage[];
			assert.equal(activeProblemOf(messages), null);
			assert.deepEqual(prose(projectView(messages)), []);
		});
	}

	it("a rejected mixed-batch practice pose retries, then stops after the successful pose", async () => {
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([
				outputCall("Try this practice problem."),
				fauxToolCall("problem", { statement: "Incomplete problem.", mode: "recall" }, { id: "bad-problem" }),
			], { stopReason: "toolUse" }),
			fauxAssistantMessage([
				outputCall("Here is the corrected problem.", "send-2"),
				fauxToolCall("problem", {
					statement: "What is two plus two?", mode: "recall", modelSolution: "Four.",
				}, { id: "good-problem" }),
			], { stopReason: "toolUse" }),
			fauxAssistantMessage("Premature continuation must not run."),
		]);
		const agent = legacyPracticeAgent(engine);
		await agent.prompt("Pose a synthetic problem.");
		assert.equal(faux.state.callCount, 2, "failed authoring retries; successful pose waits for the learner");
		const results = agent.state.messages.filter((m) => m.role === "toolResult" && m.toolName === "problem");
		assert.equal(results.length, 2);
		assert.ok(results[0]?.role === "toolResult" && results[0].isError);
		assert.ok(results[1]?.role === "toolResult" && !results[1].isError);
	});

	it("output + question streams, persists natively, replays, and reloads as prose before the question", async () => {
		const lesson = "**Synthetic lesson:** four is twice two. $2 + 2 = 4$";
		const quiz = {
			type: "check", nodeId: "synthetic", question: "What is two plus two?",
			options: [{ label: "Four", value: "4" }, { label: "Five", value: "5" }],
			correctAnswer: "4", explanation: "Add two pairs.",
		};
		const { engine, faux } = scripted("openrouter", "anthropic/claude-opus-5.5", [
			fauxAssistantMessage([
				fauxThinking("Synthetic private thought."), outputCall(lesson),
				fauxToolCall("quiz", quiz, { id: "quiz-1" }),
			], { stopReason: "toolUse" }),
		]);
		const chat = chatStore.createChat("Synthetic native output flow");
		const user = newUserMessage("Explain synthetic arithmetic.");
		chatStore.saveMessages(chat.id, [user]);
		const agent = createTeacherAgent(undefined, { engine, messages: asAgentMessages([user]) });
		const handle = runPiTurn({
			agent,
			updateFlushMs: 0,
			onFinish: (messages, aborted) => { persistTurn(chatStore, chat.id, 1, messages, aborted); },
		});
		const wire = await new Response(handle.subscribe()).text();
		assert.ok(wire.endsWith("data: [DONE]\n\n"));
		assert.equal(faux.state.callCount, 1, "question stops the mixed batch as before");
		const saved = chatStore.getChat(chat.id)!.messages;
		const response = saved.find((m) => m.role === "assistant")!;
		assert.equal(response.role, "assistant");
		if (response.role !== "assistant") assert.fail("missing assistant");
		assert.deepEqual(response.content.map((c) => c.type), ["thinking", "toolCall", "toolCall"]);
		assert.deepEqual(response.content[1], outputCall(lesson));
		assert.ok(saved.some((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL), "native output ack persists");
		assert.ok(!saved.some((m) => m.role === "toolResult" && m.toolName === "quiz"), "question placeholder remains transient");
		const providerHistory = toLlmMessages(asAgentMessages(saved));
		assert.deepEqual(providerHistory.find((m) => m.role === "assistant")!.content, response.content, "next request keeps native call/thinking structure");
		assert.deepEqual(prose(projectView(saved)), [lesson]);
		const parts = projectView(saved).flatMap((m) => m.parts);
		assert.ok(parts.findIndex((p) => p.type === "text") < parts.findIndex((p) => p.type === "tool-quiz"));
		const client = new SessionModel({ chatId: chat.id, initialMessages: [user], fetch: globalThis.fetch });
		await client.consumeStream(new Response(wire));
		assert.deepEqual(prose(client.getState().messages), [lesson], "native event replay shows the lesson exactly once");
		assert.deepEqual(prose(projectView(JSON.parse(JSON.stringify(saved)))), [lesson], "reload preserves the lesson");
		assert.deepEqual(teacherProseBlocks(saved), [lesson]);
		assert.equal(sessionMarkdown(saved).split(lesson).length - 1, 1);
	});
});

const guardQuizInput = {
	type: "check", nodeId: "synthetic", question: "What is two plus two?",
	options: [{ label: "Four", value: "4" }, { label: "Five", value: "5" }],
	correctAnswer: "4", explanation: "Add two pairs.",
};
const narration = () => ({
	...fauxThinking("Synthetic narration summary, not a lesson."),
	thinkingSignature: Buffer.from("synthetic-header:narration:payload").toString("base64"),
});
const guardQuestion = (id: string) => fauxToolCall("quiz", guardQuizInput, { id });

describe("narration guard native flow (offline)", () => {
	for (const [provider, id] of [
		["anthropic", "claude-sonnet-5-5"],
		["openrouter", "anthropic/claude-sonnet-5.5"],
		["amazon-bedrock", "us.anthropic.claude-sonnet-5-5-v1:0"],
		["claude-code", "sonnet"],
	] as const) {
		it(`${provider}: rejects undelivered narration, retries, persists errors, then stops on the delivered question`, async () => {
			const lesson = "**Synthetic delivered lesson:** two pairs make four.";
			const { engine, faux } = scripted(provider, id, [
				fauxAssistantMessage([narration(), guardQuestion("blocked-question")], { stopReason: "toolUse" }),
				(context) => {
					const rejection = context.messages.find((m) => m.role === "toolResult" && m.toolCallId === "blocked-question");
					assert.equal(rejection?.role, "toolResult");
					if (rejection?.role !== "toolResult") assert.fail("missing retry error");
					assert.equal(rejection.isError, true);
					assert.deepEqual(rejection.content, [{ type: "text", text: NARRATION_BLOCK_REASON }]);
					return fauxAssistantMessage([narration(), outputCall(lesson), guardQuestion("delivered-question")], { stopReason: "toolUse" });
				},
				fauxAssistantMessage("Must not continue past a successfully posed question."),
			]);
			const chat = chatStore.createChat("Synthetic guarded delivery");
			const user = newUserMessage("Explain synthetic addition.");
			chatStore.saveMessages(chat.id, [user]);
			const agent = createTeacherAgent(undefined, { engine, messages: asAgentMessages([user]) });
			const handle = runPiTurn({
				agent, updateFlushMs: 0,
				onFinish: (messages, aborted) => { persistTurn(chatStore, chat.id, 1, messages, aborted); },
			});
			const wire = await new Response(handle.subscribe()).text();
			assert.ok(wire.endsWith("data: [DONE]\n\n"));
			assert.equal(faux.state.callCount, 2);
			const saved = chatStore.getChat(chat.id)!.messages;
			assert.ok(saved.some((m) => m.role === "toolResult" && m.toolCallId === "blocked-question" && m.isError));
			assert.equal(danglingQuestionOf(saved)?.toolCallId, "delivered-question");
			assert.deepEqual(prose(projectView(saved)), [lesson]);
			assert.deepEqual(prose(projectView(JSON.parse(JSON.stringify(saved)))), [lesson]);
			assert.deepEqual(teacherProseBlocks(saved), [lesson]);
			assert.equal(sessionMarkdown(saved).split(lesson).length - 1, 1);
		});
	}

	for (const outputFirst of [true, false]) {
		it(`requires successful preceding output in the same batch (${outputFirst ? "output first" : "question first"})`, async () => {
			const output = outputCall("A synthetic lesson.");
			const question = guardQuestion("ordered-question");
			const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", [
				fauxAssistantMessage([narration(), ...(outputFirst ? [output, question] : [question, output])], { stopReason: "toolUse" }),
				fauxAssistantMessage([guardQuestion("retried-question")], { stopReason: "toolUse" }),
			]);
			const agent = createTeacherAgent(undefined, { engine });
			await agent.prompt("Pose a synthetic check.");
			assert.equal(faux.state.callCount, outputFirst ? 1 : 2);
			const questionResult = agent.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === "ordered-question");
			assert.equal(questionResult?.role === "toolResult" && questionResult.isError, !outputFirst);
			assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && !m.isError), "a blocked question does not cancel its sibling output");
		});
	}

	it("does not let a failed output call end the run behind a successful question", async () => {
		const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", [
			fauxAssistantMessage([narration(), outputCall(" \n "), guardQuestion("undelivered-question")], { stopReason: "toolUse" }),
			fauxAssistantMessage([narration(), outputCall("A repaired lesson.", "repaired-output"), guardQuestion("repaired-question")], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Pose a synthetic check.");
		assert.equal(faux.state.callCount, 2);
		for (const callId of ["send-1", "undelivered-question"]) {
			assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolCallId === callId && m.isError));
		}
		const messages = agent.state.messages.map((m, i) => ({ ...m, id: `repair-${i}` })) as LhMessage[];
		assert.deepEqual(prose(projectView(messages)), ["A repaired lesson."]);
	});

	it("does not borrow an earlier response's output to satisfy new narration", async () => {
		const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", [
			fauxAssistantMessage([outputCall("An earlier synthetic explanation.")], { stopReason: "toolUse" }),
			fauxAssistantMessage([narration(), guardQuestion("new-narration")], { stopReason: "toolUse" }),
			fauxAssistantMessage([guardQuestion("question-only-retry")], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Continue synthetic teaching.");
		assert.equal(faux.state.callCount, 3);
		assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolCallId === "new-narration" && m.isError));
	});

	it("keeps explicitly injected registries free of delivery instructions and enforcement", async () => {
		const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", [
			fauxAssistantMessage([narration(), guardQuestion("caller-owned-question")], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(undefined, { engine, tools: bareQuestionTools() });
		assert.ok(!agent.state.systemPrompt.includes(SEND_TO_USER_DELIVERY_RULE));
		assert.ok(!agent.state.tools.some((tool) => tool.name === SEND_TO_USER_TOOL));
		await agent.prompt("Pose a synthetic caller-owned check.");
		assert.equal(faux.state.callCount, 1);
		assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolCallId === "caller-owned-question" && !m.isError));
	});

	it("stands down after two blocked calls and resets on reconstruction", async () => {
		assert.equal(NARRATION_GUARD_MAX_BLOCKS, 2);
		for (let run = 0; run < 2; run++) {
			const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", Array.from({ length: 3 }, (_, i) =>
				fauxAssistantMessage([narration(), guardQuestion(`budget-${i}`)], { stopReason: "toolUse" })));
			const agent = createTeacherAgent(undefined, { engine });
			await agent.prompt("Pose a synthetic check.");
			assert.equal(faux.state.callCount, 3);
			const results = agent.state.messages.filter((m) => m.role === "toolResult" && m.toolName === "quiz");
			assert.deepEqual(results.map((m) => m.role === "toolResult" && m.isError), [true, true, false]);
		}
	});

	for (const type of ["predict", "check"] as const) {
		it(`allows a legitimate ${type} with plain thinking and no prose`, async () => {
			const question = fauxToolCall("quiz", { ...guardQuizInput, type }, { id: "question-only" });
			const { engine, faux } = scripted("anthropic", "claude-haiku-5-5", [
				fauxAssistantMessage([fauxThinking("Synthetic internal planning."), question], { stopReason: "toolUse" }),
			]);
			const agent = createTeacherAgent(undefined, { engine });
			await agent.prompt("Pose a synthetic question without commentary.");
			assert.equal(faux.state.callCount, 1);
			assert.ok(agent.state.messages.some((m) => m.role === "toolResult" && m.toolCallId === "question-only" && !m.isError));
		});
	}

	for (const stopReason of ["error", "aborted", "length"] as const) {
		it(`${stopReason} output/question generation never becomes successful delivery`, async () => {
			const steps = [fauxAssistantMessage([narration(), outputCall("Unfinished lesson."), guardQuestion("unfinished-question")], { stopReason })];
			if (stopReason === "length") steps.push(fauxAssistantMessage([guardQuestion("length-retry")], { stopReason: "toolUse" }));
			const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", steps);
			const agent = createTeacherAgent(undefined, { engine });
			await agent.prompt("Pose a synthetic check.");
			assert.equal(faux.state.callCount, stopReason === "length" ? 2 : 1);
			const results = agent.state.messages.filter((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL);
			assert.equal(results.length, stopReason === "length" ? 1 : 0);
			assert.ok(results.every((m) => m.role === "toolResult" && m.isError));
			const messages = agent.state.messages.map((m, i) => ({ ...m, id: `failed-${i}` })) as LhMessage[];
			assert.deepEqual(prose(projectView(messages)), []);
		});
	}
});

describe("one turn, one copy of each message, and a reply always delivered (F-C-04, F-C-06, F-C-12)", () => {
	const words = (n: number, w = "word") => Array.from({ length: n }, (_, i) => `${w}${i % 40}`).join(" ");
	const A = "A monad is a wrapper type with two operations: pure puts a plain value inside the wrapper, and bind unwraps a value, applies a function, and returns a new wrapped result. With Maybe, one Nothing stops everything after it.";
	const A2 = "A monad (programming sense) is a wrapper type with two operations: pure puts a plain value inside, and bind unwraps the value, applies a function and returns a new wrapped result. With Maybe one Nothing stops everything after it.";

	it("a reworded copy of a message already delivered this turn is not shown again", async () => {
		const { engine } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(A, "s1")], { stopReason: "toolUse" }),
			fauxAssistantMessage([outputCall(A2, "s2")], { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("what's a monad?");
		const results = agent.state.messages.filter((m) => m.role === "toolResult") as Array<{ isError?: boolean; content: Array<{ text?: string }> }>;
		assert.equal(results.length, 2);
		assert.equal(results[0]!.isError, false);
		assert.equal(results[1]!.isError, true);
		assert.match(results[1]!.content[0]!.text ?? "", /Already shown/);
		const messages = agent.state.messages.map((m, i) => ({ ...m, id: `dup-${i}` })) as LhMessage[];
		assert.deepEqual(prose(projectView(messages)), [A]);
	});

	it("a short question's long answer is held once outside a lesson, and its shorter resend goes through", async () => {
		const { engine } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(`${A} ${words(150)}`, "s1")], { stopReason: "toolUse" }),
			fauxAssistantMessage([outputCall(A, "s2")], { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		]);
		const agent = createTeacherAgent(undefined, { engine, messages: [newUserMessage("real quick, what's a monad?")] as never });
		await agent.continue();
		const results = agent.state.messages.filter((m) => m.role === "toolResult") as Array<{ isError?: boolean; content: Array<{ text?: string }> }>;
		assert.equal(results[0]!.isError, true);
		assert.match(results[0]!.content[0]!.text ?? "", /short answer/);
		assert.equal(results[1]!.isError, false, "the held draft never reached the learner, so its resend is not a copy");
	});

	it("a run about to end showing the learner nothing gets one note, and the reply arrives in the same turn", async () => {
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([fauxThinking("The answer, written where the learner cannot see it.")]),
			(context) => {
				assert.ok(context.messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes("did not reach the learner")));
				return fauxAssistantMessage([outputCall("Shaders are small GPU programs.", "s1")], { stopReason: "toolUse" });
			},
			fauxAssistantMessage(""),
		]);
		const agent = createTeacherAgent(undefined, { engine, replyOwed: true });
		await agent.prompt("what's a shader again?");
		assert.equal(faux.state.callCount, 2, "the reply the note asked for ends the run: no extra call just to close the turn (F-D-03)");
		const messages = agent.state.messages.map((m, i) => ({ ...m, id: (m as { id?: string }).id ?? `nudge-${i}` })) as LhMessage[];
		assert.deepEqual(prose(projectView(messages)), ["Shaders are small GPU programs."], "the note itself is never shown");
	});

	it("the note is sent once per run, and never for a background delivery", async () => {
		const empty = () => fauxAssistantMessage([fauxThinking("Nothing for the learner.")]);
		const owed = scripted("anthropic", "claude-opus-5-5", [empty(), empty(), empty()]);
		await createTeacherAgent(undefined, { engine: owed.engine, replyOwed: true }).prompt("hi");
		assert.equal(owed.faux.state.callCount, 2, "one nudge, then the turn's end check shows the failure with Retry");
		const quiet = scripted("anthropic", "claude-opus-5-5", [empty(), empty()]);
		await createTeacherAgent(undefined, { engine: quiet.engine }).prompt("A background result arrived.");
		assert.equal(quiet.faux.state.callCount, 1);
	});
});

describe("a check question is never asked again in the same words (F-C-12)", () => {
	it("a question asked earlier in the session and passed over is bounced once; a new angle goes through", async () => {
		const { createSectionGuard, opensWithVerdict } = await import("../src/agent/tools/send-to-user.ts");
		const q = "A triangle has 3 vertices and covers 10,000 pixels on screen. How many times does each shader run?";
		const history = [
			newUserMessage("teach me the pipeline"),
			assistant([{ type: "toolCall", id: "ex1", name: "explain", arguments: { type: "check", question: q, correctAnswer: "3 and 10,000" } }], "a-ex1"),
			{ id: "r-ex1", role: "toolResult", toolCallId: "ex1", toolName: "explain", content: [{ type: "text", text: "{\"kind\":\"explain\",\"text\":\"ok continue?\"}" }], isError: false, timestamp: 1 },
			newUserMessage("ok continue"),
		];
		const guard = createSectionGuard(history);
		let ran = 0;
		const tool = guard.wrapQuestion({ name: "explain", label: "explain", description: "", parameters: {} as never, execute: async (_id: string, _args: unknown) => { ran++; return { content: [{ type: "text" as const, text: "asked" }], details: {} }; } });
		const again = await tool.execute("c1", { question: q } as never);
		assert.equal((again as { isError?: boolean }).isError, true);
		assert.match(JSON.stringify(again.content), /already asked this/);
		await tool.execute("c2", { question: "Why does the fragment count follow pixel coverage rather than the vertex count?" } as never);
		assert.equal(ran, 1);
		assert.equal(opensWithVerdict("Not pure red. The corner colours are only inputs."), true);
	});
});

describe("a hold never leaves the learner with less than the answer (F-F-02)", () => {
	const words = (n: number, w = "fact") => Array.from({ length: n }, (_, i) => `${w}${i % 40}`).join(" ");
	const LONG = `Two things are still open in this course, and the re-exam decides it. ${words(150)}.`;
	const ask = (id = "q1", question = "Which parts have you already read?") => ({ type: "toolCall" as const, id, name: "ask_user_question", arguments: { question } });
	const results = (agent: { state: { messages: unknown[] } }) => agent.state.messages.filter((m) => (m as { role?: string }).role === "toolResult" && (m as { toolName?: string }).toolName === SEND_TO_USER_TOOL) as Array<{ isError?: boolean; details?: { held?: boolean; deliveredAsHeld?: boolean } }>;
	const view = (agent: { state: { messages: unknown[] } }) => projectView(agent.state.messages.map((m, i) => ({ ...(m as object), id: (m as { id?: string }).id ?? `h-${i}` })) as LhMessage[]);

	it("a held answer followed by a question card in the same response is delivered, before the card (AI-11 turn 1)", async () => {
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(LONG, "s1"), ask()], { stopReason: "toolUse" }),
		]);
		const agent = factories.prober({ engine, messages: [newUserMessage("what should I focus on now?")] as never });
		await agent.continue();
		assert.equal(faux.state.callCount, 1, "delivering the held draft costs no model call");
		const [r] = results(agent);
		assert.equal(r!.isError, false);
		assert.equal(r!.details?.deliveredAsHeld, true);
		assert.deepEqual(prose(view(agent)), [LONG.trim()], "the learner sees the answer, not only the question");
	});

	it("a hold the model never rewrites (it ends the turn instead) delivers the original", async () => {
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(LONG, "s1")], { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		]);
		const agent = createTeacherAgent(undefined, { engine, messages: [newUserMessage("where am I with this course?")] as never });
		await agent.continue();
		assert.equal(faux.state.callCount, 2);
		assert.deepEqual(prose(view(agent)), [LONG.trim()]);
	});

	it("a rewrite delivered in the same run settles the hold: only the rewrite is shown", async () => {
		const SHORT = "Two things are still open, and the re-exam on 11 Dec decides it: the written exam first, then the last lab.";
		const { engine } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(LONG, "s1")], { stopReason: "toolUse" }),
			fauxAssistantMessage([outputCall(SHORT, "s2")], { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
		]);
		const agent = createTeacherAgent(undefined, { engine, messages: [newUserMessage("where am I with this course?")] as never });
		await agent.continue();
		const [held, rewrite] = results(agent);
		assert.equal(held!.isError, true, "the held draft stays held");
		assert.equal(rewrite!.isError, false);
		assert.deepEqual(prose(view(agent)), [SHORT]);
	});

	it("every hold path is covered: a prober's question-ending message stands as the ask, and the card repeating it is dropped", async () => {
		const ANSWER = "The written exam is the bigger part, so start there: chapters 3 to 5 carry most of the marks.";
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(`${ANSWER} Do you want the chapter list?`, "s1"), ask("q1", "Do you want the chapter list?")], { stopReason: "toolUse" }),
		]);
		const agent = factories.prober({ engine, messages: [newUserMessage("what should I focus on now?")] as never });
		await agent.continue();
		assert.equal(faux.state.callCount, 1);
		assert.deepEqual(prose(view(agent)), [`${ANSWER} Do you want the chapter list?`], "the prose question is the turn's one ask; the card is dropped");
	});

	it("a held lesson reply is delivered when the model asks its question without the rewrite", async () => {
		const { createSectionGuard } = await import("../src/agent/tools/send-to-user.ts");
		assert.equal(typeof createSectionGuard, "function");
		const history = [
			newUserMessage("teach me the pipeline"),
			assistant([{ type: "toolCall", id: "ex1", name: "explain", arguments: { type: "check", question: "What does the VAO hold?", correctAnswer: "the layout" } }], "a-ex1"),
			{ id: "r-ex1", role: "toolResult", toolCallId: "ex1", toolName: "explain", content: [{ type: "text", text: "{\"kind\":\"explain\",\"text\":\"the stride and offset\"}" }], isError: false, timestamp: 1 },
		];
		const BIG = `Right on the core: the layout is stride and offset. ${words(190)}.`;
		const { engine, faux } = scripted("anthropic", "claude-opus-5-5", [
			fauxAssistantMessage([outputCall(BIG, "s1"), ask("q2", "What happens to the three corners next?")], { stopReason: "toolUse" }),
			fauxAssistantMessage([ask("q3", "What happens to the three corners next?")], { stopReason: "toolUse" }),
		]);
		const agent = createTeacherAgent(undefined, { engine, lessonSession: true, messages: history as never });
		await agent.continue();
		assert.ok(faux.state.callCount <= 2);
		assert.deepEqual(prose(view(agent)), [BIG.trim()], "the question never stands in for the answer");
	});
});

describe("a reply between the budget and the maximum is not held: no resend, no re-asked question (F-D-03 calls)", () => {
	it("162 words after an answer go through at once with a note; over 170 is held once", async () => {
		const { createSectionGuard } = await import("../src/agent/tools/send-to-user.ts");
		const history = [
			newUserMessage("teach me"),
			assistant([{ type: "toolCall", id: "ex1", name: "explain", arguments: { type: "check", question: "What does the VAO hold?", correctAnswer: "layout" } }], "a-ex1"),
			{ id: "r-ex1", role: "toolResult", toolCallId: "ex1", toolName: "explain", content: [{ type: "text", text: "{\"kind\":\"explain\",\"text\":\"stride and offset\"}" }], isError: false, timestamp: 1 },
		];
		const w = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
		const send = createSectionGuard(history).wrapSend(sendToUserTool);
		const mid = await send.execute("s1", { message: `Right: stride and offset. ${w(158)}` } as never);
		assert.notEqual((mid as { isError?: boolean }).isError, true, "delivered at once");
		assert.match(JSON.stringify(mid.content), /Next time cut it/);
		const send2 = createSectionGuard(history).wrapSend(sendToUserTool);
		const big = await send2.execute("s2", { message: `Right: stride and offset. ${w(190)}` } as never);
		assert.equal((big as { isError?: boolean }).isError, true);
		assert.equal((big as { details?: { held?: boolean } }).details?.held, true);
	});
});
