import { plannerContext } from "../store/folders.ts";
import { meterEntry } from "./token-meter.ts";
import { conceptIndex, graphNodes, graphSize } from "./learner-model.ts";
import { courseProbeDoctrine, purposeDoctrine } from "../agent/prompt-segments.ts";
import { practiceConceptsFor, sessionContextFor } from "./context-pack.ts";
import { companionContextFor, weekContextFor, workspaceContextFor, companionInput, calendarText, companionTodayContext, conceptStateText, coursePlanText, lookUpFor, resolveLink } from "./companion.ts";
import { studyflowWiring } from "./studyflow-actions.ts";
import { noteSettled } from "./summaries.ts";
import { relayPartDone } from "./task-tree.ts";
import { startStudying } from "./start-studying.ts";
import { createCourseFromChat } from "./course-setup/topic-course.ts";
import { studyflowPort } from "./studyflow.ts";
import { conceptNodes } from "../core/practice-concepts.ts";
import { importDroppedDocs, leftOutNote } from "./chat-uploads.ts";
import { isLessonSession } from "../core/lesson-logistics.ts";
import { pythonLibs } from "../agent/tools/labs.ts";
import type { Usage } from "@earendil-works/pi-ai";
import {
	createCompanionAgent,
	createPracticeAgent,
	createProberAgent,
	createTeacherAgent,
	type AgentBuildOptions,
	type TeachingAgent,
} from "../agent/teacher-agent.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed, connectionScopeCurrent, isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { nativeSubscriptionError } from "../agent/subscription-stream.ts";
import { chatGPTStreamError } from "../agent/chatgpt-stream.ts";
import { SubscriptionRequestCycle, type SubscriptionDispatchLifecycle } from "../agent/subscription-request-cycle.ts";
import { reconstructRequestCause } from "../core/native-messages.ts";
import { createJobRunner } from "../agent/subagents/runner.ts";
import { createExtractionPipeline } from "../agent/subagents/extraction.ts";
import type { ModelRole } from "../../config.ts";
import {
	deliverJobResult,
	noteSteersDurable,
	reconcileUserSteers,
	registerLiveAgent,
	restoreUncommittedAutomatic,
	setJobRespawn,
	setTurnRunner,
	settleSteers,
	steerLiveChat,
	unregisterLiveAgent,
} from "./jobs.ts";
import { runPiTurn } from "./pi/ui-stream.ts";
import { claimsCheckEnabled, createClaimsGate } from "./claims-check.ts";
import { advanceSteps, liveAdvanceJudge } from "./step-advance.ts";
import { leavesLearnerNothing, NO_REPLY_MESSAGE } from "../core/visible-reply.ts";
import { setFileAccessPolicy } from "../agent/tools/file-access.ts";
import { fileAccessPolicy } from "./file-access.ts";
import { collectToolCallIds } from "./pi/call-ids.ts";
import { providerEventNote } from "../agent/provider-events.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { searchAvailable, searchProvider } from "./search.ts";
import { providerKeyPresent } from "./keys.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import {
	extractionEnabled,
	graphToolsOpen,
	resolveConversationSpec,
	resolveRoleSpec,
	resolveSessionRole,
} from "../core/settings-resolution.ts";
import { ensureDefaultModels } from "./default-models.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope, ROLE_SLOT, type ModelSlotName, type SessionRole, type ProviderKeyMissing } from "../core/settings.ts";
import { beginTurn, endTurn } from "./turn-liveness.ts";
import { applyParkedDismissal } from "./dismissal-park.ts";
import { registerTurn, rememberTurnFailure, unregisterTurn } from "./turn-runs.ts";
import { startLessonMap, startLessonMapFromRunbook, syncLessonEvidence } from "./lesson-map.ts";
import { persistTurn, recordsLearning, SETTLED_CHUNK_TOKENS, triggerExtraction, TurnPersistenceError } from "./turn-service.ts";
import { hasUnresolvedQuestion } from "../core/native-messages.ts";
import { chatAgent } from "../core/chat-role.ts";
import { courseMapWiring, moveWiring } from "./move-wiring.ts";
import { composeInstructions } from "../agent/teacher-agent.ts";
import { ensureCompacted, kickCompaction, effectiveThresholdTokens } from "./compaction.ts";
import { catalogContextLimits, refreshConnectionCatalog } from "./model-catalog.ts";
import { emit } from "../core/events.ts";
import { settledTurnResponse } from "./turn-runs.ts";
import { sessionGraded } from "./agenda.ts";
import { stateInputsFor } from "./state-inputs.ts";
import { appendStateLog } from "../store/step-records.ts";
import { asAgentMessages } from "../core/native-messages.ts";
import {
	ChatInputError,
	inputAppends,
	parseChatInput,
	questionRecoveryAppends,
	retryDrops,
	type TurnInput,
} from "../core/input-events.ts";
import { steerDelivered } from "../core/contracts.ts";
import type {CallUsage} from "../core/contracts.ts";

/**
 * One chat turn over the server-owned native record. Framework-free (plain
 * Request/Response) so tests can drive it directly with a scripted faux
 * engine — the Next route handler in app/api/chat is a one-line wrapper.
 *
 * THE INPUT-EVENTS CONTRACT (Wave B, owner ruling 2026-09-26): POST /api/chat
 * carries {chatId, input} — one explicit event (text / answer / verdict /
 * continue), never a client transcript. The server owns the record; this
 * module is the TURN COMPOSITION ROOT: it turns the event into native
 * record appends (core/input-events.ts), builds the agent from the record
 * (the record IS the agent state — state.messages = record.messages,
 * continue()), and runs the turn as a background object (pi/ui-stream.ts).
 * Wake-pipeline steers ride the same composition (TurnInput's steer kind).
 *
 * THE SAME COMPOSITION serves both entry points: client requests and the
 * wake pipeline's server-side steers (src/server/jobs.ts) — one code path
 * for write-ahead persistence, turn liveness, and the turn services.
 */

/** Fresh check only at new background-run admission; never cancel a run
 * already in progress when the opt-in is switched off. */
function connectionBackgroundAllowed(provider: string): boolean {
	return subscriptionBackgroundAllowed(provider) && (provider !== CLAUDE_CODE_PROVIDER || providerKeyPresent(provider));
}

function settlementErrorText(error: unknown): string {
	return error instanceof TurnPersistenceError ? error.message : "An error occurred.";
}

const jobRunner = createJobRunner({
	chatStore: stores.chatStore,
	jobStore: stores.jobStore,
	deliver: deliverJobResult,
	// BYOK (owner, 2026-09-22): job engines resolve the chain — role
	// override → slot → NOTHING — read FRESH per job (a settings PUT
	// between dispatch and spawn lands); an empty chain flows through as
	// undefined and the runner refuses the spawn honestly.
	engineFor: (role) =>
		resolveEngine(role),
	// Key-presence gate (provider-key interlude, 2026-09-25): the runner
	// reads the resolved engine's provider and asks THIS check (the agent
	// layer may not read the key store); a missing key refuses the spawn
	// with the 503-envelope family instead of dying mid-run.
	providerKeyMissing: (provider, tier) =>
		providerKeyPresent(provider) ? null : providerKeyMissingEnvelope(provider, [tier]),
	// Search port wave (2026-09-20): the researcher's web_search runs on the
	// injected port — resolved FRESH per job (key rotations land immediately).
	// null = honestly unavailable; the dispatch-level drop (below) uses the
	// same signal so keyless servers never see the research tool at all.
	searchProvider,
});
/** The app's ONE extraction pipeline instance — both front doors share it:
 *  quiz-triggered session runs (turn-service) and notes imports
 *  (/api/graph/import) hit the same single-flight registry. */
export const extraction = createExtractionPipeline({
	...stores,
	// BYOK (owner, 2026-09-22): the extraction stages resolve the chain —
	// role override → slot → NOTHING — read FRESH per stage call; an empty
	// chain flows through as undefined and the pipeline refuses the run
	// with the typed ModelsNotConfiguredError. Direct test values still win.
	engineFor: (role) =>
		resolveEngine(role),
	// Key-presence gate (provider-key interlude, 2026-09-25): same check
	// the job runner gets — a stage engine whose provider key is gone
	// refuses BEFORE any batch runs (the typed throw), never mid-run.
	providerKeyMissing: (provider, tier) =>
		providerKeyPresent(provider) ? null : providerKeyMissingEnvelope(provider, [tier]),
});


// Wake-pipeline wiring (contracts.ts "THE ASYNC PROTOCOL" §4): the pipeline
// delivers its steers through THIS composition root (one event: the steer
// marker, appended natively under the turn claim), and crash recovery
// re-spawns orphaned sub-agent loops through THIS runner.
setTurnRunner(async (chatId, input) => {
	const res = await handleChatInput(chatId, input);
	// Drive the stream to completion server-side — nobody else will read it,
	// and onFinish (persist, extraction, endTurn) only runs when it drains.
	await res.arrayBuffer().catch(() => undefined);
	return res.status;
});
/** The settings-resolved engine for one role — BYOK (owner, 2026-09-22):
 *  the chain (role override → slot → NOTHING) may end empty, and undefined
 *  flows through to the per-need refusal gates (runner/extraction), read
 *  FRESH so a settings PUT between dispatch and spawn lands. */
export function resolveEngine(role: ModelRole): PiEngine | undefined {
	const spec = resolveRoleSpec(role, stores.settingsStore.readSettings());
	return spec ? piEngineForSpec(spec, true, undefined, retentionForSlot(ROLE_SLOT[role])) : undefined;
}

/** The engine a SESSION role runs on (M07: "planner" = Opus on the Claude CLI), for background work that stands in for
 *  that session, e.g. the course plan. Read fresh from settings; undefined when no model is set up. */
export function engineForSession(role: SessionRole, maxLevel?: "low" | "medium" | "high" | "xhigh"): PiEngine | undefined {
	const spec = resolveSessionRole(role, stores.settingsStore.readSettings());
	// `maxLevel` caps the thinking level for background work that must finish in bounded time (the course plan).
	const order = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
	const level = spec?.thinkingLevel && maxLevel && order.indexOf(spec.thinkingLevel) > order.indexOf(maxLevel) ? maxLevel : spec?.thinkingLevel;
	return spec ? piEngineForSpec({ provider: spec.model!.provider, id: spec.model!.id, ...(level ? { thinkingLevel: level } : {}) }, true, undefined, retentionForSlot("strong")) : undefined;
}

/** Slot policy is independent of model overrides. Read fresh per operation,
 * including parked conversations, background loops and compaction. */
function retentionForSlot(slot: ModelSlotName) {
	return () => stores.settingsStore.readSettings()?.models?.[slot]?.cacheRetention;
}

setJobRespawn((jobId) => void jobRunner.runJob(jobId));
// The learner-filesystem policy (file-access wave): every tool registry is
// built in this composition root, so the seam is installed here — the
// tools read it fresh per call (allowed folders + the app's private paths).
setFileAccessPolicy(fileAccessPolicy);

/** A course's plan text (companion.ts) followed by the course as its page shows it: course_info and the page agree (F-C-03). */
async function withCourseFacts(plan: string): Promise<string> {
	const slug = /\[course ([^\]]+)\]\s*$/.exec(plan)?.[1];
	const facts = slug ? await import("./course-facts.ts").then((m) => m.courseFactsBlock(slug)).catch(() => "") : "";
	return facts ? `${plan}\n${facts}` : plan;
}

/** The route-facing entry: parse {chatId, input} and run one turn. */
export async function handleChatRequest(
	req: Request,
	buildAgent?: (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent,
): Promise<Response> {
	let body: { chatId?: unknown; input?: unknown; listening?: unknown };
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const chatId = typeof body.chatId === "string" ? body.chatId : "";
	if (!chatId) return Response.json({ error: "Unknown chat" }, { status: 404 });
	let input: TurnInput;
	try {
		input = parseChatInput(body.input);
	} catch (err) {
		if (err instanceof ChatInputError) {
			return Response.json({ error: err.message }, { status: 400 });
		}
		throw err;
	}
	return handleChatInput(chatId, input, buildAgent, { listening: body.listening === true });
}

/**
 * The turn composition: one input event → native record appends → one
 * agent turn as a background object. Also the wake pipeline's entry
 * (TurnInput's steer kind appends the marker under the same claim).
 */
export async function handleChatInput(
	chatId: string,
	input: TurnInput,
	buildAgent?: (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent,
	/** The client's read-aloud flag for this turn (the State block's Ear line). */
	turnFlags: { listening?: boolean } = {},
): Promise<Response> {
	let record = stores.chatStore.getChat(chatId);
	if (!record) {
		return Response.json({ error: "Unknown chat" }, { status: 404 });
	}

	// Refuse an ineligible Retry before catalog refresh, compaction, or any
	// turn/write effects. Revalidate after the awaited gates below too.
	// What this Retry was for: a failed response (drops) or an unanswered message (none). The reread below must agree.
	let retryKind: "failed" | "unanswered" | undefined;
	if (input.type === "retry") {
		try {
			retryKind = retryDrops(record.messages).size > 0 ? "failed" : "unanswered";
		} catch (err) {
			if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
			throw err;
		}
	}

	if (input.type === "retry-question") {
		try { questionRecoveryAppends(record.messages, input); }
		catch (err) {
			if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
			throw err;
		}
	}

	// THE UNIVERSAL TURN GATE (BYOK, owner, 2026-09-22): a turn needs the
	// CONVERSATION chain — the chat's own model override over the strong
	// slot — and there is no factory floor; when both are empty the turn
	// refuses honestly with the machine-readable 503 envelope (new sessions
	// and continuing ones alike — wake-pipeline turns ride this same path).
	// Placement is deliberate: BEFORE beginTurn (no liveness effects), the
	// write-ahead persist (nothing durable changes), and every downstream
	// resolution (jobs/extraction gate per-need on their own tiers).
	ensureDefaultModels();
	const effective = effectiveSettings();
	const conversation = resolveConversationSpec(record.settings, effective.models.strong);
	if (!conversation) {
		const envelope = modelsNotConfigured(["strong"]);
		console.info(`[chat ${chatId}] turn refused — ${JSON.stringify(envelope)}`);
		return Response.json(envelope, { status: 503 });
	}

	// THE KEY-PRESENCE GATE (provider-key interlude, owner, 2026-09-25): a
	// pinned model is not enough — its PROVIDER's key must be present, or
	// the turn dies mid-stream masked to a generic error. Truth is env-first
	// (providerKeyPresent reads what pi-ai would read at request time), so
	// an env-shadowed key passes. Same placement discipline as the models
	// gate: BEFORE beginTurn (no liveness effects) and the write-ahead
	// persist (nothing durable changes); wake-pipeline turns ride the same
	// path. The affected tier is strong — the conversation chain's own tier
	// (a chat.model override still resolves through it).
	if (isSubscriptionProvider(conversation.provider)) {
		await refreshConnectionCatalog(conversation.provider);
		if (input.type === "steers" && !connectionBackgroundAllowed(conversation.provider)) {
			return Response.json({ error: "Background use is off for this connection. Automatic follow-up remains deferred in its queue." }, { status: 403 });
		}
	}
	if (!providerKeyPresent(conversation.provider)) {
		const envelope = providerKeyMissingEnvelope(conversation.provider, ["strong"]);
		console.info(`[chat ${chatId}] turn refused — ${JSON.stringify(envelope)}`);
		return Response.json(envelope, { status: 503 });
	}

	// THE COMPACTION GATE (owner round 14, 2026-10-05 — the structural
	// ruling: NOTHING model-facing for this chat interleaves with a
	// running compaction): await any in-flight compaction (the settle
	// kick usually finished inside the learner's answer pause), and if
	// the record is STILL over threshold, compact synchronously — this
	// request waits. Skipped under tests (the extraction precedent);
	// placement mirrors the BYOK/key gates — BEFORE appends and
	// beginTurn, no liveness effects — and the record re-reads after
	// because compaction appends the marker.
	const callPurpose = { background: input.type === "steers" || (input.type === "continue" && reconstructRequestCause(record.messages) !== "foreground") };
	let requestCycle: SubscriptionRequestCycle | undefined;
	const lifecycle: SubscriptionDispatchLifecycle = {
		captured: (scope) => requestCycle?.captured(scope),
		beforeDispatch: (scope) => requestCycle?.beforeDispatch(scope),
		noDispatch: (kind) => requestCycle?.noDispatch(kind),
	};
	let conversationEngine: PiEngine;
	try { conversationEngine = piEngineForSpec(conversation, () => callPurpose.background, lifecycle, retentionForSlot("strong")); }
	catch { return Response.json({ error: conversation.provider === "chatgpt" ? chatGPTStreamError("model catalog") : isSubscriptionProvider(conversation.provider) ? nativeSubscriptionError(conversation.provider, "model catalog") : "The selected model is unavailable." }, { status: 503 }); }
	const modelIdForCompaction = `${conversationEngine.model.provider}:${conversationEngine.model.id}`;
	await ensureCompacted(
		{
			chatStore: stores.chatStore,
			engine: piEngineForSpec(conversation, true, undefined, retentionForSlot("strong")),
			canStart: () => connectionBackgroundAllowed(conversation.provider),
			modelId: modelIdForCompaction,
			kind: record.kind === "practice" ? "practice" : chatAgent(record) === "prober" ? "probe" : "teach",
			thresholdTokens: effectiveThresholdTokens(
				effective.compaction?.thresholdTokens,
				catalogContextLimits().get(modelIdForCompaction),
			),
			systemPromptTokens: Math.ceil(composeInstructions(record.kind === "practice" ? "practice" : "teacher").length / 4),
		},
		chatId,
	);
	const compactedRecord = stores.chatStore.getChat(chatId);
	if (!compactedRecord) return Response.json({ error: "Unknown chat" }, { status: 404 });
	record = compactedRecord;
	// Recompute Retry eligibility on current truth, still before beginTurn.
	// A compaction marker or another writer may have landed during awaits.
	// These omissions affect ONLY the agent context, never the saved record.
	let retryOmissions = new Set<string>();
	if (input.type === "retry") {
		try {
			retryOmissions = retryDrops(record.messages);
			// Another writer landed during the gates (a newer input after the failure): never retry changed state.
			if ((retryOmissions.size > 0 ? "failed" : "unanswered") !== retryKind) throw new ChatInputError("The session changed while retrying. Send your message again.");
		} catch (err) {
			if (err instanceof ChatInputError) return Response.json({ error: err.message }, { status: 400 });
			throw err;
		}
	}

	// The input's native appends (pure; the honest 400 for an answer with no
	// pending question call). Computed BEFORE beginTurn so a refused input
	// leaves no liveness effects; read against the CURRENT record. Wave C:
	// the idle wake carries EVERY queued marker (steerDelivered filters a
	// re-fire of an already-landed one) - with claimSteers gone, this wake
	// input is the only steer appender; in-run delivery rides pi's own
	// follow-up queue and never builds an input event at all.
	let appends;
	try {
		appends =
			input.type === "steers"
				? input.steers.filter((s) => !steerDelivered(record.messages, s.id))
				: inputAppends(record, input);
	} catch (err) {
		if (err instanceof ChatInputError) {
			return Response.json({ error: err.message }, { status: 400 });
		}
		throw err;
	}

	// THE PARALLEL-QUESTION GATE (owner, 2026-10-03 — the deepseek parallel
	// batch incident): an answer that leaves a SIBLING question dangling
	// defers its wake. The dock advances to the next question (the client's
	// optimistic result + record-changed carry the view); the LAST answer
	// fires the one reaction turn with every result ADJACENT to its calling
	// assistant message — the provider shape law (a tool result appended
	// after an intervening assistant message is rejected, which stranded
	// the sibling question permanently pre-fix). Nothing else can generate
	// while a question dangles (job wakes wait, continuation folds refuse,
	// the composer gates), so adjacency holds by construction.
	if (input.type === "answer" && hasUnresolvedQuestion([...record.messages, ...appends])) {
		const merged = [...record.messages, ...appends];
		try { stores.chatStore.saveMessages(chatId, merged); }
		catch (err) {
			console.error(`[chat ${chatId}] write-ahead persist failed:`, err);
			return new Response("Your input could not be saved. Please try again.", { status: 500 });
		}
		emit("record-changed", { chatId });
		return settledTurnResponse(); // the cheap terminal — no beginTurn, no turn
	}

	// One turn per chat, ever. A second request while a turn runs means a
	// stale/remounted client raced a live one — letting it through would
	// double-run the teacher and clobber the first turn's persist.
	if (!beginTurn(chatId)) {
		console.info(`[chat ${chatId}] turn already in flight — request rejected`);
		return Response.json({ error: "A turn is already running for this session" }, { status: 409 });
	}

	// Write-ahead persistence: the input's native appends go on disk BEFORE
	// the turn starts - the learner's answer is durable the instant the
	// request arrives, and any remount, second tab, or server crash reads
	// truth instead of the pre-answer record. (Wave C: the wake's markers
	// ride this same write-ahead - the pump de-queued them at fire, so this
	// is the ONLY copy ever appended.)
	const merged = [...record.messages, ...appends];
	// Retry preserves every persisted attempt. Pi needs a non-assistant
	// tail to start continue(), so its temporary history omits the trailing
	// failures only. Count that SAME temporary prefix at settlement, or the
	// retained failures would make persistTurn skip genuinely new output.
	const agentMessages = input.type === "retry" ? merged.filter((m) => !retryOmissions.has(m.id)) : merged;
	const stagedAutomatic = isSubscriptionProvider(conversation.provider) && input.type === "steers";
	let persistBaseCount = stagedAutomatic ? record.messages.length : agentMessages.length;
	try {
		if (!stagedAutomatic) stores.chatStore.saveMessages(chatId, merged);
	} catch (err) {
		console.error(`[chat ${chatId}] write-ahead persist failed:`, err);
		endTurn(chatId);
		return new Response("Your input could not be saved. Please try again.", { status: 500 });
	}
	// 8 Nov (audit): everything after beginTurn sits in ONE try. A throw while building the context or the agent used to
	// escape it: a bare 500, the chat locked as "turn running" for the 30-minute TTL, and the learner's message unanswered.
	let startedTurn: { abort(): void } | undefined;
	try {
	// B04: a lesson opens with the map of its module's skills; the answers so far feed those skills.
	try { if (!startLessonMapFromRunbook(stores.chatStore, chatId)) startLessonMap(stores.chatStore, chatId); syncLessonEvidence(stores.chatStore, chatId); }
	catch (err) { console.error(`[chat ${chatId}] lesson map failed:`, err); }
	// T5/T6 (docs 10.4): a lesson with no plan asks for one now (a topic born in a conversation, once it has taken hold); the teacher goes on teaching.
	try { const live = stores.chatStore.getChat(chatId); if (live) void import("./lesson-plan/triggers.ts").then((m) => { m.urgentPlanFor(chatId, live); void m.reachStep(live); }).catch(() => undefined); }
	catch { /* a lesson goes on without a plan */ }
	// Visibility bookkeeping is not the canonical save. Its failure must
	// neither misreport a saved input as lost nor prevent the turn running.
	try {
		if (!stagedAutomatic) noteSteersDurable(chatId, merged);
	} catch (err) {
		console.error(`[chat ${chatId}] input visibility bookkeeping failed:`, err);
	}

	// MONEY CHANNEL (wave 4): one collector per request, fed by the agent's
	// message_end events. Every model call's usage lands in the chat record's
	// append-only turns log at onFinish — idempotent per turn id.
	const turnUsageId = crypto.randomUUID();
	const steps: CallUsage[] = [];
	/** Set when a lesson report closes the lesson in this turn: its extraction ignores the chunk budget. */
	let lessonClosedThisTurn = false;
	const collectUsage = (usage: Usage) => {
		steps.push({
			inputTokens: usage.input,
			outputTokens: usage.output,
			cacheReadTokens: usage.cacheRead,
			cacheWriteTokens: usage.cacheWrite,
			cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
			// Optional in pi's Usage — persisted as 0, never dropped.
			reasoningTokens: usage.reasoning ?? 0,
		});
	};

	// AGENT CONSTRUCTION BRANCH (docs/archive/probe-teach-split.md §2): the transcript
	// is the seam — a probe_done call in the record means the probe is
	// concluded: build the TEACHER (planning + the full toolset). Otherwise
	// the session is still probing: build the PROBER (quiz/ask + probe_done).
	// Both share this whole composition (write-ahead persist, liveness,
	// steers, usage, extraction) — only the agent differs.
	// 12 Nov (opening policy, item 3): the record decides, not a synthetic probe_done: a chat in a course, on a purpose or a topic
	// is the teacher from its first turn; only the course check (and a chat with no target) is the prober (core/chat-role.ts).
	const teaching = chatAgent({ ...record, messages: agentMessages }) === "teacher";
	// BYOK (owner, 2026-09-22): the conversation chain was resolved by the
	// turn gate above (chat.model override → strong slot → refused) — the
	// engine build is pure from here; thinking levels clamp natively.
	// (Built once above the compaction gate; reused verbatim.)
	const engine = conversationEngine;
	// Provider-qualified stamp (model slots wave): matches the price table's
	// provider:id keys.
	const modelId = `${engine.model.provider}:${engine.model.id}`;
	// Tests inject a factory: the agent is stateless per turn, so each
	// request builds a fresh one off the record — the factory mirrors that
	// seam exactly. Wave B: the record IS the agent state (native messages;
	// the record's id field strips at the wire in toLlmMessages).
	// CROSS-STREAM SEAM (P2 reconciliation, 2026-09-19): `toolToggles`
	// rides the build opts as the user-level DELTA map (absent key =
	// enabled). The definitive toggleable set is TOGGLEABLE_TOOLS — the
	// sub-agent JOB tools (research/demo/visual/pdf; adjudicated with the
	// user: quiz/ask/fs/plan/probe_done are always-on).
	if (isSubscriptionProvider(conversation.provider)) requestCycle = new SubscriptionRequestCycle({
		initialMessages: asAgentMessages(agentMessages),
		staged: stagedAutomatic ? asAgentMessages(appends) : undefined,
		foregroundOwed: !callPurpose.background,
		purpose: callPurpose,
		scopeCurrent: (scope) => connectionScopeCurrent(conversation.provider, scope),
		commitStaged: () => {
			stores.chatStore.saveMessages(chatId, merged);
			persistBaseCount = merged.length;
			noteSteersDurable(chatId, merged);
		},
		restoreAutomatic: (automaticIds, retainedIds) => restoreUncommittedAutomatic(chatId, constructed, automaticIds, retainedIds),
	});
	// A file dropped in a folder session becomes a folder document before the context is built (same turn).
	let droppedNote = "";
	if (record.folder && input.type === "text") droppedNote = leftOutNote((await importDroppedDocs(record.folder, appends)).leftOut);
	const agentOpts: AgentBuildOptions = {
		engine,
		callPurpose,
		requestCycle,
		messages: asAgentMessages(agentMessages),
		onUsage: collectUsage,
		toolToggles: effective.agent.tools,
		// Debug (owner, 2026-10-04): teacher/prober raw provider events under
		// LH_PROVIDER_EVENTS=1 (provider-events.ts); no-op otherwise.
		chatId,
		// The prompt-override switches (P2, 2026-09-19): same resolution
		// point as the tool delta — the agent layer composes the system
		// prompt fresh per turn, swapping in any enabled override segments.
		promptSwitches: effective.agent.prompts,
		// The learner waits on their own input; a background delivery (steers) may end quietly, as the turn's end check says.
		replyOwed: input.type !== "steers",
		// A lesson is a real length wherever it is taught. Not a course design, a drill, a mixed review or a side question.
		lessonSession: isLessonSession(record),
		...(record.purpose ? { purpose: record.purpose } : {}),
		sessionContext: record.kind === "companion" ? [await companionContextFor(new Date(), undefined, chatId, agentMessages), workspaceContextFor(chatId)].filter(Boolean).join("\n\n---\n\n") : [
			record.planner ? plannerContext(conceptIndex(stores.chatStore.listChats()), pythonLibs()) : undefined,
			// The merged messages: the list the agent gets, this turn's input (a lesson's start marker) included. The record alone
			// lacks it, so a lesson born inside a conversation looked already opened (10 Nov review B1).
			await sessionContextFor({ ...record, messages: agentMessages }, chatId, stores.chatStore.listChats(), new Date(), effective.agent.prompts ?? {}),
			await weekContextFor(new Date(), undefined, record.folder || undefined) || undefined,
			workspaceContextFor(chatId) || undefined,
			record.purpose ? purposeDoctrine(record.purpose, effective.agent.prompts ?? {}) : undefined,
			droppedNote || undefined,
			record.purpose === "course-probe" ? courseProbeDoctrine(effective.agent.prompts ?? {}) : undefined,
			record.purpose === "course-probe" && record.folder ? (await import("./course-facts.ts").then((m) => m.knownFromStudyflow(record.folder!)).catch(() => "")) || undefined : undefined,
			// The course as its page shows it (same courseState), so the chat never contradicts the page (F-C-03).
			record.folder && record.folder !== "mixed-review" && record.purpose !== "course-probe" ? (await import("./course-facts.ts").then((m) => m.courseFactsBlock(record.folder!)).catch(() => "")) || undefined : undefined,
			// Old exams as state: the companion's material gap, shown to the teacher once (marked when the teacher's words mention old exams).
			record.folder && record.folder !== "mixed-review" && record.purpose !== "course-probe" && record.purpose !== "mock-exam" ? (await import("./companion.ts").then((m) => m.oldExamsLineFor(record.folder, agentMessages)).catch(() => "")) || undefined : undefined,
		].filter(Boolean).join("\n\n---\n\n") || undefined,
	};
	// The State block's learner lines (10 Nov review 2, Appendix A) and the log that lets a closed step's help come from the block.
	agentOpts.stateInputs = stateInputsFor({ ...record, messages: agentMessages }, chatId, stores.chatStore.listChats(), { ...(agentOpts.sessionContext ? { sessionContext: agentOpts.sessionContext } : {}), listening: turnFlags.listening === true, getChat: stores.chatStore.getChat });
	if (record.runbook) agentOpts.onState = (e) => appendStateLog({ at: new Date().toISOString(), chat: chatId, ...e });
	// PRACTICE BRANCH (owner design, 2026-10-04): a kind:"practice"
	// session builds the practitioner from turn 1 — no prober→teacher
	// split, no plan/question/job tools; the whole registry is
	// problem + conclude. buildAgent stays honored (the test seam is
	// uniform across kinds).
	const constructed: TeachingAgent = buildAgent
		? buildAgent({ ...agentOpts, teaching })
		: record.kind === "companion"
			? createCompanionAgent({
				// Read-only: StudyFlow is read through its cached reads, never written.
				calendar: (from, to) => calendarText(from, to),
				course: async (name) => withCourseFacts(coursePlanText(name, await companionInput())),
				concept: (name) => conceptStateText(name),
				lookup: (ask) => lookUpFor(ask, chatId),
				link: async (spec) => resolveLink(spec, await companionInput()),
				today: companionTodayContext(),
				start: async (spec) => startStudying(chatId, spec, await companionInput()),
				createCourse: async (spec) => createCourseFromChat(chatId, spec, { studyflow: studyflowPort() }),
				renameSession: (title) => { stores.chatStore.renameChat(chatId, title); stores.chatStore.patchChat(chatId, { titleByUser: true }); },
				// The moves' tools (12 Nov opening policy, item 9): the course map and the scoped probe, for a course they name.
				moves: moveWiring(chatId),
				...studyflowWiring(chatId),
			}, agentOpts)
		: record.kind === "practice"
			? createPracticeAgent(
					{
						chatId,
						chatStore: stores.chatStore,
						// TARGET VALIDATION (owner round 9): the practice tools read the
						// WHOLE graph fresh per pose — targets validate against every
						// proposition, not just the session's picks (pickless sessions
						// and future graph-tools poses stay valid).
						// A course's practice also targets the course's concepts (the
						// concept index; the graph is empty until a teaching session fills it).
						graphNodes: () => [...graphNodes(), ...conceptNodes(practiceConceptsFor(record, stores.chatStore.listChats()))],
						// THE RARELY-NEEDED SET (owner round 10): research + pdf jobs
						// (same runner/gating as the teacher's — research honestly
						// absent when no engine is live) and the map readers behind
						// the SAME settings gate as the prober's.
						jobs: {
							chatId,
							jobStore: stores.jobStore,
							spawn: (job, input) => void jobRunner.runJob(job.id, input),
							searchAvailable,
						},
						// The map readers only when the graph holds something: on an empty graph a
						// first call to them costs a whole model turn (measured 6.7 s) to learn that.
						...(graphToolsOpen(effective, graphSize()) ? { graph: { chatStore: stores.chatStore, graphStore: stores.graphStore } } : {}),
						...studyflowWiring(chatId),
					},
					agentOpts,
				)
			: teaching
			? createTeacherAgent(
					{
						chatId,
						chatStore: stores.chatStore,
						jobStore: stores.jobStore,
						spawn: (job, input) => void jobRunner.runJob(job.id, input),
						// A lesson report prepares the NEXT lesson's plan (dynamic import: lesson-plan imports this module).
						lessonEnded: (folder, lesson) => { lessonClosedThisTurn = true; void import("./lesson-plan/triggers.ts").then((m) => m.prepareNextLesson(folder, lesson)).catch(() => undefined); },
						// The registry drop's signal (2026-09-20): no live engine
						// = no research tool in the teacher's registry.
						searchAvailable,
						// D04: a session about graded work gets no lab_write (the tutor never writes what is handed in).
						...(sessionGraded(record) ? { graded: true } : {}),
						// The one chat: a lesson still answers plan, review and reading questions.
						reads: {
							calendar: (from, to) => calendarText(from, to),
							course: async (name) => withCourseFacts(coursePlanText(name, await companionInput())),
							today: companionTodayContext(),
							// A lesson looks in its own course unless the call names another.
							lookup: (ask) => lookUpFor(!ask.course && record.folder && record.folder !== "mixed-review" ? { ...ask, course: record.folder } : ask, chatId),
						},
						// Moving on to different work, from inside a lesson: same binding as the companion's.
						start: async (spec) => startStudying(chatId, spec, await companionInput()),
						// What earlier sessions established, read-only; only when the graph gate is open and the graph holds something.
						...(graphToolsOpen(effective, graphSize()) ? { graphStore: stores.graphStore } : {}),
				createCourse: async (spec) => createCourseFromChat(chatId, spec, { studyflow: studyflowPort() }),
						// The moves' tools in every lesson (12 Nov opening policy, items 5 and 9): course_map and the scoped probe_next.
						moves: moveWiring(chatId, studyflowWiring(chatId).examDate ? { examDate: studyflowWiring(chatId).examDate! } : {}),
						...studyflowWiring(chatId),
					},
					agentOpts,
				)
			: createProberAgent(
					{
						chatId,
						chatStore: stores.chatStore,
						deliver: (steer) => void deliverJobResult(steer),
						plannerSettings: () => resolveSessionRole("planner", stores.settingsStore.readSettings()),
						// The course entry probe (C08): probe_next works on this session's folder.
						...(record.purpose === "course-probe" && record.folder ? { probeFolder: record.folder, ...(studyflowWiring(chatId).examDate ? { examDate: studyflowWiring(chatId).examDate! } : {}) } : {}),
						// Fix wave (2026-09-20): the prober carries research + pdf
						// dispatch (owner ruling — phase-omnipresent), so its ctx
						// needs the same job wiring as the teacher's.
						jobStore: stores.jobStore,
						spawn: (job, input) => void jobRunner.runJob(job.id, input),
						searchAvailable,
						// The map reader (wave 7): the prober reads the learner's
						// knowledge graph through tools when the gate opens —
						// graph master switch AND the agent.graphTools toggle.
						// Only when the graph holds something (an empty one costs a dead model turn to learn that).
						...(graphToolsOpen(effective, graphSize()) ? { graphStore: stores.graphStore } : {}),
						// The moves' tools the prober lacked (12 Nov opening policy, item 9): the course map and create_course.
						courseMap: courseMapWiring(chatId),
						createCourse: async (spec) => createCourseFromChat(chatId, spec, { studyflow: studyflowPort() }),
					},
					agentOpts,
				);

	// A test-injected agent gets no usage collector (tests assert the
	// transcript, not the money channel); when it's ours, usage flows through
	// the factory's subscription (wired above via onUsage).
	{
		// THE TURN AS A BACKGROUND OBJECT (owner ruling, 2026-09-25):
		// runPiTurn executes decoupled from this response — the POST stream
		// is just the FIRST subscriber (a view). A client disconnect can no
		// longer abort the turn; the remote kill is the abort channel, and
		// late views reattach via GET /api/chats/[id]/stream.
		// Wave C (owner correction, 2026-09-26 — steering): register the live
		// agent BEFORE runPiTurn — the loop's start steering-poll drains the
		// queue SYNCHRONOUSLY inside that call, so a later registration would
		// miss it. Registration also steers any pending registry markers into
		// this run: a marker parked behind a just-answered quiz rides THIS
		// run's first LLM call (the native replacement for continuation
		// coalescing). Settlement still cannot beat the flow below: it needs
		// a streamed response, which never happens inside the constructor.
		registerLiveAgent(chatId, constructed, input.type !== "steers" && input.type !== "continue",
			input.type === "steers" ? new Set(appends.map((message) => message.id)) : undefined);
		// Debug recorder run marker (owner, 2026-10-04): correlates the
		// JSONL event stream with the record's turns; no-op unless
		// LH_PROVIDER_EVENTS=1.
		providerEventNote(chatId, "turn", `run start (base: ${agentMessages.length} messages)`);
		const handle = runPiTurn({
			agent: constructed,
			requestCycle,
			// The coalescing window seam (COMPACTION LAW, 2026-10-09): tests
			// tighten it via LH_UPDATE_FLUSH_MS; production rides the 100ms
			// default in ui-stream.
			...(process.env.LH_UPDATE_FLUSH_MS ? { updateFlushMs: Number(process.env.LH_UPDATE_FLUSH_MS) } : {}),
			// THE LACAN FIX (2026-10-04): seed the uniquifier with every
			// tool-call id the record already holds — a provider that resets
			// ids per response (DeepSeek) then gets fresh unique ids for this
			// turn's calls at the wire boundary, on the wire, in the record,
			// and in the next turn's context alike.
			usedToolCallIds: new Set(collectToolCallIds(merged)),
			// THE VISIBLE-REPLY INVARIANT (8 Nov 2026): a turn the learner is waiting on never ends in silence; an empty one is
			// recorded as a failure with the banner's retry. Background job deliveries (steers) may end quietly.
			...(input.type !== "steers" ? { leavesNothingVisible: (messages) => leavesLearnerNothing(messages as Parameters<typeof leavesLearnerNothing>[0]), noReplyText: NO_REPLY_MESSAGE } : {}),
			// THE CLAIMS CHECK (11 Nov 2026, server/claims-check.ts): every learner-visible message of the companion, prober and
			// teacher is checked against the sources before it is shown or read aloud. Not for a test-built agent or practice.
			...(!buildAgent && record.kind !== "practice" && claimsCheckEnabled() ? (() => {
				const gate = createClaimsGate({ chatId, engine: claimsEngine(), systemPrompt: () => (constructed.state as { systemPrompt?: string }).systemPrompt });
				return gate ? { claimsGate: gate } : {};
			})() : {}),
			// Stream-level failures are provider/transport internals — masked,
			// like the SDK defaults. Tool-input validation messages never
			// route through here: they ride the error-result path and reach the
			// transcript directly (the retry context the model saw).
			onError: (error) => {
				if (conversation.provider === "chatgpt") return chatGPTStreamError(String(error));
				if (isSubscriptionProvider(conversation.provider)) return nativeSubscriptionError(conversation.provider, String(error));
				console.error(`[chat ${chatId}] turn error:`, error);
				return "An error occurred.";
			},
			onSettleError: settlementErrorText,
			onSettleFailure: (error, reportedErrorText) => {
				// POST only acknowledges acceptance; the submitter may attach
				// after this turn has already failed and left the registry.
				rememberTurnFailure(chatId, reportedErrorText ?? settlementErrorText(error));
				endTurn(chatId);
				unregisterTurn(chatId);
				unregisterLiveAgent(chatId);
				// The canonical save may have succeeded before later bookkeeping
				// threw. Reconcile against actual durability, never replay input
				// merely because usage/extraction/other settlement work failed.
				const persisted = stores.chatStore.getChat(chatId)?.messages ?? [];
				reconcileUserSteers(chatId, persisted);
				settleSteers(chatId, persisted, true, constructed);
			},
			onFinish: (turnMessages, isAborted) => {
				// Wave B: append only messages past the temporary agent prefix.
				// Retry's saved record still includes its earlier failed attempts.
				const stamped = persistTurn(stores.chatStore, chatId, persistBaseCount, turnMessages, isAborted);
				noteSteersDurable(chatId, stores.chatStore.getChat(chatId)?.messages ?? stamped);
				try { syncLessonEvidence(stores.chatStore, chatId); }
				catch (err) { console.error(`[chat ${chatId}] skill evidence failed:`, err); }
				// usage log append (idempotent per turn id) — the stats bar
				// refolds this on the client after the turn settles. The
				// provenance message is the turn's FIRST new assistant message.
				const response = stamped.find((m) => (m as { role?: string }).role === "assistant");
				if (response && steps.length > 0) {
					stores.chatStore.appendTurnUsage(chatId, meterEntry(chatId, stores.chatStore.getChat(chatId)?.turns, {
						id: turnUsageId,
						messageId: response.id,
						at: new Date().toISOString(),
						model: modelId,
						steps,
					}));
				}
				// GRAPH GATE (settings-storage wave, 2026-09-19): the write channel —
				// extraction, its auditor — dies with the master switch.
				// PRACTICE (owner, 2026-10-04): practice sessions write nothing —
				// no extraction, no graph, no coverage (v1: the session itself
				// is the deliverable).
				if ((!requestCycle || requestCycle.dispatched) && recordsLearning(record) && extractionEnabled(effective.graph)) {
					// Fresh per-turn read of the graph section's chunk budget
					// (extraction-UX redesign, 2026-09-24): the trigger compares
					// against it and the pipeline's batches share it.
					// A lesson that just closed is settled: whatever it taught is extracted whatever its size (a short session never reaches the budget).
					triggerExtraction(stores, extraction, chatId, lessonClosedThisTurn ? SETTLED_CHUNK_TOKENS : effective.graph.extractionChunkTokens);
				}
				// PARKED DISMISSAL (owner, 2026-10-04): a dismissal that arrived
				// mid-turn was parked by the dismiss route (202); now that
				// persistTurn has landed the turn's messages, apply it against
				// real truth — BEFORE endTurn, so "turn-settled" guarantees a
				// subsequent fetch reads the dismissal already in the record
				// (the same ordering law as persistTurn itself).
				applyParkedDismissal(stores.chatStore, chatId);
				// LAST: a poller that sees not-in-flight must read an already-persisted
				// record — endTurn only after persistTurn has done its job.
				endTurn(chatId);
				// And only then does the turn stop being a running object
				// (background-turn wave, 2026-09-25): a reattach that finds
				// nothing must find the persisted record current — the same
				// ordering rule as endTurn.
				unregisterTurn(chatId);
				// Wave C steer settlement: the live agent is dead (no more
				// followUp handoffs) - reconcile the steer registry against
				// what this run actually persisted (in-run injections
				// resolve; stranded markers return to pending), then let
				// the pump take any stragglers down the idle wake.
				unregisterLiveAgent(chatId);
				// The summaries family: once the session has been quiet a while (or its lesson is done) it gets its
				// wrap-up and a title that says what happened. A timer only; no model is reached here.
				if (process.env.NODE_ENV !== "test") noteSettled(chatId);
				// A finished part of a bigger StudyFlow task is ticked there once (queued through the outbox; never throws).
				if (process.env.NODE_ENV !== "test") relayPartDone(chatId);
				// The tree advances by code: one background judge closes the open step when its GOOD was shown (server/step-advance.ts).
				if (process.env.NODE_ENV !== "test" && stores.chatStore.getChat(chatId)?.runbook) {
					const judgeEngine = claimsEngine();
					if (judgeEngine) void advanceSteps({ chatStore: stores.chatStore, ...studyflowWiring(chatId), lessonEnded: (folder, lesson) => { if (recordsLearning(record) && extractionEnabled(effective.graph)) triggerExtraction(stores, extraction, chatId, SETTLED_CHUNK_TOKENS); void import("./lesson-plan/triggers.ts").then((m) => m.prepareNextLesson(folder, lesson)).catch(() => undefined); } }, chatId, liveAdvanceJudge(judgeEngine, chatId)).catch(() => undefined);
				}
				settleSteers(chatId, stamped, false, constructed);
				// Composer steers (2026-10-03): delivered ids dropped, stranded
				// ones stay parked for the chat's next run (the registry is the
				// stranding safety net — the agent's undrained copy died above).
				reconcileUserSteers(chatId, stamped);
				// THE SETTLE KICK (owner round 14): the turn settled — if the
				// projection is now over threshold, the summary starts in the
				// background, INSIDE the learner's reading/answering pause
				// (question/problem poses end runs, so this moment is always a
				// between-runs window). The next turn's ensureCompacted gate
				// awaits whatever this leaves running; a lost engine or a
				// beneath-threshold record is a silent no-op. Skipped under
				// tests (the extraction precedent — scripted chats are
				// fixtures; the service itself is pinned directly).
				if (process.env.NODE_ENV !== "test" && (!requestCycle || requestCycle.dispatched))
					kickCompaction(() => {
						const fresh = effectiveSettings();
						const spec = resolveConversationSpec(stores.chatStore.getChat(chatId)?.settings, fresh.models.strong);
						if (!spec || !connectionBackgroundAllowed(spec.provider)) return null;
						let kickEngine: PiEngine;
						try { kickEngine = piEngineForSpec(spec, true, undefined, retentionForSlot("strong")); } catch { return null; }
						const kickModelId = `${kickEngine.model.provider}:${kickEngine.model.id}`;
						const freshRecord = stores.chatStore.getChat(chatId);
						if (!freshRecord) return null;
						return {
							chatStore: stores.chatStore,
							engine: kickEngine,
							canStart: () => connectionBackgroundAllowed(spec.provider),
							modelId: kickModelId,
							kind: freshRecord.kind === "practice" ? "practice" : chatAgent(freshRecord) === "prober" ? "probe" : "teach",
							thresholdTokens: effectiveThresholdTokens(
								fresh.compaction?.thresholdTokens,
								catalogContextLimits().get(kickModelId),
							),
							systemPromptTokens: Math.ceil(composeInstructions(freshRecord.kind === "practice" ? "practice" : "teacher").length / 4),
						};
					}, chatId);
			},
		});
		// The turn is now a live background object: register it so any view
		// can reattach (GET /api/chats/[id]/stream) or remotely abort it
		// (POST /api/activity/abort, kind "turn"). Registration after the
		// runPiTurn call is race-free: the agent loop only ticks in later
		// microtasks, so settle (and thus unregister) cannot beat us here.
		startedTurn = handle;
		registerTurn(chatId, handle);
		// CONNECTION DIET B (owner, 2026-10-10 — the parallel-session freeze
		// postmortem): the POST no longer holds the turn's SSE stream open for
		// its whole duration. It acknowledges acceptance and CLOSES; the
		// submitter attaches through GET /api/chats/[id]/stream — the same
		// universal reattach wire a returning visitor uses. The browser's
		// 6-connections-per-origin pool is the scarce resource: a submission
		// must cost zero permanently-held slots beyond the one live view. The
		// turn itself is a server-side process (ruling 2026-09-25) — it never
		// needed this connection, only a view did.
		if (stagedAutomatic && requestCycle && !(await requestCycle.admission)) return Response.json({ error: "Automatic follow-up remains deferred in its queue." }, { status: 403 });
		return Response.json({ ok: true });
	}
	} catch (err) {
		// A turn that did start is stopped here (its own settle frees it): never leave it running and spending while the
		// chat is unlocked for a second one.
		if (startedTurn) {
			console.error(`[chat ${chatId}] turn failed after start:`, err);
			startedTurn.abort();
			return Response.json({ error: "Failed to start the turn" }, { status: 500 });
		}
		// The stream never started, so no onFinish will fire — clear the registry
		// or a malformed request would lock the chat until the TTL eviction.
		// The learner sees why (the banner, with retry), never a silent unanswered message.
		rememberTurnFailure(chatId, "The reply could not start. Try again.");
		endTurn(chatId);
		// Wave C: the live-agent registration (if it happened) dies with the
		// turn here too - nothing was handed (the loop never ticked).
		unregisterLiveAgent(chatId);
		console.error(`[chat ${chatId}] turn failed to start:`, err);
		return Response.json({ error: "Failed to start the turn" }, { status: 500 });
	}
}

/** A background engine for one role, resolved from settings now (the study library's "Deepen with Claude"). */
/** The claims check's judge: Haiku at low effort on the Claude CLI (the "explorer" session role), the cheap slot otherwise. */
function claimsEngine(): PiEngine | undefined {
	const strong = stores.settingsStore.readSettings()?.models?.strong?.model?.provider;
	return strong === CLAUDE_CODE_PROVIDER ? engineForSession("explorer") : resolveEngine("extractor");
}

export function engineForRole(role: ModelRole): PiEngine | undefined {
	return resolveEngine(role);
}
