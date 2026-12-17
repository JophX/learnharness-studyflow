/**
 * Phase derivation (docs/archive/probe-teach-split.md §4) — EXPLICIT EVENTS, never
 * occupancy. The probe→teach agent split (2026-09-11) gave the first
 * boundary a transcript event; the second is INFERRED (owner ruling
 * 2026-09-26, the verdict death):
 *
 *   probe  — until the prober's `probe_done` call CONCLUDES (a clean
 *            toolResult for it; the assessment rides the call's arguments)
 *   plan   — probe concluded, until teaching actually BEGINS
 *   teach  — the first quiz tool call tagged with a `nodeId` (a question
 *            ABOUT a plan node — probe quizzes carry no nodeId in their
 *            schema, so nothing false-triggers). The CALL is the seam, not
 *            its answer: the block that poses the first node question is
 *            where teaching starts.
 *
 * There is no verdict gate anymore: presenting the plan ends the teacher's
 * turn, and the learner's next message is a natural reply (a change
 * request, or the go-ahead). The live indicator LAGS by design (owner
 * accepted): "teach" shows only once the first node's question is posed.
 * A teacher that never tags a quiz can no longer exist — nodeId is
 * schema-required at the teach quiz boundary (owner ruling 2026-09-26),
 * so the seam signal is structural, not prompt-mandated.
 *
 * The former derived-occupancy seam (phase-of-tree via `currentNodeId`)
 * is GONE, as is the verdict-marker fold: no backwards compatibility
 * (legacy sessions are wiped data).
 *
 * TWO FOLDS over the same events (Wave D): `phaseAt3`/`phaseTimeline` fold
 * VIEW messages (the client's dividers and dock — part shapes, pure and
 * structural); `phaseAt3Lh` folds the NATIVE record (server summaries,
 * tests) — probe→plan advances at the probe_done RESULT message, plan→teach
 * at the assistant message carrying the first nodeId-tagged quiz CALL.
 * Both are strictly sequential; the two derivations agree on every settled
 * record (a call's part projects into the same view boundary).
 *
 * Pure: only browser-safe core helpers — safe on server, client, and tests.
 */

/** The three phases of a session, as the picker / header / dividers see them. */
export type Phase3 = "probe" | "plan" | "teach";

/**
 * Minimal structural slice of a UI message for the phase scan: parts with
 * a state, an input (a tool call's parsed arguments), and (for concluded
 * calls) an output.
 */
export interface PhaseMessage {
	role?: string;
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }>;
}

/** A quiz call's part input carries `nodeId` iff it is tagged (teach-only —
 *  the probe quiz schema has no nodeId field). */
function taggedNodeId(input: unknown): boolean {
	return (
		typeof input === "object" &&
		input !== null &&
		typeof (input as { nodeId?: unknown }).nodeId === "string" &&
		(input as { nodeId: string }).nodeId.length > 0
	);
}

/** The phase at `upToIndex` (inclusive; default: the last message). */
export function phaseAt3(messages: readonly PhaseMessage[], upToIndex?: number): Phase3 {
	const fold = newFold();
	const last = Math.min(upToIndex ?? messages.length - 1, messages.length - 1);
	for (let i = 0; i <= last; i++) {
		fold.phase = advance(fold, messages[i]?.role, messages[i]?.parts);
	}
	return fold.phase;
}

/** Fold state: the phase plus what the teaching-reply inference needs. */
interface Fold {
	phase: Phase3;
	/** A plan_init has succeeded (the plan was presented). */
	planned: boolean;
	/** A learner message arrived after the plan was presented. */
	replied: boolean;
	/** The learner had already asked for the lesson (a text message, or the lesson-start marker) BEFORE the plan
	 *  was drawn: that request is the go-ahead, so no confirmation turn is owed and the first question or
	 *  spoken turn after the plan is teaching (a "Teach me this" concept lesson). */
	requested: boolean;
}

function newFold(): Fold {
	return { phase: "probe", planned: false, replied: false, requested: false };
}

/**
 * Teaching reply: once the plan is presented and the learner has answered
 * it, the next assistant message that SPEAKS (text) without re-drawing the
 * plan is teaching, whether or not it poses a tagged question. Without this
 * the header kept saying PLANNING through a whole lesson that explained in
 * prose.
 */
function isTeachingReply(fold: Fold, role: string | undefined, hasText: boolean, redrawsPlan: boolean): boolean {
	return fold.phase === "plan" && fold.planned && (fold.replied || fold.requested) && role === "assistant" && hasText && !redrawsPlan;
}

/** One message's advance of the phase (pure fold step). */
function advance(
	fold: Fold,
	role: string | undefined,
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }> | undefined,
): Phase3 {
	let phase = fold.phase;
	if (!parts) return phase;
	if (role === "user" && fold.planned) fold.replied = true;
	if (role === "user" && fold.phase === "plan" && !fold.planned && parts.some((part) => {
		const p: { type: string; text?: unknown; data?: { start?: unknown } } = part;
		if (p.type === "text") return typeof p.text === "string" && p.text.trim() !== "";
		return p.type === "data-probe-handoff" && p.data?.start === "lesson";
	})) fold.requested = true;
	const planOk = (part: { type: string; state?: string; output?: unknown }) =>
		part.type === "tool-plan_init" && part.state === "output-available" &&
		(part.output as { ok?: unknown } | null | undefined)?.ok !== false;
	const redrawsPlan = parts.some((part) => part.type === "tool-plan_init");
	const hasText = parts.some((part) => part.type === "text" && "text" in part && typeof part.text === "string" && part.text.trim() !== "");
	if (isTeachingReply(fold, role, hasText, redrawsPlan)) return "teach";
	for (const part of parts) {
		// A chat the teacher runs from its first turn has no probe_done (core/chat-role.ts): its own plan is the probe's end.
		if (phase === "probe" && planOk(part)) phase = "plan";
		if (planOk(part)) fold.planned = true;
		// STRICTLY SEQUENTIAL: probe → plan only via a concluded probe_done,
		// plan → teach only via the first nodeId-tagged quiz CALL (the call,
		// not its answer — an errored-and-retried call still proves teaching
		// began, and the retry lands in the same group anyway).
		if (
			phase === "probe" && part.type === "tool-probe_done" && part.state === "output-available" &&
			(part.output as { ok?: unknown } | null | undefined)?.ok !== false
		) {
			phase = "plan";
		}
		// A request already in hand: the plan needs no confirmation, so a plain question posed right
		// after it is the lesson's first step even though it carries no nodeId (the teacher may use
		// ask_user_question for it).
		if (phase === "plan" && fold.planned && fold.requested && part.type === "tool-ask_user_question") {
			phase = "teach";
		}
		// plan → teach via the first nodeId-tagged quizzing CALL — quiz OR
		// explain, whichever mechanic the settings armed (both carry nodeId).
		// (Also from "probe": only the teacher has the tagged tools, so a chat born the teacher's reaches teaching the same way.)
		if (
			(phase === "plan" || phase === "probe") &&
			(part.type === "tool-quiz" || part.type === "tool-explain") &&
			taggedNodeId(part.input)
		) {
			phase = "teach";
		}
	}
	return phase;
}

/**
 * WHERE inside the flipping message teaching begins (owner round 8,
 * 2026-10-05 — the stacked-dividers bug): plan→teach flips at the first
 * tagged quiz/explain CALL, but the plan PRESENTATION often lives in the
 * same assistant message — an earlier provider STEP than the quiz call.
 * A message-level seam therefore drew the Teaching divider before the
 * plan presentation too (Planning and Teaching stacked back-to-back).
 * This returns the part index of the STEP BOUNDARY governing the flip
 * call: -1 when the call sits in the message's FIRST step (the divider
 * belongs before the whole message), else the index of the step-start
 * part whose generation contains the call — the divider renders there,
 * between the plan presentation and the teaching block.
 */
export function teachStepIndex(
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown }>,
): number {
	let stepStarts = 0; // how many step-start parts seen so far
	let latest = -1; // index of the latest step-start
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]!;
		if (part.type === "step-start") {
			stepStarts++;
			latest = i;
			continue;
		}
		if (
			(part.type === "tool-quiz" || part.type === "tool-explain") &&
			taggedNodeId(part.input)
		) {
			// The call's governing step: 0–1 step-starts seen = the message's
			// FIRST step → -1 (the divider belongs before the whole message);
			// a later step → that step-start's index (the divider renders at
			// the boundary, replacing the plain hairline there).
			return stepStarts <= 1 ? -1 : latest;
		}
	}
	return -1;
}

/**
 * The phase at EVERY message index, in one forward fold — the transcript
 * dividers render one per boundary, so phaseAt3(m, i) per index would rescan
 * 0..i each time (quadratic); this is the same derivation, linear.
 * out[i] === phaseAt3(messages, i) for every i.
 */
export function phaseTimeline(messages: readonly PhaseMessage[]): Phase3[] {
	const out: Phase3[] = [];
	const fold = newFold();
	for (let i = 0; i < messages.length; i++) {
		fold.phase = advance(fold, messages[i]?.role, messages[i]?.parts);
		out.push(fold.phase);
	}
	return out;
}

// ─── the native fold (Wave D: record-side phase over LhMessage[]) ───────────

import { probeDoneResultIds, type LhMessage } from "./native-messages.ts";

/** The phase at `upToIndex` (inclusive; default: the last message) of a
 *  NATIVE record. probe→plan advances at the probe_done call's clean
 *  toolResult; plan→teach at the assistant message carrying the first
 *  nodeId-tagged quiz CALL (mirrors the view fold — same seam, native
 *  shape). */
export function phaseAt3Lh(messages: readonly LhMessage[], upToIndex?: number): Phase3 {
	let phase: Phase3 = "probe";
	let planned = false;
	let replied = false;
	let requested = false;
	const last = Math.min(upToIndex ?? messages.length - 1, messages.length - 1);
	const concluded = probeDoneResultIds(messages.slice(0, last + 1));
	const planCalls = new Set<string>();
	for (let i = 0; i <= last; i++) {
		const m = messages[i]!;
		const role = (m as { role?: string }).role;
		if (role === "toolResult") {
			if (phase === "probe" && concluded.has(m.id)) phase = "plan";
			// A chat the teacher runs from its first turn has no probe_done (core/chat-role.ts): its clean plan_init ends the probe.
			const r = m as { toolCallId?: string; toolName?: string; isError?: boolean; details?: { ok?: unknown } };
			if (phase === "probe" && r.toolName === "plan_init" && planCalls.has(r.toolCallId ?? "") && !r.isError && r.details?.ok !== false) phase = "plan";
		} else if (role === "user") {
			if (planned) replied = true;
			else if (phase === "plan") {
				const c = (m as { content?: unknown }).content;
				const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b as { text?: string }).text ?? "").join("") : "";
				if (text.trim() !== "") requested = true;
			}
		} else if (role === "assistant") {
			const content = (m as { content?: ReadonlyArray<{ type?: string; name?: string; arguments?: unknown }> }).content ?? [];
			const redrawsPlan = content.some((block) => block.type === "toolCall" && block.name === "plan_init");
			for (const block of content) if (block.type === "toolCall" && block.name === "plan_init") planCalls.add(String((block as { id?: unknown }).id ?? ""));
			const hasText = content.some((block) => block.type === "text" && typeof (block as { text?: unknown }).text === "string" && (block as { text: string }).text.trim() !== "");
			if (phase === "plan" && planned && (replied || requested) && hasText && !redrawsPlan) phase = "teach";
			if (redrawsPlan && phase !== "probe") planned = true;
			// From "probe" too: only the teacher has the tagged tools, so a chat born the teacher's (no probe_done) teaches at its first.
			if (phase === "plan" || phase === "probe") {
				for (const block of content) {
					if (
						block.type === "toolCall" &&
						((block.name === "quiz" || block.name === "explain") && taggedNodeId(block.arguments) ||
							(phase === "plan" && block.name === "ask_user_question" && requested && planned))
					) {
						phase = "teach";
						break;
					}
				}
			}
		}
	}
	return phase;
}
