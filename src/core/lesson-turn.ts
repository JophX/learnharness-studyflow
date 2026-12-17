/**
 * Where a lesson stands at the start of a turn, read from the transcript: pure, no model call (10 Nov, ENG run 1).
 *
 * The teacher's doctrine says what to do on a lesson's first turn, after an "I don't know", and when questions have no
 * pictures, but a run showed it deciding without knowing which of those it was in: a lesson bound mid-conversation looks
 * like the middle of a long chat, so the first lesson turn asked a graded question, and the guard's own "first message"
 * test (no assistant message at all) never fired there either. This module is the one reading of that state, used by the
 * delivery guard (send-to-user.ts) to enforce the objective rules and by the agent (teacher-agent.ts) to show the
 * teacher a short "This turn" note at the end of its context, where the decision is made.
 */
import { isFolderEntryMessage, SEND_TO_USER_TOOL } from "./native-messages.ts";
import { isDontKnowText } from "./answer-request.ts";
import { isSubagentFailure } from "./contracts/jobs.ts";

type Block = { type?: string; id?: string; name?: string; text?: string; arguments?: Record<string, unknown> };
type Msg = { role?: string; id?: string; customType?: string; toolName?: string; toolCallId?: string; isError?: boolean; model?: unknown; content?: unknown; details?: unknown };
const blocks = (m: Msg): Block[] => (Array.isArray(m.content) ? (m.content as Block[]) : typeof m.content === "string" ? [{ type: "text", text: m.content }] : []);

const GRADED = new Set(["quiz", "explain", "probe", "recall"]);
const QUESTION = new Set([...GRADED, "ask_user_question"]);

/** A lesson's start: the app's start marker (a lesson start, a catch-up, a probe handoff; not the catch-up wrap-up nudge), or the entry pair a session is born with. */
function isLessonStart(m: Msg): boolean {
	if (m.role === "custom") return m.customType === "probe-handoff" && !String(m.id ?? "").startsWith("steer_wrapup_");
	return m.role === "assistant" && isFolderEntryMessage(m as { role: string; model?: unknown });
}

/** Does a question call carry a picture: a figure on it or on an option, or a mermaid or svg block in its text? */
export function questionHasPicture(args: Record<string, unknown> | undefined): boolean {
	if (!args) return false;
	if (typeof args.figure === "string" && args.figure.trim()) return true;
	if (Array.isArray(args.options) && args.options.some((o) => typeof (o as { figure?: unknown })?.figure === "string" && String((o as { figure: string }).figure).trim())) return true;
	return /```(?:mermaid|svg)\b/i.test(`${typeof args.question === "string" ? args.question : ""}\n${typeof args.details === "string" ? args.details : ""}`);
}

export type LastReply = "dontKnow" | "right" | "wrong" | "words";

/**
 * A turn that a finished background job started (its result steer is the newest input) while the learner has said nothing
 * since the app last spoke to them. They already hold what was shown: an invitation, a question, a promise that something is
 * being looked up. The result completes that, it does not begin a new exchange. (10 Nov: a failed lookup came back, and the
 * teacher asked a third, different thing, so the learner had three open asks from one turn.)
 */
export interface ResultTurn {
	/** The job failed: there is nothing to deliver, only to say so. */
	failed: boolean;
	/** The learner has something open from the app: a message or a question card was shown since they last spoke. */
	holding: boolean;
	/** What was delivered to the learner since they last spoke (held drafts left out), oldest first. */
	shown: string[];
}

export interface LessonTurnState {
	/** Nothing has reached the learner since the lesson started: this turn opens it. */
	opening: boolean;
	/** The app started this lesson (its start marker or entry pair) and the learner has not spoken since: the opening is
	 *  the app's, not an answer to something they typed ("quiz me on X" stays theirs to ask). */
	appStarted: boolean;
	/** Graded questions posed since the lesson started, and how many carried a picture. */
	questions: number;
	pictures: number;
	/** The learner's newest reply since the start, as a signal. */
	lastReply?: LastReply;
	/** Set when this turn is a background job's result arriving while the learner is silent. */
	resultTurn?: ResultTurn;
}

/** The result steer that opens this turn: the newest message, or the newest before other app markers. */
function trailingSteer(list: readonly Msg[]): Msg | undefined {
	for (let i = list.length - 1; i >= 0; i--) {
		const m = list[i]!;
		if (m.role === "custom" && m.customType === "subagent-steer") return m;
		if (m.role !== "custom") return undefined;
	}
	return undefined;
}

const steerFailed = (m: Msg): boolean => {
	const d = (m.details ?? {}) as { kind?: unknown; result?: unknown };
	try {
		return typeof d.kind === "string" && d.result !== undefined && isSubagentFailure(d.kind as never, d.result as never);
	} catch {
		return false;
	}
};

/** Reads the result-turn state, or undefined when the learner has spoken since the app last did, or the turn is not a result. */
export function readResultTurn(messages: readonly unknown[], failedSends: ReadonlySet<string | undefined>): ResultTurn | undefined {
	const list = messages as Msg[];
	const steer = trailingSteer(list);
	if (!steer) return undefined;
	const shown: string[] = [];
	let holding = false;
	for (let i = list.indexOf(steer) - 1; i >= 0; i--) {
		const m = list[i]!;
		// The learner spoke, answered a card, or the lesson began (what came before was another conversation): what they hold ends here.
		if (m.role === "user" || (m.role === "custom" && isLessonStart(m))) break;
		if (m.role === "toolResult" && QUESTION.has(m.toolName ?? "") && !m.isError) break;
		if (m.role === "custom" && m.customType === "subagent-steer" && m !== steer) continue;
		if (m.role !== "assistant" || isFolderEntryMessage(m as { role: string; model?: unknown })) continue;
		for (const b of blocks(m).reverse()) {
			if (b.type === "toolCall" && b.name === SEND_TO_USER_TOOL && !failedSends.has(b.id)) {
				const text = typeof b.arguments?.message === "string" ? b.arguments.message.trim() : "";
				if (text) { shown.unshift(text); holding = true; }
			} else if (b.type === "toolCall" && QUESTION.has(b.name ?? "")) holding = true;
		}
	}
	return { failed: steerFailed(steer), holding, shown };
}

/** The lesson's state at the start of this turn (`messages`: the record as the run starts, the turn's own input included). */
export function lessonTurnState(messages: readonly unknown[]): LessonTurnState {
	const list = messages as Msg[];
	let start = -1;
	for (let i = list.length - 1; i >= 0; i--) if (isLessonStart(list[i]!)) { start = i; break; }
	// A held send that was never delivered is not something the learner saw.
	const failed = new Set(list.filter((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && m.isError).map((m) => m.toolCallId));
	const failedQuestion = new Set(list.filter((m) => m.role === "toolResult" && QUESTION.has(m.toolName ?? "") && m.isError).map((m) => m.toolCallId));
	let opening = true;
	let learnerSince = false;
	let questions = 0;
	let pictures = 0;
	let lastReply: LastReply | undefined;
	for (let i = start + 1; i < list.length; i++) {
		const m = list[i]!;
		if (m.role === "user") {
			learnerSince = true;
			const text = blocks(m).map((b) => b.text ?? "").join(" ").trim();
			if (text) lastReply = isDontKnowText(text) ? "dontKnow" : "words";
			continue;
		}
		if (m.role === "toolResult" && QUESTION.has(m.toolName ?? "") && !m.isError && m.toolName !== "ask_user_question") {
			learnerSince = true;
			const d = (m.details ?? {}) as { dontKnow?: unknown; correct?: unknown; dismissed?: unknown };
			if (d.dismissed === true) continue;
			lastReply = d.dontKnow === true ? "dontKnow" : d.correct === true ? "right" : d.correct === false ? "wrong" : "words";
			continue;
		}
		if (m.role !== "assistant" || isFolderEntryMessage(m as { role: string; model?: unknown })) continue;
		for (const b of blocks(m)) {
			if (b.type === "text" && b.text?.trim()) opening = false;
			if (b.type !== "toolCall") continue;
			if (b.name === SEND_TO_USER_TOOL && !failed.has(b.id)) opening = false;
			if (QUESTION.has(b.name ?? "") && !failedQuestion.has(b.id)) {
				opening = false;
				if (GRADED.has(b.name ?? "")) {
					questions++;
					if (questionHasPicture(b.arguments)) pictures++;
				}
			}
		}
	}
	const resultTurn = readResultTurn(list, failed);
	return { opening, appStarted: start >= 0 && !learnerSince, questions, pictures, ...(lastReply ? { lastReply } : {}), ...(resultTurn?.holding ? { resultTurn } : {}) };
}

/** At this many text-only questions, the note names it. */
export const PICTURELESS_QUESTIONS = 2;

/**
 * The "This turn" note for the teacher, or undefined when nothing about this turn needs saying. Each line names the state
 * and the move it calls for, in the doctrine's own terms; it is shown only when it applies.
 */
export function lessonTurnNote(state: LessonTurnState): string | undefined {
	const lines: string[] = [];
	if (state.opening && state.appStarted) {
		lines.push("This turn opens the lesson. Start from the subject itself, on something to see, picture or try, never from the calendar (that something was missed, catching up, which day); end on that invitation, said as an instruction. No graded question this turn, predictions included: questions start once they have replied.");
	} else if (state.lastReply === "dontKnow") {
		lines.push("Their last answer: they did not know. Name the missing piece in one plain sentence, then teach it as a smaller step with a picture or a worked case. Ask nothing this turn unless it is smaller than the question they could not answer, and never that question in other words.");
	}
	if (!state.opening && state.questions >= PICTURELESS_QUESTIONS && state.pictures === 0) {
		lines.push(`Questions so far in this lesson: ${state.questions}, none with a picture. The next one about something with a shape (stages, memory, positions, a structure, a grid) carries one in \`figure\`.`);
	}
	if (state.resultTurn?.failed) {
		lines.push("A background lookup just failed, and the learner already has something open from you (an invitation or a question), which still stands. Say in one sentence what could not be found and what you can do without it. Ask nothing new this turn: no question card, no second invitation, no reworded repeat of the earlier one.");
	} else if (state.resultTurn) {
		lines.push("A background lookup just finished, and the learner already has something open from you. Deliver what it found in ONE message that builds on what they have seen. If you ask for anything, one thing, and it replaces the earlier invitation: never both, and never the earlier ask again in other words.");
	}
	return lines.length ? `# This turn\n${lines.join("\n")}` : undefined;
}
