import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StopReason,
	type StreamFunction,
	type ThinkingLevel,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { AnthropicEffort } from "@earendil-works/pi-ai/api/anthropic-messages";
import { parseStreamingJson, parseToolCallArguments } from "@earendil-works/pi-ai/utils/json-parse";

import { externalCliEnv } from "../../core/auth-env.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { ClaudeLaunchError, createClaudeLauncher } from "./launch.ts";
import { parseCliLine, type CliBlock, type CliEvent, type CliUsage } from "./cli-events.ts";
import { ClaudeCodeError } from "./constants.ts";
import { ContextWindowProbe } from "./context-window.ts";
import { addLiveProcess, getLiveProcess, removeLiveProcess, trackProcess, untrackProcess, type LiveProcess } from "./live-processes.ts";
import { configurationForReuse, conversationForReuse } from "./reuse-context.ts";
import { BRIDGE_SERVER_NAME, createToolBridge, toolNameFromMcp, type PendingToolCall, type ToolBridge } from "./tool-bridge.ts";
import { commitSession, invalidateSession, planSession, releaseSessionPlan, type SessionPlan } from "./session-resume.ts";
import { toClaudeInput, toResumedUserContent, toStreamJsonLine } from "./transcript.ts";
import { createWatchdog, plainDuration, STREAM_QUIET_MS, type Watchdog } from "../../server/course-setup/watch.ts";
import { currentFeature } from "../call-guard.ts";

type RunClaudeOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal };

type ClaudeChild = ChildProcessWithoutNullStreams | null;
export type RunClaude = (args: string[], options: RunClaudeOptions) => ClaudeChild | Promise<ClaudeChild>;

// A held MCP call lasts until pi calls back with the tool result, which for a question tool is
// whenever the learner answers; this must outlast the live-process idle timeout so the CLI never
// times out first.
// A held call sends no progress, so the CLI's separate idle timeout (300 s by default) needs
// the same bound, or it aborts an unanswered question first.
const MCP_TOOL_TIMEOUT_MS = 30 * 60_000;

/** How long a persisted session's CLI gets to exit by itself after its final answer before it is ended. */
const SESSION_EXIT_GRACE_MS = 8_000;

/**
 * The same call, allowing one encoding difference: a model may send an object argument as a JSON string, and the CLI
 * decodes it before the MCP call (the course plan, 7 Nov: 20 minutes of work refused). The content must still be
 * identical; the harness heals the string the same way (healEncodedArguments).
 */
export function sameArguments(a: unknown, b: unknown): boolean {
	if (isDeepStrictEqual(a, b)) return true;
	const decoded = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };
	if (typeof a === "string" && b !== null && typeof b === "object") return isDeepStrictEqual(decoded(a), b);
	if (typeof b === "string" && a !== null && typeof a === "object") return isDeepStrictEqual(decoded(b), a);
	if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a), kb = Object.keys(b);
	return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameArguments((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** The first path where two JSON values differ, with both values in short ("plan.modules.3.title: "a" vs "b""). */
export function firstDifference(a: unknown, b: unknown, at = "arguments"): string {
	const short = (v: unknown) => { const s = JSON.stringify(v) ?? String(v); return s.length > 80 ? `${s.slice(0, 80)}…` : s; };
	if (isDeepStrictEqual(a, b)) return "";
	if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || a === null || b === null || typeof a !== "object") return `${at}: ${short(a)} (${Array.isArray(a) ? "array" : typeof a}) vs ${short(b)} (${Array.isArray(b) ? "array" : typeof b})`;
	const ka = Object.keys(a as object), kb = Object.keys(b as object);
	for (const k of new Set([...ka, ...kb])) {
		if (!(k in (a as object))) return `${at}.${k}: missing in the streamed call`;
		if (!(k in (b as object))) return `${at}.${k}: missing in the MCP call`;
		const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
		if (d) return d;
	}
	return `${at}: same keys and values, different shape`;
}

const PRIVATE_FILE_MODE = 0o600;

const EFFORTS: Record<ThinkingLevel, AnthropicEffort> = {
	minimal: "low",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

const STOP_REASONS: Record<string, StopReason> = {
	end_turn: "stop",
	pause_turn: "stop",
	stop_sequence: "stop",
	max_tokens: "length",
	tool_use: "toolUse",
	refusal: "error",
};

const REFUSAL_MESSAGE = "The model refused to complete the request";
const ABORT_MESSAGE = "Request was aborted";
const START_FAILED_MESSAGE = "claude CLI failed to start";
const NO_STOP_REASON_MESSAGE = "claude CLI ended the message without a stop reason";
const NOT_SIGNED_IN_ERROR = "authentication_failed";

export function toEffort(level: ThinkingLevel | undefined): AnthropicEffort {
	return level ? EFFORTS[level] : "medium";
}

type ClaudeArgsInput = {
	model: string;
	effort: AnthropicEffort;
	systemPromptFile: string;
	mcpConfigFile: string;
	allowedTools: string[];
	/** A per-chat CLI session (opt-in, session-resume.ts); without it the CLI keeps no session. */
	session?: { mode: "fresh" | "resume"; id: string };
};

export function toClaudeArgs(input: ClaudeArgsInput): string[] {
	return [
		"-p",
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--verbose",
		"--include-partial-messages",
		"--model",
		input.model,
		"--effort",
		input.effort,
		"--system-prompt-file",
		input.systemPromptFile,
		"--tools",
		"",
		"--strict-mcp-config",
		"--mcp-config",
		input.mcpConfigFile,
		// Keep native user auth/routing, but override its instruction channels.
		// Settings env can replace inherited env, so pin the memory switch here too.
		"--setting-sources",
		"user",
		"--settings",
		JSON.stringify({ disableAllHooks: true, outputStyle: "default", env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }),
		"--disable-slash-commands",
		...(input.session ? [input.session.mode === "resume" ? "--resume" : "--session-id", input.session.id] : ["--no-session-persistence"]),
		"--permission-prompts",
		"none",
		...(input.allowedTools.length > 0 ? ["--allowedTools", input.allowedTools.join(",")] : []),
	];
}

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

function getAssistantErrorMessage(error: string, text: string): string {
	return error === NOT_SIGNED_IN_ERROR ? ClaudeCodeError.NotSignedIn : text || error;
}

class ClaudeTurn {
	private readonly output: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	private readonly contentIndexes = new Map<number, number>();
	private readonly partialJson = new Map<number, string>();
	private readonly toolBlocks = new Map<number, ToolCall>();
	private readonly intents: ToolCall[] = [];
	/** The current message called a harness tool by its bare name; the CLI rejects that call itself. */
	skippedBareCall = false;
	started = false;
	finished = false;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
	) {
		this.output = createOutput(model);
	}

	handle(event: CliEvent): void {
		if (this.finished) return;

		switch (event.type) {
			case "messageStart":
				this.skippedBareCall = false;
				this.updateUsage(event.usage);
				this.start();
				return;

			case "blockStart":
				this.startBlock(event.index, event.block);
				return;

			case "textDelta": {
				const found = this.getBlock(event.index);
				if (!found) return;

				const { contentIndex, block } = found;
				if (block.type !== "text") return;

				block.text += event.text;
				this.stream.push({ type: "text_delta", contentIndex, delta: event.text, partial: this.output });
				return;
			}

			case "thinkingDelta": {
				const found = this.getBlock(event.index);
				if (!found) return;

				const { contentIndex, block } = found;
				if (block.type !== "thinking") return;

				block.thinking += event.thinking;
				this.stream.push({ type: "thinking_delta", contentIndex, delta: event.thinking, partial: this.output });
				return;
			}

			case "toolInputDelta": {
				const found = this.getBlock(event.index);
				if (!found) return;

				const { block } = found;
				if (block.type !== "toolCall") return;

				const partialJson = (this.partialJson.get(event.index) ?? "") + event.partialJson;
				this.partialJson.set(event.index, partialJson);
				block.arguments = parseStreamingJson(partialJson);
				return;
			}

			case "blockStop":
				this.stopBlock(event.index);
				return;

			case "messageDelta":
				this.updateUsage(event.usage);
				if (event.stopReason) this.setStopReason(event.stopReason);
				return;

			case "messageStop":
				// Tool intent is not execution admission. The process publishes only
				// calls that actually reach the authenticated MCP bridge.
				if (this.output.stopReason === "toolUse") return;
				// 8 Nov: Haiku ended a first turn with thinking only. The CLI then nudges the model itself ("no visible
				// output, please continue") and the real reply follows in the same query; finishing here dropped it and
				// the learner saw nothing. An empty end waits for that retry; the query's result ends it either way.
				if (this.output.stopReason === "stop" && !this.hasVisibleOutput()) return;
				this.finish();
				return;

			case "resultDone":
				// The query is over: whatever was not finished by a message (an empty end the CLI did not retry) ends here.
				this.finish();
				return;

			case "assistantError":
				this.fail(getAssistantErrorMessage(event.error, event.text), "error");
				return;

			case "resultError":
				this.fail(event.text, "error");
				return;
		}
	}

	private hasVisibleOutput(): boolean {
		return this.intents.length > 0 || this.output.content.some((block) => block.type === "toolCall" || (block.type === "text" && block.text.trim() !== ""));
	}

	get waitingForAdmission(): boolean { return !this.finished && this.output.stopReason === "toolUse"; }

	getIntents(): ToolCall[] { return this.intents; }

	getMessage(): AssistantMessage { return this.output; }

	setContextWindow(tokens: number | undefined): void {
		if (!this.finished && tokens !== undefined) this.output.cliContextWindow = tokens;
	}

	admit(calls: ToolCall[]): void {
		this.start();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.output.stopReason = "toolUse";
		this.finish();
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;

		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	private start(): void {
		if (this.started) return;

		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private startBlock(index: number, block: CliBlock): void {
		const contentIndex = this.output.content.length;
		this.contentIndexes.set(index, contentIndex);

		switch (block.type) {
			case "text":
				this.output.content.push({ type: "text", text: "" });
				this.stream.push({ type: "text_start", contentIndex, partial: this.output });
				return;

			case "thinking":
				this.output.content.push({ type: "thinking", thinking: "" });
				this.stream.push({ type: "thinking_start", contentIndex, partial: this.output });
				return;

			case "toolUse":
				if (!block.name.startsWith(`mcp__${BRIDGE_SERVER_NAME}__`)) {
					// A call outside our MCP bridge (a harness tool by its bare name, or a CLI-native tool such as
					// WebSearch, WebFetch, Task or ToolSearch the model remembers). With --tools "" the CLI has no
					// such tool, answers with an error result, and the model retries under the MCP name or goes on.
					// Never admit it to the harness; just wait for the CLI's rejection.
					this.skippedBareCall = true;
					return;
				}
				this.toolBlocks.set(index, { type: "toolCall", id: block.id, name: toolNameFromMcp(block.name), arguments: {} });
				return;
		}
	}

	private getBlock(index: number): { contentIndex: number; block: AssistantMessage["content"][number] } | null {
		const tool = this.toolBlocks.get(index);
		if (tool) return { contentIndex: -1, block: tool };
		const contentIndex = this.contentIndexes.get(index);
		if (contentIndex === undefined) return null;

		const block = this.output.content[contentIndex];
		return block ? { contentIndex, block } : null;
	}

	private stopBlock(index: number): void {
		const found = this.getBlock(index);
		if (!found) return;

		const { contentIndex, block } = found;
		this.contentIndexes.delete(index);

		switch (block.type) {
			case "text":
				this.stream.push({ type: "text_end", contentIndex, content: block.text, partial: this.output });
				return;

			case "thinking":
				this.stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: this.output });
				return;

			case "toolCall":
				Object.assign(block, parseToolCallArguments(this.partialJson.get(index) ?? ""));
				this.partialJson.delete(index);
				this.toolBlocks.delete(index);
				this.intents.push(block);
				return;
		}
	}

	private updateUsage(usage: CliUsage): void {
		Object.assign(this.output.usage, usage);

		const { input, output, cacheRead, cacheWrite } = this.output.usage;
		this.output.usage.totalTokens = input + output + cacheRead + cacheWrite;
	}

	private setStopReason(stopReason: string): void {
		const mapped = STOP_REASONS[stopReason];

		if (!mapped) {
			this.output.stopReason = "error";
			this.output.errorMessage = `Unhandled stop reason: ${stopReason}`;
			return;
		}

		this.output.stopReason = mapped;
	}

	private finish(): void {
		const { stopReason } = this.output;

		if (stopReason === "error") {
			this.fail(this.output.errorMessage ?? REFUSAL_MESSAGE, "error");
			return;
		}

		if (stopReason === "pending" || stopReason === "aborted") {
			this.fail(this.output.errorMessage ?? NO_STOP_REASON_MESSAGE, "error");
			return;
		}

		this.finished = true;
		this.stream.push({ type: "done", reason: stopReason, message: this.output });
		this.stream.end();
	}
}

type TurnFiles = { cwd: string; privateDir: string; systemPromptFile: string; mcpConfigFile: string; /** The cwd belongs to a chat's CLI session and outlives the turn. */ keepCwd?: boolean };

async function createTurnFiles(systemPrompt: string, mcpConfig: string, fixedCwd?: string): Promise<TurnFiles> {
	if (fixedCwd) await mkdir(fixedCwd, { recursive: true });
	const cwd = fixedCwd ?? await mkdtemp(join(tmpdir(), "claude-code-cwd-"));
	let privateDir: string | undefined;
	try {
		privateDir = await mkdtemp(join(tmpdir(), "claude-code-private-"));
		const systemPromptFile = join(privateDir, "system-prompt.md");
		const mcpConfigFile = join(privateDir, "mcp.json");
		await writeFile(systemPromptFile, systemPrompt, { mode: PRIVATE_FILE_MODE });
		await writeFile(mcpConfigFile, mcpConfig, { mode: PRIVATE_FILE_MODE });
		return { cwd, privateDir, systemPromptFile, mcpConfigFile, keepCwd: !!fixedCwd };
	} catch (error) {
		await Promise.all([...(fixedCwd ? [] : [rm(cwd, { recursive: true, force: true })]), ...(privateDir ? [rm(privateDir, { recursive: true, force: true })] : [])]);
		throw error;
	}
}

async function removeTurnResources(bridge: ToolBridge, files: TurnFiles): Promise<void> {
	await Promise.all([
		bridge.close(),
		...(files.keepCwd ? [] : [rm(files.cwd, { recursive: true, force: true })]),
		rm(files.privateDir, { recursive: true, force: true }),
	]);
}

/**
 * Ends the CLI and everything it started. On Windows `child.kill()` only terminates the one pid and leaves its
 * children behind, so the whole tree goes first with `taskkill /T /F` (it must run while the parent is still alive,
 * or the tree can no longer be walked); `child.kill()` stays as the fallback and the only call elsewhere.
 */
function endProcessTree(child: ChildProcessWithoutNullStreams, signal?: NodeJS.Signals): void {
	if (process.platform === "win32" && typeof child.pid === "number") {
		try {
			spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
				.on("error", () => {})
				.unref();
		} catch { /* taskkill missing: child.kill() below still ends the main process */ }
	}
	child.kill(signal);
}

class ClaudeProcess implements LiveProcess {
	toolCallIds: string[] = [];
	private stderr = "";
	private closed = false;
	private stopping = false;
	private killTimer: NodeJS.Timeout | undefined;
	private signal: AbortSignal | undefined;
	private sourceCalls: ToolCall[] = [];
	private sourceComplete = false;
	private admitted: PendingToolCall[] = [];
	private readonly cancelledIds = new Set<string>();
	private pendingError: string | undefined;
	/** Persisted CLI session (opt-in): after a final answer the CLI is left to exit on its own so its session file is complete. */
	private graceful = false;
	private commitOnClose = false;
	private superseded = false;
	/** The history up to the held tool calls was committed when they were admitted (the CLI keeps the call; on resume it closes it as interrupted and the learner's answer follows as text). */
	private heldCommitted = false;
	private exitCode: number | null = null;
	private contextWindow: number | undefined;
	private contextProbe: ContextWindowProbe | undefined;
	/** Runs only while the harness waits for the CLI (not while a tool runs or a question waits for the learner). */
	private quiet: Watchdog | undefined;

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly bridge: ToolBridge,
		private readonly files: TurnFiles,
		private turn: ClaudeTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
		private readonly persist?: { plan: SessionPlan; fallback: () => void },
	) {}

	start(stdinLine: string, signal: AbortSignal | undefined): void {
		trackProcess(this);
		this.child.once("close", (code: number | null) => { this.exitCode = code; this.handleClose(`claude CLI exited with code ${code}`); });
		this.child.once("error", (error) => {
			console.error("claude CLI process failed:", error);
			if (!this.fallBackToFresh()) this.turn.fail(START_FAILED_MESSAGE, "error");
			this.handleClose(START_FAILED_MESSAGE);
		});
		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-65_536); });
		this.child.stdin.on("error", (error) => console.error("claude CLI stdin closed early:", error));
		this.contextProbe = new ContextWindowProbe(
			(line) => this.child.stdin.write(`${line}\n`),
			() => { if (!this.stopping) this.child.stdin.write(`${stdinLine}\n`); },
			(tokens) => { this.contextWindow = tokens; this.turn.setContextWindow(tokens); },
		);
		createInterface({ input: this.child.stdout }).on("line", (line) => {
			this.quiet?.beat();
			try { this.handleLine(line); }
			catch { this.fail("claude CLI emitted malformed stream output"); }
		});
		this.setSignal(signal);
		if (!this.stopping) this.contextProbe.start();
		this.watchQuiet();
	}

	/** A CLI that sends nothing for STREAM_QUIET_MS while its turn is open is hung (7 Nov: a plan stage sat "running" for 10 minutes): fail the turn with a plain reason and end the process tree. */
	private watchQuiet(): void {
		this.quiet?.stop();
		this.quiet = undefined;
		if (this.stopping || this.closed || this.turn.finished) return;
		const quietMs = Number(process.env.LH_STREAM_QUIET_MS) > 0 ? Number(process.env.LH_STREAM_QUIET_MS) : STREAM_QUIET_MS; // env: tests only
		this.quiet = createWatchdog(quietMs, () => {
			if (this.stopping || this.closed || this.turn.finished) return;
			this.fail(`The model process went silent for ${plainDuration(quietMs)} and was stopped.`);
		});
	}

	canContinue(owner: symbol, sessionId: string | undefined, configuration: unknown, messages: Message[], results: ToolResultMessage[]): boolean {
		const conversation = conversationForReuse(messages);
		return !this.stopping && owner === this.owner && !!sessionId && sessionId === this.sessionId
			&& isDeepStrictEqual(configuration, this.configuration)
			&& isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
			&& conversation.length === this.conversation.length + this.admitted.length
			&& results.length === this.admitted.length
			&& new Set(results.map((result) => result.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((result) => result.toolCallId === call.id && result.toolName === call.name));
	}

	continueTurn(turn: ClaudeTurn, messages: Message[], results: ToolResultMessage[], signal: AbortSignal | undefined): void {
		removeLiveProcess(this);
		this.dropHeld(); // the process goes on: its session no longer ends where the commit said
		const admitted = this.admitted;
		this.admitted = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.turn.setContextWindow(this.contextWindow);
		this.sourceComplete = this.sourceCalls.length > 0;
		this.setSignal(signal);
		if (this.stopping) return;
		this.watchQuiet();
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge.resolveToolCall(call, result);
		}
		this.flushAdmissions();
	}

	/** A resumed session that fails before any output (missing file, bad id, CLI error) retries once as today's fresh replay. */
	private fallBackToFresh(): boolean {
		const persist = this.persist;
		if (!persist || persist.plan.mode !== "resume" || this.superseded || this.turn.started || this.turn.finished) return false;
		this.superseded = true;
		this.kill();
		releaseSessionPlan(persist.plan);
		persist.fallback();
		return true;
	}

	/** The turn ended. A persisted session waits for the CLI to exit by itself after a final answer (so the session file is complete); anything else ends it now. */
	private endFinishedTurn(): void {
		if (!this.persist || this.stopping || this.turn.getMessage().stopReason !== "stop") { this.kill(); return; }
		this.graceful = true;
		this.commitOnClose = true;
		this.contextProbe?.close();
		this.child.stdin.end();
		this.killTimer = setTimeout(() => { this.commitOnClose = false; endProcessTree(this.child, "SIGKILL"); }, SESSION_EXIT_GRACE_MS);
		this.killTimer.unref();
	}

	kill(): void {
		this.commitOnClose = false;
		// A killed holder keeps its committed state; free the chat now so the replacement process can resume it.
		if (this.heldCommitted && this.persist) releaseSessionPlan(this.persist.plan);
		removeLiveProcess(this);
		if (this.stopping || this.closed) return;
		this.stopping = true;
		this.quiet?.stop();
		this.contextProbe?.close();
		endProcessTree(this.child);
		this.killTimer = setTimeout(() => endProcessTree(this.child, "SIGKILL"), 1000);
		this.killTimer.unref();
	}

	private dropHeld(): void {
		if (this.heldCommitted && this.persist) invalidateSession(this.persist.plan);
		this.heldCommitted = false;
	}

	fail(message: string): void {
		this.dropHeld();
		// A parallel request can fail after the admitted slice was handed to
		// Pi. Retain that failure for its continuation instead of silently
		// replaying and hiding the compatibility error.
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) this.pendingError = message;
		this.turn.fail(message, "error");
		this.kill();
		if (this.pendingError) addLiveProcess(this);
	}

	consumeFailure(owner: symbol, turn: ClaudeTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	cancelCall(call: PendingToolCall): void {
		this.cancelledIds.add(call.id);
		// Already admitted work belongs to Pi and cannot be undone. A queued
		// request, however, must never become executable after cancellation.
		this.sourceCalls = this.sourceCalls.filter((intent) => intent.id !== call.id);
	}

	/** Only authenticated MCP requests, never stdout intent alone, admit side effects. */
	flushAdmissions(): void {
		if (this.stopping || this.turn.finished || !this.sourceComplete) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;
		const calls: ToolCall[] = [];
		for (const call of pending) {
			const intent = this.sourceCalls.find((candidate) => candidate.id === call.id);
			if (!intent || intent.name !== call.name || !sameArguments(intent.arguments, call.arguments)) {
				// Say where they differ, and keep both for a look: a big submit (the course plan, 7 Nov) failed here with no clue.
				const where = !intent ? "no streamed call with this id" : intent.name !== call.name ? `name ${intent.name} vs ${call.name}` : firstDifference(intent.arguments, call.arguments);
				const dump = join(tmpdir(), `lh-mcp-mismatch-${Date.now()}.json`);
				void writeFile(dump, JSON.stringify({ where, streamed: intent ?? null, mcp: call }, null, 1)).catch(() => {});
				this.fail(`claude CLI compatibility error: MCP call does not match its streamed tool intent (${where}; both saved to ${dump})`);
				return;
			}
			calls.push(intent);
		}
		this.sourceCalls = this.sourceCalls.filter((call) => !pending.some((admitted) => admitted.id === call.id));
		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		this.quiet?.stop(); // the call is in the harness's hands now
		this.turn.admit(calls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (this.persist && !this.superseded) {
			// Committed now, not at exit: the next turn may start (after canContinue kills this process) before this one has closed.
			commitSession(this.persist.plan, this.conversation, false);
			this.heldCommitted = true;
		}
		if (this.sessionId) addLiveProcess(this);
		else this.kill(); // No trusted scope: return the batch, then use fresh replay.
	}

	private readonly abort = () => {
		this.dropHeld();
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private handleLine(line: string): void {
		if (this.stopping || !line.trim()) return;
		if (this.graceful) {
			// 8 Nov: the finished turn's CLI may only close now. A new model message here is generation nobody will read
			// (the incident's dropped retry): stop it at once, and never commit a session that lacks what it wrote.
			if (parseCliLine(line)?.type === "messageStart") {
				console.error("[claude-code] the CLI kept generating after its turn ended; stopped");
				this.kill();
			}
			return;
		}
		if (this.contextProbe?.handle(JSON.parse(line))) return;
		const event = parseCliLine(line);
		if (!event) return;
		// A query's closing result after its turn already ended is not the CLI moving on.
		if (event.type === "resultDone" && this.turn.finished) return;
		if (event.type === "toolResults") {
			const refused = event.ids.findIndex((id) => this.sourceCalls.some((call) => call.id === id));
			if (refused >= 0) {
				// Fail closed, as before, but name the tool and the CLI's own reason (7 Nov: a first lesson died here with no
				// clue which call was refused or why).
				const call = this.sourceCalls.find((c) => c.id === event.ids[refused]);
				const why = (event.texts[refused] ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
				this.fail(`claude CLI refused a harness tool call before MCP admission (${call?.name ?? "unknown tool"}${why ? `: ${why}` : ""})`);
			}
			return;
		}
		// Moving on before held calls were answered means the CLI did not
		// honor this tool wait. Never execute further stdout-only intentions.
		if (this.turn.finished) {
			this.fail("claude CLI moved on while harness tool calls were waiting for results");
			return;
		}
		if (event.type === "messageStart" && this.sourceComplete && this.sourceCalls.length > 0) {
			// Name the calls the CLI left unadmitted and what MCP did receive (7 Nov: a course plan died here with no clue).
			const left = this.sourceCalls.map((call) => `${call.name}#${call.id.slice(-6)}`).join(", ");
			const got = this.bridge.getPendingToolCalls().map((call) => `${call.name}#${call.id.slice(-6)}`).join(", ") || "none";
			this.fail(`claude CLI moved on without admitting its harness tool calls (unadmitted: ${left}; MCP received: ${got})`);
			return;
		}
		if (event.type === "messageStart") this.contextProbe?.refresh();
		if ((event.type === "assistantError" || event.type === "resultError") && this.fallBackToFresh()) return;
		this.turn.handle(event);
		if (this.turn.finished) { this.endFinishedTurn(); return; }
		if (event.type === "messageStop" && this.turn.waitingForAdmission) {
			// A call with malformed JSON never reaches MCP: the CLI answers it with an error and the model retries.
			const all = this.turn.getIntents();
			// A call to a tool this session does not declare (7 Nov: the teacher called `quiz` where only `explain` exists, beside
			// `plan_init`) never reaches MCP either: the CLI answers "No such tool available" once the earlier calls finish, and the
			// model retries. Like malformed JSON it is a model mistake, so it is dropped here, never admitted and never a failure.
			const declared = new Set(this.bridge.allowedTools.map(toolNameFromMcp));
			const intents = all.filter((call) => !(call as { argumentsError?: string }).argumentsError && declared.has(call.name));
			// Only rejected calls: keep the turn open for the model's retry in its next message.
			if (intents.length === 0 && (this.turn.skippedBareCall || all.length > 0)) return;
			if (intents.length === 0 || new Set(intents.map((call) => call.id)).size !== intents.length) {
				this.fail("claude CLI emitted an invalid tool batch");
				return;
			}
			this.sourceCalls = intents.filter((call) => !this.cancelledIds.has(call.id));
			this.sourceComplete = true;
			this.flushAdmissions();
		}
	}

	private handleClose(message: string): void {
		if (this.closed) return;
		this.closed = true;
		this.quiet?.stop();
		this.contextProbe?.close();
		clearTimeout(this.killTimer);
		removeLiveProcess(this);
		untrackProcess(this);
		if (this.pendingError) addLiveProcess(this);
		this.signal?.removeEventListener("abort", this.abort);
		if (this.stderr.trim() && !this.superseded) console.error("claude CLI stderr:", this.stderr.trim());
		if (this.persist) {
			if (this.commitOnClose && this.exitCode === 0 && !this.superseded) commitSession(this.persist.plan, [...this.conversation, ...conversationForReuse([this.turn.getMessage()])]);
			if (!this.superseded) releaseSessionPlan(this.persist.plan);
		}
		if (!this.fallBackToFresh() && !this.superseded) this.turn.fail(message, "error");
		removeTurnResources(this.bridge, this.files).catch((error: unknown) => {
			console.error("claude CLI cleanup failed:", error);
		});
	}
}

function continueLiveProcess(turn: ClaudeTurn, owner: symbol, sessionId: string | undefined, configuration: unknown, messages: Message[], signal: AbortSignal | undefined): boolean {
	const assistantIndex = messages.findLastIndex((message) => message.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((block) => block.type === "toolCall" ? [block.id] : []);
	const process = getLiveProcess(ids, owner, sessionId);
	if (!(process instanceof ClaudeProcess)) return false;
	if (process.consumeFailure(owner, turn)) return true;
	const trailing = messages.slice(assistantIndex + 1);
	const results = trailing.filter((message) => message.role === "toolResult");
	if (trailing.length !== results.length || !process.canContinue(owner, sessionId, configuration, messages, results)) {
		process.kill();
		return false;
	}
	process.continueTurn(turn, messages, results, signal);
	return true;
}

/** The lesson planner writes a whole runbook in one tool call (the P3 run: ~44k output over 15 calls, 32k on its largest): its own cap, whatever the generic setting. */
export const PLANNER_MAX_OUTPUT_TOKENS = 32000;
export function maxOutputTokensFor(feature: string | undefined, generic: string | undefined): string {
	if (feature === "lesson-plan") return process.env.LH_PLANNER_MAX_OUTPUT_TOKENS ?? String(Math.max(PLANNER_MAX_OUTPUT_TOKENS, Number(generic) || 0));
	return generic ?? "64000";
}

function toClaudeEnv(): NodeJS.ProcessEnv {
	// Preserve native CLI auth/routing, including launch-environment credentials.
	// Claude Code chooses the account and billing method, not LearnHarness.
	// Loading user settings also loads ~/.claude/CLAUDE.md and memory files;
	// the tutor's system prompt must not inherit them.
	return {
		...externalCliEnv(),
		MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS),
		CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS),
		CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
		// The CLI caps a reply at 32k output tokens by default; a whole course plan (96 KB of JSON, sent as a string) hit it
		// and was cut off ("last stop: length", 7 Nov). Current models allow 64k. An explicit user setting still wins.
		CLAUDE_CODE_MAX_OUTPUT_TOKENS: maxOutputTokensFor(currentFeature(), process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS),
	};
}

async function startProcess(
	runClaude: RunClaude,
	turn: ClaudeTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	env: NodeJS.ProcessEnv,
	forceFresh = false,
): Promise<void> {
	if (options?.signal?.aborted) { turn.fail(ABORT_MESSAGE, "aborted"); return; }
	const input = toClaudeInput(context.messages);
	const effort = toEffort(options?.reasoning);
	const plan = planSession(options?.sessionId, conversationForReuse(context.messages), createHash("sha256").update(JSON.stringify({ model: model.id, effort, systemPrompt: input.systemPrompt, tools: input.tools })).digest("hex"), input.context, forceFresh);
	let handedOver = false;
	try {
		await startPlannedProcess();
	} finally {
		if (plan && !handedOver) releaseSessionPlan(plan);
	}

	async function startPlannedProcess(): Promise<void> {
	const userContent = plan?.mode === "resume" ? toResumedUserContent(input.conversation, plan.from, plan.sendContext ? input.context : undefined) : input.userContent;
	let cliProcess: ClaudeProcess | undefined;
	const bridge = await createToolBridge(input.tools, {
		onCall: () => cliProcess?.flushAdmissions(),
		onError: (error) => cliProcess?.fail(error.message),
		onCancel: (call) => cliProcess?.cancelCall(call),
	});
	let files: TurnFiles;
	try {
		files = await createTurnFiles(input.systemPrompt, bridge.mcpConfig, plan?.cwd);
	} catch (error) {
		await bridge.close();
		throw error;
	}
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await removeTurnResources(bridge, files);
		return;
	}

	let child: ChildProcessWithoutNullStreams | null;
	try {
		const args = toClaudeArgs({
			model: model.id,
			effort,
			systemPromptFile: files.systemPromptFile,
			mcpConfigFile: files.mcpConfigFile,
			allowedTools: bridge.allowedTools,
			...(plan ? { session: { mode: plan.mode, id: plan.uuid } } : {}),
		});
		child = await runClaude(args, { cwd: files.cwd, env, signal: options?.signal });
	} catch (error) {
		await removeTurnResources(bridge, files);
		throw error;
	}

	if (!child) {
		turn.fail(ClaudeCodeError.CliNotFound, "error");
		await removeTurnResources(bridge, files);
		return;
	}

	handedOver = true;
	const persist = plan ? {
		plan,
		fallback: () => {
			startProcess(runClaude, turn, model, context, options, owner, configuration, env, true).catch((error: unknown) => {
				console.error("claude CLI turn failed:", error);
				turn.fail(options?.signal?.aborted ? ABORT_MESSAGE : error instanceof ClaudeLaunchError ? error.message : START_FAILED_MESSAGE, options?.signal?.aborted ? "aborted" : "error");
			});
		},
	} : undefined;
	cliProcess = new ClaudeProcess(child, bridge, files, turn, owner, options?.sessionId, configuration, structuredClone(conversationForReuse(context.messages)), persist);
	cliProcess.start(toStreamJsonLine(userContent), options?.signal);
	}
}

export function createClaudeCodeStreamFunction(runClaude: RunClaude): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("claude-code stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new ClaudeTurn(stream, model);

		const env = toClaudeEnv();
		// An existing child must not retain stale authentication/routing after env changes.
		const configuration = { request: configurationForReuse(model, context, toEffort(options?.reasoning)), env };
		if (continueLiveProcess(turn, owner, options?.sessionId, configuration, context.messages, options?.signal)) return stream;

		startProcess(runClaude, turn, model, context, options, owner, configuration, env).catch((error: unknown) => {
			console.error("claude CLI turn failed:", error);
			turn.fail(options?.signal?.aborted ? ABORT_MESSAGE : error instanceof ClaudeLaunchError ? error.message : START_FAILED_MESSAGE, options?.signal?.aborted ? "aborted" : "error");
		});

		return stream;
	};
}

export const streamClaudeCode = createClaudeCodeStreamFunction(createClaudeLauncher());
