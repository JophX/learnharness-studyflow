import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { markResumableSession } from "./claude-code/session-resume.ts";
import { endTurnAfterMove, invalidInputResult, questionResult } from "./tool-execute.ts";
import { providerEventObserver } from "./provider-events.ts";
import type { Usage } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import { APP_IDENTITY, piEngineFor, type PiEngine } from "./models.ts";
import { SESSION_CONTEXT_MARK } from "./session-context-mark.ts";
import { effectivePromptSegments, planningDoctrine } from "./prompt-segments.ts";
import { LESSON_PLAN_HEADING } from "../core/contracts/runbook.ts";
import {
	askUserQuestionTool,
	createProberTools,
	createTeacherTools,
	type ProbeDoneContext,
	type ProberToolContext,
	type TeacherToolContext,
} from "./tools.ts";
import { practiceTools, type PracticeToolContext } from "./tools/practice.ts";
import { healToolRecord, withArgumentHeal } from "./tools/heal.ts";
import { createDeliveryGuard, createSectionGuard, withQuizHold, deliverHeldDrafts, restoreHeldPlain, isDroppedQuestion, lessonUnderway, sendToUserApplies, sendToUserTool, createProseAskGuard } from "./tools/send-to-user.ts";
import { lessonTurnNote, lessonTurnState } from "../core/lesson-turn.ts";
import { helpRungIn, helpTurn, type Rung } from "../core/assistance.ts";
import { sessionState, stateBlock, type StateInputs } from "../core/session-state.ts";
import { withLearnerWork } from "./tools/learner-work.ts";
import { makeNarrationGuard, narrationGuardApplies, SEND_TO_USER_DELIVERY_RULE } from "./narration-guard.ts";
import { createReadTool, readTool } from "./tools/read.ts";
import { quizInputObject, quizInputProblems } from "../core/question-core.ts";
import { QUESTION_TOOLS, type EnabledTools } from "../core/pending.ts";
import { toLlmMessages, nativeInputCause, newReplyNudgeMarker, newHeldReplyMarker, PRACTICE_PROBLEM_TOOL, SEND_TO_USER_TOOL, type LhMessage } from "../core/native-messages.ts";
import { leavesLearnerNothing } from "../core/visible-reply.ts";
import type { ChatGPTRequestCycle } from "./chatgpt-request-cycle.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import { companionTools } from "./tools/companion.ts";
import { withMapOnce } from "./tools/course-map.ts";

/**
 * The two teaching-side agents (docs/archive/probe-teach-split.md): the PROBER and
 * the TEACHER. Same transcript, different prompts and tool sets; the
 * chat-handler constructs ONE per request off the transcript's seam
 * (probe_done = teacher) — the STATELESS per-turn engine (docs/
 * docs/archive/pi-engine-swap.md §2): the persisted record is the source of truth, the
 * agent is rebuilt from it every POST and discarded at turn end.
 *
 * Engines are injectable so tests can pass a scripted faux engine and drive
 * deterministic lessons (see tests/chat-flow.test.ts).
 *
 * System prompts are COMPOSED per agent: system-prompt.md (the shared base:
 * agent, voice, philosophy, accuracy) + every numeric-prefix fragment in
 * that agent's directory (src/agent/prompts/prober/ or
 * src/agent/prompts/teacher/), in sorted filename order, then the shared/
 * fragments as a trailing appendix (question tools, learner files,
 * formatting) — the 2026-09-27 reorder: the agent's job and method lead,
 * the mechanics trail. Joined with `---` separators.
 *
 * ONLY numeric-prefix files load — the loader enforces the convention, so
 * non-fragment documentation (README.md, …) can live in the directories
 * without ever leaking into the model's prompt.
 */

/** Which agent's prompt directory to compose. Practice (2026-10-04)
 *  composes ONLY its own directory — see prompt-segments.ts. */
export type AgentKind = "prober" | "teacher" | "practice" | "companion";

// P2 (2026-09-19): segment discovery + override resolution live in ONE
// canonical place now — src/store/prompt-overrides.ts (listSourceSegments
// mirrors this loader's rules, shared/ included). The agent imports it for
// the static-file seam; the local fragment discovery helpers are retired.

/** Exported for tests: assert what composes into the model's prompt.
 *  Composition order: shared base → shared/ fragments (both agents, the
 *  sources-v1 seam for cross-agent doctrine) → the agent's own fragments.
 *
 *  P2 reconciliation (2026-09-19): composition is DELEGATED to the store
 *  module's effectivePromptSegments — one canonical segment-discovery
 *  rule (its listSourceSegments mirrors this loader's, now including
 *  shared/) — so per-segment OVERRIDES ride the same path: a segment
 *  whose switch is ON and whose override file exists composes the
 *  override text instead of the source. `switches` is the settings
 *  record's agent.prompts map (absent key = off), threaded per turn via
 *  AgentBuildOptions.promptSwitches; a switches-less call composes pure
 *  source (byte-identical to the pre-refactor loader — pinned in
 *  tests/prompt-overrides.test.ts). Overrides are a static-file read
 *  through config paths, not request state — the store import carries no
 *  chat/job machinery. */
export function composeInstructions(kind: AgentKind, switches?: Record<string, boolean>): string {
	const segments = effectivePromptSegments(kind, switches ?? {});
	return segments
		.map((s) => (s.enabled ? s.overrideText! : s.sourceText))
		.map((t) => t.trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

// The switch-free source composition, cached per kind (module-load once).
// With promptSwitches provided, baseAgentOptions composes FRESH per turn —
// an override file written while its switch is ON must flip the next
// turn's composition; the cache serves only the switches-less path.
const composedInstructions: Record<AgentKind, string> = {
	prober: composeInstructions("prober"),
	teacher: composeInstructions("teacher"),
	practice: composeInstructions("practice"),
	companion: composeInstructions("companion"),
};

/** The question tools by phase: the prober has probe|recall, the teacher quiz|explain (one of them, by mechanic). */
const QUIZ_TOOL_NAMES = ["quiz", "explain", "probe", "recall"];

/** Prompt text names the quizzing tool only through a placeholder, filled from the session's actual tool list:
 *  {{quiz_tool}} = the quizzing tool this session has. A prompt must never name a tool the session lacks, or the
 *  model calls it and the CLI answers "No such tool". Exported for the guard test. */
export function fillToolPlaceholders(text: string, tools: ReadonlyArray<{ name: string }>): string {
	const names = new Set(tools.map((t) => t.name));
	const quiz = [...names].filter((n) => QUIZ_TOOL_NAMES.includes(n));
	// {{if tool}}...{{/if}}: guidance that only makes sense with that tool; dropped when the session lacks it.
	return text
		.replace(/\{\{if ([a-z_]+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (_m, tool: string, body: string) => (names.has(tool) ? body : ""))
		.replaceAll("{{quiz_tool}}", quiz.length ? quiz.join("` or `") : "the question tool");
}

// Money channel (wave 4): the chat-handler passes a per-turn collector;
// every model call's usage lands in the chat record's turns log
// (ChatStore.appendTurnUsage). The narrow param keeps the seam honest.
export type StepUsageCollector = (usage: Usage) => void;

/** Per-request construction options (the handler wires all of these). */
export interface AgentBuildOptions {
	/** Model + stream function — tests inject a scripted faux engine. */
	engine?: PiEngine;
	callPurpose?: { background: boolean };
	requestCycle?: ChatGPTRequestCycle;
	/** The initial transcript, as pi messages (the record IS agent state). */
	messages?: AgentMessage[];
	/** Money channel: one call per model request. */
	onUsage?: StepUsageCollector;
	/** Tests may pass a bare tool registry to drive deterministic flows.
	 *  An explicit registry is NEVER toggle-filtered — the caller owns it. */
	tools?: Record<string, AgentTool<any>>;
	/** The resolved per-user tool toggles (core/pending EnabledTools — the
	 *  2026-09-19 P2 bridge: Platform's chat-handler passes
	 *  effective.agent.tools; the factories drop any tool explicitly false.
	 *  THE DEFINITIVE toggleable set is TOGGLEABLE_TOOLS (job tools only);
	 *  the filtering is generic, but writes validate against the list). */
	toolToggles?: EnabledTools;
	/** Per-segment system-prompt override SWITCHES (the settings record's
	 *  agent.prompts map, absent key = off — same keys the settings routes
	 *  and effectivePromptSegments use). Provided → the prompt composes
	 *  fresh per turn, honoring enabled overrides (switch on + file
	 *  exists); absent → the cached pure-source composition. */
	promptSwitches?: Record<string, boolean>;
	/** Added to the end of the system prompt: what this session's folder holds. */
	sessionContext?: string;
	/** This session teaches a course lesson, so its first delivery must be lesson-sized. */
	lessonSession?: boolean;
	/** The chat's purpose (record.purpose); "mock-exam" is exempt from the one-question guard. */
	purpose?: string;
	/** What the learner's record says the open step stands on, what to bring back, and whether they listen (server/state-inputs.ts): the State block's new lines. */
	stateInputs?: StateInputs;
	/** Called once per run with what the State block said (the open step, the help it called for, the stall run, its Uses): the server's state log, so a closed step's help comes from the block and never from the teacher's opinion. */
	onState?: (e: { step?: string; help: Rung; stallRun: number; uses: { name: string; tag: string }[] }) => void;
	/** The learner is waiting on this run (their own input, not a background delivery): it must end showing them something. */
	replyOwed?: boolean;
	/** Native conversation identity: the existing persisted chat id, reused
	 * across reconstructed prober, teacher, and practice Agents.
	 * Debug: when set AND LH_PROVIDER_EVENTS=1, raw provider stream events
	 *  (pre-normalization) append to data/debug/provider-events/
	 *  <chatId>.jsonl via providerEventObserver — the GLM-truncation /
	 *  DeepSeek-id incident layer. Absent or env-off → no observer. */
	chatId?: string;
}

/**
 * The turn's question-stop rule (docs/archive/pi-engine-swap.md §2; Wave A
 * 2026-09-26, owner Option A): a question tool call (quiz /
 * ask_user_question) that RESOLVED — its synthetic "question posed" result
 * is not an error — ends the run: the learner's answer arrives as the next
 * POST. A call that FAILED authoring validation (error result) must NOT
 * stop the run — the model retries within the same turn, exactly the old
 * InvalidToolInputError semantics.
 *
 * Question results also carry terminate: true (tool-execute's
 * questionResult), so single-question batches stop natively at the pi
 * loop's own batch check; this finishTurn hook (0.87.1 rename of
 * shouldStopAfterTurn) is the
 * belt-and-suspenders HALF for the mixed batch (a question + other calls
 * in one message) that terminate-only semantics would let run on — the
 * learner cannot answer while a turn is in flight (per-chat 409), so a
 * cleanly-posed question MUST always end the turn. Practice's problem pose
 * has the same wait-for-the-learner contract, including mixed output/problem
 * batches; failed poses must still retry. maxTurns is gone
 * (owner ruling 2026-09-25: no maximum-agent-turns net on the teaching
 * turn).
 */
function makeQuestionStopper(kind: AgentKind) {
	return (context: {
		message: { content: Array<{ type: string; id?: string; name?: string }> };
		toolResults: Array<{ toolCallId: string; isError?: boolean; details?: unknown }>;
	}): boolean => {
		const called = new Set(
			context.message.content
				.filter((c) => c.type === "toolCall" && c.name !== undefined && (
					(QUESTION_TOOLS as readonly string[]).includes(c.name) ||
					(kind === "practice" && c.name === PRACTICE_PROBLEM_TOOL)
				))
				.map((c) => c.id!),
		);
		if (called.size === 0) return false;
		// Stop only when every question/problem pose resolved cleanly. A second question dropped by the one-card rule is not a
		// failed pose: the first stands, so the run ends on it instead of spending a call on the refusal.
		for (const result of context.toolResults) {
			if (called.has(result.toolCallId) && result.isError && !isDroppedQuestion(result)) return false;
		}
		return true;
	};
}

/**
 * The run is about to end (a finished response that called no tool) and the learner's view of it shows nothing: the same
 * check the turn's end makes (visible-reply.ts), applied before the end so it can still be fixed. Never throws.
 */
export function endsShowingNothing(turn: { message: { stopReason?: string; content: ReadonlyArray<{ type: string }> }; newMessages: readonly AgentMessage[] }): boolean {
	if (turn.message.stopReason !== "stop" || turn.message.content.some((b) => b.type === "toolCall")) return false;
	try {
		const seen = turn.newMessages.map((m, i) => ({ ...(m as object), id: (m as { id?: string }).id ?? `run_${i}` }) as LhMessage);
		return leavesLearnerNothing(seen);
	} catch {
		return false;
	}
}

/** A response that only delivered the reply through send_to_user (every call send_to_user, every one shown). */
export function answeredNudge(turn: { message: { content: ReadonlyArray<{ type: string; name?: string }> }; toolResults: ReadonlyArray<{ isError?: boolean }> }): boolean {
	const calls = turn.message.content.filter((b) => b.type === "toolCall");
	return calls.length > 0 && calls.every((b) => b.name === SEND_TO_USER_TOOL) && turn.toolResults.length === calls.length && turn.toolResults.every((r) => !r.isError);
}

function baseAgentOptions(kind: AgentKind, opts: AgentBuildOptions, tools: AgentTool<any, any>[]) {
	// Practice never reaches the role fallback (the handler ALWAYS injects
	// the session's conversation engine — practice rides the same
	// conversation-spec resolution as teaching); the cast keeps AgentKind
	// ("practice" is not a ModelRole) honest about that.
	const engine = opts.engine ?? piEngineFor(kind as "prober" | "teacher");
	const stopper = makeQuestionStopper(kind);
	const narrationGuard = narrationGuardApplies(kind, engine.model, opts.tools !== undefined);
	const basePrompt = opts.promptSwitches
		? composeInstructions(kind, opts.promptSwitches)
		: composedInstructions[kind]!;
	// A teacher plans as it teaches only when no lesson plan was prepared: with the plan's card in its context the planning
	// doctrine (plan_init, the map, course design) is not composed at all (10 Nov review: a segment the prompt says to skip is not composed).
	const planning = kind === "teacher" && !opts.sessionContext?.includes(LESSON_PLAN_HEADING) ? planningDoctrine(opts.promptSwitches ?? {}) : undefined;
	// Stable text first, the per-turn session context last (see session-context-mark.ts): prefix caching keeps the stable part.
	const stablePrompt = fillToolPlaceholders([basePrompt, planning, narrationGuard ? SEND_TO_USER_DELIVERY_RULE : undefined].filter(Boolean).join("\n\n---\n\n"), tools);
	// Where the lesson stands this turn (its opening, an "I don't know", questions with no picture), last in the context, where the
	// decision is made (core/lesson-turn.ts; ENG run 1, 10 Nov). Only the teacher in a lesson; nothing when nothing applies.
	const turnLines = kind === "teacher" && opts.lessonSession ? lessonTurnNote(lessonTurnState(opts.messages ?? [])) : undefined;
	// Who does the work (core/assistance.ts): where help starts this turn (the brief's line, raised by what the learner said
	// about time), what they asked of it, and the research gate below that keeps their search theirs. In every lesson, and in
	// any other teacher session whose brief names dated work it serves (a topic session bound beside a course's next lesson).
	const helpApplies = kind === "teacher" && (opts.lessonSession || helpRungIn(opts.sessionContext) !== undefined);
	const help = helpApplies ? helpTurn({ context: opts.sessionContext, messages: opts.messages ?? [], nowMs: Date.now() }) : undefined;
	const helpLines = help?.lines.length ? help.lines.join("\n") : undefined;
	// The State block (core/session-state.ts): the open step and whose it is, room, load, help, what they have seen; every lesson turn.
	// Every agent kind that teaches has it (10 Nov review 2, Appendix A): the practitioner and the companion read the same lines.
	const stateHelp = help ?? helpTurn({ context: opts.sessionContext, messages: opts.messages ?? [], nowMs: Date.now() });
	const state = sessionState({ context: opts.sessionContext, messages: opts.messages ?? [], nowMs: Date.now(), help: stateHelp, ...(opts.stateInputs ? { inputs: opts.stateInputs } : {}), tools: tools.map((t) => t.name) });
	const stateLines = stateBlock(state);
	try { opts.onState?.({ ...(state.stepId ? { step: state.stepId } : {}), help: state.attempt ? 0 : state.help, stallRun: stateHelp.signals.stallRun, uses: state.uses }); } catch { /* the log is for reading later; a turn never fails on it */ }
	const noteBody = [stateLines, turnLines?.replace(/^# This turn\n/, ""), helpLines].filter(Boolean).join("\n");
	const turnNote = noteBody ? `# This turn\n${noteBody}` : undefined;
	const sessionContext = [opts.sessionContext, turnNote].filter(Boolean).join("\n\n---\n\n") || undefined;
	const systemPrompt = sessionContext ? `${stablePrompt}\n\n${SESSION_CONTEXT_MARK}\n\n${fillToolPlaceholders(sessionContext, tools)}` : stablePrompt;
	// Debug recorder (owner, 2026-10-04): raw provider events when
	// LH_PROVIDER_EVENTS=1 and the caller handed a chatId; undefined is
	// the normal no-observer path (tests, env-off).
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, kind) : undefined;
	const seenInputs = new Set((opts.messages ?? []).map((m) => (m as { id?: string }).id).filter(Boolean));
	const sendsToUser = sendToUserApplies(kind, engine.model, opts.tools !== undefined);
	const sectionGuard = opts.lessonSession && sendsToUser ? createSectionGuard(opts.messages ?? [], { teacher: kind === "teacher", live: () => agent.state.messages }) : null;
	// Every send_to_user, in every chat kind: said once per turn, and a short question's answer kept short outside a lesson.
	const delivery = sendsToUser ? createDeliveryGuard(opts.messages ?? [], { quickBudget: !opts.lessonSession || !lessonUnderway(opts.messages ?? []), otherOpenings: [...(opts.stateInputs?.otherChats ?? []).map((o) => o.open), ...(opts.stateInputs?.recentOpenings ?? [])], ...(opts.purpose ? { purpose: opts.purpose } : {}), noQuizzes: opts.stateInputs?.noQuizzes === true, live: () => agent.state.messages }) : null;
	const proseAsk = !sectionGuard && delivery && (kind === "prober" || kind === "companion") ? createProseAskGuard() : null;
	// A standing "no quizzes" (stored preference, State block): question cards are refused by code, except in a mock exam, whose paper is questions.
	const quizHold = sendsToUser && opts.stateInputs?.noQuizzes === true && opts.purpose !== "mock-exam";
	const finalTools: AgentTool<any, any>[] = [
		...tools.map((tool) => tool.name === "read" && tool.execute === readTool.execute
			? { ...tool, execute: createReadTool(engine.model).execute as AgentTool<any>["execute"] }
			: help && tool.name === "research" ? withLearnerWork(tool, () => help.base)
			: quizHold && (QUESTION_TOOLS as readonly string[]).includes(tool.name) ? withQuizHold(tool)
			: sectionGuard && (QUESTION_TOOLS as readonly string[]).includes(tool.name) ? sectionGuard.wrapQuestion(tool) : proseAsk && (QUESTION_TOOLS as readonly string[]).includes(tool.name) ? proseAsk.wrapQuestion(tool) : tool),
		...(delivery
			? [withArgumentHeal(withMapOnce(delivery.wrapSend(sectionGuard ? sectionGuard.wrapSend(sendToUserTool) : proseAsk ? proseAsk.wrapSend(sendToUserTool) : sendToUserTool), opts.stateInputs?.facts?.slug, opts.stateInputs?.facts?.history.mapSeen))]
			: []),
	];
	// A successful start_studying ends the turn for real, on every provider path (tool-execute.ts endTurnAfterMove).
	const turnEnd = finalTools.some((t) => t.name === "start_studying") ? endTurnAfterMove(finalTools) : { tools: finalTools, ended: () => false, reset: () => {} };
	let nudged = false;
	let plainHeld = false;
	// The Claude Code CLI may keep a session for a real chat (opt-in, claude-code/session-resume.ts); headless runs never do.
	if (opts.chatId) markResumableSession(opts.chatId);
	const agent = new Agent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			// Conditional registry inclusion, like the graph-tool gates: when
			// closed, neither the tool nor its usage instructions reach the model.
			// Match Claude across providers (including OpenRouter), not the API
			// transport. Explicit test registries remain caller-owned.
			tools: turnEnd.tools,
			messages: opts.messages ?? [],
		},
		streamFn: engine.streamFn,
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		// Narration-marked thinking is not learner-facing delivery. The
		// paired hooks track successful output before allowing its question.
		...(narrationGuard ? makeNarrationGuard() : {}),
		// 0.87.1: shouldStopAfterTurn → finishTurn. Same call point (after
		// tool results attach, before turn_end) and `{ action: "end" }` still
		// exits BEFORE the steering poll — the parked-marker stranding our
		// Wave C registerLiveAgent-before-runPiTurn design depends on.
		// undefined preserves normal scheduling (the old boolean false).
		finishTurn: (turn) => {
			const ending = turnEnd.ended() || stopper(turn);
			// The run's last step (ended here, a failed or cut-off response, or a response that called no tool): a held draft
			// whose rewrite never came is delivered now, so a hold never leaves the learner with less than the answer (F-F-02).
			const stop = turn.message.stopReason;
			// Plain final text is learner-visible too (view.ts shows it when no send_to_user delivered): it meets the same guards. Held, it
			// is hidden (message.heldPlain) and resent through send_to_user; if no resend comes, the last step shows it after all.
			if (delivery && !plainHeld && !ending && stop === "stop" && !turn.message.content.some((b) => b.type === "toolCall") && !turn.newMessages.some((m) => (m as { role?: string; toolName?: string; isError?: boolean }).role === "toolResult" && (m as { toolName?: string }).toolName === SEND_TO_USER_TOOL && !(m as { isError?: boolean }).isError)) {
				const text = turn.message.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join(" ");
				const note = delivery.checkPlain(text);
				if (note) {
					plainHeld = true;
					(turn.message as { heldPlain?: boolean }).heldPlain = true;
					agent.steer(newHeldReplyMarker(note));
					return undefined;
				}
			}
			if (sendsToUser && stop !== "aborted" && (ending || stop === "error" || stop === "length" || !turn.message.content.some((b) => b.type === "toolCall"))) restoreHeldPlain(turn.newMessages);
			if (sendsToUser && stop !== "aborted" && (ending || stop === "error" || stop === "length" || !turn.message.content.some((b) => b.type === "toolCall"))) deliverHeldDrafts(turn.newMessages);
			if (ending) return { action: "end" };
			// The reply the note asked for has arrived: the run ends on it, without one more call just to close the turn.
			if (nudged && answeredNudge(turn)) return { action: "end" };
			// THE VISIBLE-REPLY INVARIANT, at its cause: a run about to end having shown the learner nothing (a plain-text reply
			// can come back as hidden thinking: F-C-06) gets one note asking for the reply, so the turn delivers it instead of a
			// "No reply came back" for the learner to retry. Once per run; never for a cut-off (length) or failed response.
			if (opts.replyOwed && !nudged && endsShowingNothing(turn)) {
				nudged = true;
				agent.steer(newReplyNudgeMarker(sendsToUser));
			}
			return undefined;
		},
		// Wave C (2026-09-26, owner correction same day): markers handed to a
		// live run drain from pi's STEERING queue — the lesson loop is one
		// continuous teach→quiz→teach run, so delivery must inject at turn
		// boundaries INSIDE the run, not wait for it to stop (follow-ups).
		// "all" joins every handed marker at one boundary, matching the idle
		// wake's carry-everything semantics (the default "one-at-a-time"
		// would spend one teacher turn per marker).
		steeringMode: "all",
		// Wave B (owner-approved 2026-09-26): the model-facing conversion is
		// THE app seam — markers flatten to their canonical user text
		// (HANDOFF_TEXT / steer text, all single-sourced),
		// UI-only markers (plan-block) drop, the app's id fields strip, and
		// an abort's dangling question call gets its INTERRUPTED result. It
		// must never throw (pi's convertToLlm contract).
		convertToLlm: toLlmMessages,
		prepareRequest: (request) => {
			if (opts.callPurpose) {
				let learner = false, automatic = false;
				const messages = request.context.messages;
				for (const message of messages) {
					const id = (message as { id?: string }).id;
					const cause = nativeInputCause(message, messages.slice(0, messages.indexOf(message)));
					if (cause === "neutral") continue;
					if (id && seenInputs.has(id)) continue;
					if (id) seenInputs.add(id);
					if (cause === "learner" && id) learner = true;
					else automatic = true; // missing/unrecognized identity never grants foreground
				}
				if (automatic) opts.callPurpose.background = true;
				else if (learner) opts.callPurpose.background = false;
			}
			opts.requestCycle?.prepare(request);
		},
	});
	agent.subscribe((event: AgentEvent) => { if (event.type === "agent_start") { turnEnd.reset(); nudged = false; } }); // one flag per run
	if (opts.onUsage) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				// A cancelled call is not a billed step (partial/estimated
				// usage on an aborted message is not money spent).
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

/**
 * The PROBER (agent A): the quizzing tool (quiz, or explain under free
 * recall — no nodeId either way) + ask + probe_done, lean on
 * probing doctrine. Its whole job is bracketing the learner's edge and
 * concluding with the assessment (probe_done) — which also queues the
 * handoff wake (see tools/probe.ts) and is the transcript seam the
 * handler keys teacher construction on.
 */
export function createProberAgent(ctx: ProberToolContext, opts: AgentBuildOptions = {}) {
	return baseAgentOptions("prober", opts, Object.values(createProberTools(ctx, opts.toolToggles)));
}

/**
 * The TEACHER (agent B): enters at planning (the probe is already
 * concluded — its assessment is in the transcript), owns plan_init and the
 * full toolset (teach questions with validated nodeId, the map, research,
 * demos).
 */
export function createTeacherAgent(
	// Optional so tests can construct a bare mock-driven agent (no storage
	// wiring): without ctx the tools fall back to the validation-free
	// question set. The handler ALWAYS passes ctx (the composition root).
	ctx?: TeacherToolContext,
	opts: AgentBuildOptions = {},
) {
	const tools = opts.tools ?? (ctx ? createTeacherTools(ctx, opts.toolToggles) : bareQuestionTools());
	return baseAgentOptions("teacher", opts, Object.values(tools));
}

/** The bare teach question set (tests, bare agents): quiz with the shared
 *  authoring refinement (quizInputProblems, run in execute — returns an
 *  invalidInputResult isError result the model retries on, pi 1.0
 *  convention) but NO per-session nodeId check (no record to read),
 *  plus ask. */
export function bareQuestionTools(): Record<string, AgentTool<any>> {
	// A typed const (not an inline literal): the specific AgentTool typing
	// gives execute its precise Static input; heterogeneous records take
	// AgentTool<any>, whose loose Static would smudge it to unknown.
	const quiz: AgentTool<typeof quizInputObject> = {
		name: "quiz",
		label: "quiz",
		description: "Ask the learner a graded question.",
		parameters: quizInputObject,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const problems = quizInputProblems(input);
			if (problems.length > 0) return invalidInputResult("quiz", problems);
			return questionResult();
		},
	};
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the bare quiz carried NO prepareArguments at all — not even the
	// options-unwrap; now it gets the full standard heal like every tool.
	return healToolRecord({
		quiz,
		ask_user_question: askUserQuestionTool,
	});
}

/**
 * The PRACTITIONER (practice sessions, owner design 2026-10-04): built
 * from turn 1 of a kind:"practice" session — no prober→teacher split,
 * no plan tools, no question tools. Its ENTIRE registry is
 * problem + conclude (tools/practice.ts); the doctrine prompt
 * (prompts/practice/) carries the method. A successful problem pose ends
 * the run, natively for a problem-only batch and via the shared stop hook
 * for a mixed batch (including caller-injected legacy output tools).
 * Practice uses ordinary final prose, not the explicit output tool.
 */
export function createPracticeAgent(ctx: PracticeToolContext, opts: AgentBuildOptions = {}) {
	const tools = opts.tools ?? practiceTools(ctx);
	return baseAgentOptions("practice", opts, Object.values(tools));
}

export type ProberAgent = ReturnType<typeof createProberAgent>;
export type TeacherAgent = ReturnType<typeof createTeacherAgent>;
export type PracticeAgent = ReturnType<typeof createPracticeAgent>;
export type TeachingAgent = ProberAgent | TeacherAgent | PracticeAgent;


/** The COMPANION: a general chat about the learner's calendar and progress. Its own prompt directory, read-only lookups and
 *  the link tool; no question tools, no plan, no graph writes (docs/design/COMPANION_CHAT.md). */
export function createCompanionAgent(ctx: import("./tools/companion.ts").CompanionToolContext, opts: AgentBuildOptions = {}) {
	const tools = opts.tools ?? companionTools(ctx);
	return baseAgentOptions("companion", opts, Object.values(tools));
}
