import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { askRunOf, isAnswerRequest, isAskText, isDontKnowText } from "../../core/answer-request.ts";
import { matchesCalendarFrame, matchesCheckEndTalk, matchesLogistics, matchesProbeTalk, matchesSelfRating } from "../../core/lesson-logistics.ts";
import { COURSE_MAP_MARK } from "../../core/opening-facts.ts";
import { lessonTurnState } from "../../core/lesson-turn.ts";
import { dictationCorrection } from "../../core/dictation-slip.ts";
import { openerKey, ownOpenings, sameOpener } from "../../core/session-state.ts";
import { SEND_TO_USER_TOOL } from "../../core/native-messages.ts";
import { CLAUDE_CODE_PROVIDER } from "../claude-code/constants.ts";
import { alreadyShown, invalidInputResult, serverExecute } from "../tool-execute.ts";

/** One availability rule for the tool and its teacher-only delivery guard.
 * Practice uses ordinary final prose; explicit registries remain caller-owned. */
export function sendToUserApplies(
	kind: string,
	model: { provider: string; id: string },
	toolsOverridden: boolean,
): boolean {
	return (kind === "prober" || kind === "teacher") && !toolsOverridden &&
		(model.provider === CLAUDE_CODE_PROVIDER || model.id.toLowerCase().includes("claude"));
}

const sendToUserInput = Type.Object({
	message: Type.String({
		minLength: 1,
		pattern: "\\S",
		description: "The complete content to display to the learner. Markdown and LaTeX are supported.",
	}),
});

const SECTION_MIN_WORDS = 30;
const SECTION_MAX_WORDS = 250; // the first message of a lesson
const ANSWER_TURN_MAX_WORDS = 170; // every later turn (budget 150; room for the full answer owed after a second ask)
const ANSWER_TURN_HOLD_WORDS = 150; // a reply over this gets a note to cut next time; only one over ANSWER_TURN_MAX_WORDS is held
// A hold costs a resend and often a re-asked question (F-D-03, 9 Nov: a 162-word reply held at 150 came back at 162, and
// the question bounced beside it was asked again: three model calls for one answer). So only a reply past the hard maximum
// is held; one between the budget and the maximum is delivered with a note to cut next time.
const MAX_BOUNCES_PER_TURN = 2; // every bounce is another model call; past this the reply goes through as it is
/** Words of prose: a fenced block (a figure, a map, code) is shown, not read as paragraphs, so it does not count (12 Nov: the
 *  CG reply with its map figure was bounced at 179 words; docs/design/opening-policy.md item 7). */
const wordCount = (text: string) => text.replace(/```[\s\S]*?(?:```|$)/g, " ").split(/\s+/).filter(Boolean).length;
const QUESTION_RESULT_TOOLS = ["quiz", "probe", "ask_user_question", "explain", "recall"];
const GRADED_TOOLS = ["quiz", "probe", "explain", "recall"];


type Block = { type?: string; id?: string; name?: string; arguments?: Record<string, unknown>; text?: string };
type Msg = { role?: string; toolName?: string; toolCallId?: string; content?: unknown };
const blocks = (m: Msg): Block[] => (Array.isArray(m.content) ? (m.content as Block[]) : typeof m.content === "string" ? [{ type: "text", text: m.content }] : []);
const tokens = (text: string) => text.toLowerCase().replace(/\\[nrt]/g, " ").split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 4 || /^\d+$/.test(t));
const asText = (v: unknown) => (typeof v === "string" ? v : "");

/** The question the learner just answered through a tool: what was asked, and the text its card shows
 *  after the answer (explain: the committed answer; quiz: the explanation). null when the last thing was not an answer. */
function answeredQuestion(history: readonly unknown[]): { question: string; card: string; asked: boolean; attempt: boolean; predict: boolean } | null {
	const tail = history[history.length - 1] as Msg | undefined;
	if (!tail || tail.role !== "toolResult" || !QUESTION_RESULT_TOOLS.includes(tail.toolName ?? "")) return null;
	// Only graded items (quiz, probe, explain, recall) have an attempt to judge; ask_user_question is logistics, preference
	// or planning ("what did you miss?"), so no verdict, restating or re-ask guard applies to its answer.
	if (tail.toolName === "ask_user_question") return null;
	for (let i = history.length - 2; i >= 0; i--) {
		const m = history[i] as Msg;
		if (m.role !== "assistant") continue;
		const call = blocks(m).find((b) => b.type === "toolCall" && b.id === tail.toolCallId);
		if (!call) continue;
		const a = call.arguments ?? {};
		const reply = blocks(tail).map((b) => b.text ?? "").join(" ");
		return { question: asText(a.question), asked: isAskText(reply), attempt: isAttempt(reply), predict: a.type === "predict", card: `${asText(a.correctAnswer)} ${asText(a.explanation)}`.trim() };
	}
	return null;
}

/** Does the prose give a verdict on an attempt (right, not right, partly)? Not just any prose. */
export const VERDICT = /\b(?:right|correct|incorrect|wrong|not (?:yet|quite|there|exactly)|partly|partial(?:ly)?|half|close|almost|nearly|exactly|spot on|that's it|yes|no|missed|missing|slip|mistake|off)\b/i;

/** Does the message OPEN with a verdict? Judged on its first sentence only: a word like "missing" at the end of a lesson card is not a verdict on their answer. */
export function opensWithVerdict(message: string): boolean {
	const first = message.trim().replace(/^[*_#>\s]+/, "").split(/(?<=[.!?:])\s|\n/)[0] ?? "";
	// "Not pure red." / "No: ..." opens with a verdict as plainly as "Not quite" (a false hold cost a call and showed a near-copy: F-C-12).
	return VERDICT.test(first.slice(0, 160)) || /^(?:no|not)\b/i.test(first);
}

/** The learner's reply (a question tool's JSON result) as a real attempt: not an answer request, not a question of theirs. */
function isAttempt(reply: string): boolean {
	let text = reply;
	try { const j = JSON.parse(reply) as { text?: unknown }; if (typeof j.text === "string") text = j.text; } catch { /* plain text */ }
	return text.trim() !== "" && !isAnswerRequest(text) && !/dontKnow/.test(reply) && !isDontKnowText(text) && !/\?\s*$/.test(text.trim());
}

/** How many answer requests in a row the learner has made, counting back from their latest reply (an attempt in between ends the run). Same rule as the card (core askRunOf). */
export function askStreak(history: readonly unknown[]): number {
	const replies: string[] = [];
	for (const raw of history) {
		const m = raw as Msg;
		const learner = m.role === "user" || (m.role === "toolResult" && QUESTION_RESULT_TOOLS.includes(m.toolName ?? ""));
		if (!learner) continue;
		const text = blocks(m).map((b) => b.text ?? "").join(" ");
		if (text.trim()) replies.push(text);
	}
	return askRunOf(replies);
}

/** Everything the learner has said or answered in this conversation. */
function learnerSaid(history: readonly unknown[]): string {
	const parts: string[] = [];
	for (const m of history as Msg[]) {
		if (m.role === "user" || (m.role === "toolResult" && QUESTION_RESULT_TOOLS.includes(m.toolName ?? ""))) for (const b of blocks(m)) if (b.type === "text" && b.text) parts.push(b.text);
	}
	return parts.join(" ");
}

/** Does the prose restate what the card already shows? Most of the card's content words appear in the message. */
export function restatesCard(message: string, card: string): boolean {
	const need = [...new Set(tokens(card))];
	if (need.length < 6) return false;
	const have = new Set(tokens(message));
	const shared = need.filter((t) => have.has(t)).length;
	if (shared / need.length >= 0.6) return true;
	// A long card hides a verdict that is mostly the card's own words: judge by the message's share too.
	const mine = [...new Set(tokens(message))];
	return mine.length >= 8 && shared >= 6 && shared / mine.length >= 0.6;
}

const SPEECH_FILLER = new Set(["that","this","they","them","their","with","have","hold","holds","about","earlier","before","also","just","then","what","when","which","because","would","could","there","were","been","from","into","your","know","think"]);

/** A number the teacher attributes to the learner ("you got 64", "earlier you said ...") that the learner never wrote. */
export function inventedHistory(message: string, said: string): string | null {
	const spoken = new Set(tokens(said));
	for (const sentence of message.split(/(?<=[.!?\n])\s+/)) {
		// Only what code can know for certain: a claim about what THE LEARNER said or got. "Earlier", "before" and "last time"
		// also describe the plan's own steps and the app's cards, which are not the learner's history (10 Nov review B3).
		if (!/\byou (?:said|got|wrote|answered|computed|counted|mentioned|told|had|found|gave|put)\b/i.test(sentence)) continue;
		const missing = (sentence.match(/\b\d+\b/g) ?? []).find((n) => !spoken.has(n));
		if (missing) return missing;
		// "you said/wrote/told me/mentioned ..." must use words the learner wrote here (the record is not their words).
		const quoted = /\byou (?:said|wrote|told me|mentioned)\b(.*)/is.exec(sentence);
		if (quoted) {
			const words = [...new Set(tokens(quoted[1] ?? "").filter((t) => !SPEECH_FILLER.has(t)))];
			const gone = words.filter((t) => !spoken.has(t));
			if (words.length >= 2 && gone.length * 2 > words.length) return gone[0] ?? null;
		}
	}
	return null;
}

/** Is the new question the one they just answered, reworded? */
export function reasksQuestion(next: string, prev: string): boolean {
	const a = new Set(tokens(next)), b = new Set(tokens(prev));
	if (a.size < 4 || b.size < 4) return false;
	const both = [...a].filter((t) => b.has(t)).length;
	return both / Math.min(a.size, b.size) >= 0.75;
}

/** The question texts of every question tool call already in the conversation. */
function questionsAsked(history: readonly unknown[]): string[] {
	const out: string[] = [];
	for (const m of history as Msg[]) {
		if (m.role !== "assistant") continue;
		for (const b of blocks(m)) if (b.type === "toolCall" && QUESTION_RESULT_TOOLS.includes(b.name ?? "")) { const q = asText(b.arguments?.question); if (q) out.push(q); }
	}
	return out;
}

/** Is this turn the reply to the learner (an answered question or a message of theirs, after teaching began)? */
function turnAnswersLearner(history: readonly unknown[]): boolean {
	const tail = history[history.length - 1] as { role?: string; toolName?: string } | undefined;
	if (!tail) return false;
	const learnerTurn = tail.role === "user" || (tail.role === "toolResult" && QUESTION_RESULT_TOOLS.includes(tail.toolName ?? ""));
	return learnerTurn && history.some((m) => (m as { role?: string }).role === "assistant");
}

/** A held message never reached the learner, so the resend must read as the only one: the model may not mention,
 * apologise for or correct a draft they never saw (9 Nov 2026, F-D-03: a resend said "my first explanation also...",
 * and the record showed two explanations for one answer). */
export const HELD_NOTE = "The learner never saw the held text. Write the resend as the only message this turn: do not mention, correct or apologise for an earlier version.";
function holdDraft(toolName: string, problems: string[]) {
	return markHeld(invalidInputResult(toolName, [...problems, HELD_NOTE]));
}
/** A held draft is marked in the record (details.held), so the run's end can still deliver it when no rewrite came (deliverHeldDrafts). */
function markHeld<T extends { details: object }>(result: T): T {
	return { ...result, details: { ...result.details, held: true } };
}

/** The section guard for one turn (DESIGN 7.2): a teaching turn is short (80 to 150 words, the first message at most 250) and ends in one activity.
 *  Nothing is ever withheld from the learner: a long section is delivered with one note to split next time.
 *  A too-short section cannot be judged at send_to_user, because the next part of the same section may follow in the
 *  same turn, so it is judged where the section ends, at the question call: that call is bounced once with a note to
 *  send the rest first, and goes through when asked again. Feedback and repairs after the learner's answer are exempt,
 *  and parts sent in one turn add up. */
export interface SectionGuardOptions {
	/** The teacher (not the prober): a lesson's first turn asks nothing graded, and one reply carries one question card at most. */
	teacher?: boolean;
	/** The run's live messages (history plus this turn's): plain text the learner already saw counts like send_to_user. */
	live?: () => readonly unknown[];
}

/** Does the message end on a lead-in to something that is not there ("Before I show you the mechanism:")? */
export function endsWithLeadIn(message: string): boolean {
	const last = message.trim().split(/\n+/).pop() ?? "";
	return /[:：][\s*_"')\]]*$/.test(last.trim());
}

/** A second question card in one reply is dropped, not shown: the run ends on the first (teacher-agent.ts makeQuestionStopper). */
export function droppedQuestionResult(toolName: string, note = "Not asked: one question per turn, and they already have one in front of them. Keep this one for a later turn; this turn ends with the first.") {
	const r = invalidInputResult(toolName, [note]);
	return { ...r, details: { ...r.details, dropped: true } };
}

/** Was this tool result a dropped second question (never a reason to keep the run going)? */
export const isDroppedQuestion = (result: { details?: unknown }): boolean => (result.details as { dropped?: unknown } | null | undefined)?.dropped === true;

/** A learner who asked for no quizzes (a standing request, State block) gets no question cards: the card is dropped like a second ask. */
export function withQuizHold<T extends AgentTool<any>>(tool: T): T {
	const execute = tool.execute;
	return {
		...tool,
		execute: async (...args: Parameters<typeof execute>) => droppedQuestionResult(tool.name, "Not asked: they asked for no quizzes and that holds until they lift it (it is in your State block). Teach by explaining and examples, in prose; if they have just asked to be tested, lift it first with change_setting (quiz_frequency default) and ask again.") as never,
	} as T;
}

export function createSectionGuard(history: readonly unknown[], opts: SectionGuardOptions = {}) {
	let exempt = turnAnswersLearner(history);
	const answered = answeredQuestion(history);
	const firstAsk = Boolean(answered?.asked) && askStreak(history) === 1;
	const said = learnerSaid(history);
	let proseSent = false;
	let verdictSent = false;
	let held = false;
	let dupHolds = 0; // the answer is said once: its own cap, not shared with the other bounces
	let inventedHeld = false;
	let reaskHeld = false;
	let multiHeld = false;
	let openHeld = false;
	let askedInProse = false; // a message this turn already ended on a question: that is the turn's one ask
	let postHeld = false;
	let repeatHeld = false;
	let heldPending = false; // a draft was held this turn and no rewrite has been delivered since
	// A lesson's first message and first graded activity (LESSON_ARCHITECTURE 6, items 6 and 7).
	const firstMessage = !(history as Msg[]).some((m) => m.role === "assistant" && blocks(m).some((b) => (b.type === "toolCall" && b.name === SEND_TO_USER_TOOL) || (b.type === "text" && Boolean(b.text?.trim()))));
	const gradedBefore = (history as Msg[]).some((m) => m.role === "assistant" && blocks(m).some((b) => b.type === "toolCall" && GRADED_TOOLS.includes(b.name ?? "")));
	// Where the lesson stands (core/lesson-turn.ts): the app just started it and nothing has reached the learner since. A lesson
	// bound in the middle of a conversation has assistant messages before it, so `firstMessage` alone never saw its opening.
	const turnState = lessonTurnState(history);
	const opening = turnState.opening && turnState.appStarted;
	const openerTurn = firstMessage || opening;
	let calendarHeld = false;
	let openingEndHeld = false;
	let openingAsks = 0; // own cap: the rule holds even when other holds used the turn's bounces
	let failedResultAsks = 0; // own cap: a failed lookup's turn asks nothing new
	let posed = 0; // question cards posed in this reply
	let logisticsHeld = false;
	let probeTalkHeld = false;
	let selfRatingHeld = false;
	const askedBefore = questionsAsked(history);
	let bounces = 0;
	// Once any prose reached the learner this turn, a refused question call must not make the model send it again.
	// Plain assistant text this turn reached the learner too: a verdict written that way is a verdict (no second one).
	const seenPlain = () => {
		if (!opts.live) return;
		for (const m of opts.live().slice(history.length) as Msg[]) {
			if (m.role !== "assistant") continue;
			for (const b of blocks(m)) {
				if (b.type !== "text" || !b.text?.trim()) continue;
				proseSent = true;
				if (opensWithVerdict(b.text)) verdictSent = true;
				askedInProse = asksInTail(b.text);
			}
		}
	};
	const shown = (fix: string) => (proseSent ? `${alreadyShown(fix)}` : `${fix.charAt(0).toUpperCase()}${fix.slice(1)}.`);
	const maxWords = exempt ? ANSWER_TURN_HOLD_WORDS : SECTION_MAX_WORDS;
	let total = 0;
	let longReminded = false;
	let bounced = false;
	return {
		wrapSend(tool: typeof sendToUserTool): typeof sendToUserTool {
			const execute = tool.execute;
			return {
				...tool,
				execute: async (...args: Parameters<typeof execute>) => {
					const message = (args[1] as { message?: string }).message ?? "";
					const words = wordCount(message);
					seenPlain();
					// A lesson opens on the case: dates, countdowns and step lists belong to Today and the course page.
					// The course map (course_map's figure) is where structure and dates are shown when they need orienting: never held for them.
					if (openerTurn && !logisticsHeld && bounces < MAX_BOUNCES_PER_TURN && !message.includes(COURSE_MAP_MARK) && matchesLogistics(message)) {
						logisticsHeld = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, ["Not shown: a lesson opens on the case, not on dates; the dates are on the course page. Send the opening again without any deadline, countdown, table or step list, starting from the concrete case."]);
					}
					// Why the time exists (a missed item, a catch-up block, a day) is a scheduling fact, never the opening (ENG-10).
					if (openerTurn && !calendarHeld && bounces < MAX_BOUNCES_PER_TURN && matchesCalendarFrame(message)) {
						calendarHeld = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, ["Not shown: a lesson opens on the subject, not on the calendar. That something was missed, that this is a catch-up, or which day it was is why the time exists, not what they came to hear. Send the opening again starting from the concrete case, with no word about missing, catching up or days."]);
					}
					// A lead-in to something that is not there ("Before I show you the mechanism:") hangs on the lesson's first turn (ENG-01).
					// A plain question may end the message: the learner just answers in the chat. Its own cap, like the other holds.
					if (opts.teacher && opening && !openingEndHeld && endsWithLeadIn(message)) {
						openingEndHeld = true;
						heldPending = true;
						return holdDraft(tool.name, ["Not shown: this is the lesson's first turn, and it ends on a colon that points at something that is not there. End it on the thing itself (a sentence, a question, or what they can look at or try), not on a lead-in."]);
					}
					// Probing is invisible (docs 10.5): a message that tells the learner they are being checked, or quotes a claim back, is held once.
					if (!probeTalkHeld && bounces < MAX_BOUNCES_PER_TURN && matchesProbeTalk(message)) {
						probeTalkHeld = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, ["Not shown: this message talks about checking, proving or testing the learner, or quotes what they said they know. Nothing in a lesson says they are being probed. Send it again about the case in front of them (the example, the code, the lab), without any claim about them."]);
					}
					// The card already shows the answer: the prose must not say it again.
					if (answered?.card && dupHolds < MAX_BOUNCES_PER_TURN && restatesCard(message, answered.card)) {
						dupHolds++;
						heldPending = true;
						bounces++;
						// A prediction is settled by its reveal, so a first ask on one is not held back to a hint: only the card's own words are.
						return holdDraft(tool.name, [firstAsk && !answered.predict
							? "Not shown: this is the learner's FIRST ask for the answer, and this message gives it. A first ask gets a hint or a smaller step toward the answer (one idea, not the solution), then you ask one smaller question. Only their second ask gets the worked answer."
							: answered.asked || answered.predict
							? "Not shown: the learner's card already shows the answer, and this message says it again. Send only what the card does not: where their attempt went right or wrong, in their terms, in a sentence or two. Do not restate the answer or its explanation."
							: "Not shown: this message gives the whole answer, and the learner has not asked for it. Unless their attempt was fully right, say what was right and what was missing, then a hint or a smaller step toward it. Keep the solution back."]);
					}
					// Nothing may be attributed to the learner that is not in the conversation.
					const invented = !inventedHeld && bounces < MAX_BOUNCES_PER_TURN ? inventedHistory(message, said) : null;
					if (invented) {
						inventedHeld = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, [`Not shown: this message says the learner said or got "${invented}", and nothing like it is in the conversation. Say only what they actually wrote; drop the claim about earlier.`]);
					}
					// A reply to the learner past the hard maximum is held back once, before they see it: the model shortens it
					// (or, when this is the full worked answer owed after a second ask, sends it again as it is). If no rewrite
					// comes in this run, the run's end delivers this draft as it is (deliverHeldDrafts): never less than the answer.
					if (exempt && !held && bounces < MAX_BOUNCES_PER_TURN && total + words > ANSWER_TURN_MAX_WORDS) {
						held = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, [`Not shown yet: this reply is ${total + words} words, and the question you add still counts. A reply is 150 words at most (feedback 40 to 100). Cut it: drop every sentence whose removal leaves the one idea, one example and one question intact, and state each fact once. Send it again shorter, with any question after it in the same reply. Only if this is the full worked answer the learner asked for twice, send it again as it is (200 words at most).`]);
					}
					// No token or phrasing is required of a verdict. Two things are refused, once each: grading an answer that was never
					// given (the learner asked, passed or said they don't know, so what the check is waiting for is still open), and a
					// second verdict in the same turn (one already reached them, in text this turn).
					if (!openHeld && bounces < MAX_BOUNCES_PER_TURN && answered && opensWithVerdict(message) && (!answered.attempt || verdictSent)) {
						openHeld = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, [!answered.attempt
							? "Not shown: they have not given an answer to grade (they asked, passed or said they do not know), so this message grades something that is not there. Say what you mean without calling their answer right or wrong."
							: "Not shown: their answer already got its verdict earlier in this turn, and this message grades it again. Send only what is new, without a second verdict."]);
					}
					// One ask per turn: a question card is already in front of them, so a prose question after it would be a second.
					if (opts.teacher && posed > 0 && !postHeld && bounces < MAX_BOUNCES_PER_TURN && endsWithQuestion(message)) {
						postHeld = true;
						heldPending = true;
						bounces++;
						return holdDraft(tool.name, ["Not shown: the question card above is this turn's one ask. Send this again without its closing question, or not at all."]);
					}
					const result = await execute(...args);
					proseSent = true;
					heldPending = false;
					askedInProse = asksInTail(message);
					if (opensWithVerdict(message)) verdictSent = true;
					if (exempt && words < SECTION_MIN_WORDS) {
						exempt = false;
						return result;
					}
					exempt = false;
					total += words;
					if (total > maxWords && !longReminded) {
						longReminded = true;
						return { ...result, content: [...result.content, { type: "text" as const, text: `The learner has this, but this section is ${total} words and a turn is about 80 to 150 words (the first message at most 250), one idea and one activity. Next time cut it: keep the one idea that matters and carry on from their answer. Do not resend it.` }] };
					}
					return result;
				},
			};
		},
		/** Wrap a question tool: bounce it once when the section it ends is under 30 words. */
		wrapQuestion<T extends AgentTool<any>>(tool: T): T {
			const execute = tool.execute;
			return {
				...tool,
				execute: async (...args: Parameters<typeof execute>) => {
					const q = asText((args[1] as { question?: unknown } | undefined)?.question);
					seenPlain();
					// One question card per reply (the teaching core): a second is dropped, never shown, and the run ends on the first.
					if (opts.teacher && posed > 0) return droppedQuestionResult(tool.name);
					// The same ask is never both text and a card: a message that already ended on a question is the turn's ask, so this card is dropped (the run ends on the text).
					if (opts.teacher && askedInProse) return droppedQuestionResult(tool.name, "Not asked: your message already ends on a question, and that is this turn's one ask; a card would put a second (or the same) one in front of them. The card is dropped and this turn ends with your text. A bet or a check you will judge belongs in a later turn, after the teaching.");
					// The lesson's first turn draws them in; graded questions, predictions included, start once they have replied (the
					// user, 10 Nov: "I want to be engaged first before you dump a question in front of my face"). Own cap, never starved.
					if (opts.teacher && opening && GRADED_TOOLS.includes(tool.name) && openingAsks < MAX_BOUNCES_PER_TURN) {
						openingAsks++;
						return invalidInputResult(tool.name, [`Not asked: this is the lesson's first turn, and it asks nothing graded, predictions included; questions start once they have replied. ${proseSent ? "Your text was shown: if it does not already end on something to look at, picture or try, send one short line that does, said as an instruction; then end the turn." : "Send the opening with send_to_user, ending on something to look at, picture or try, said as an instruction; then end the turn."}`]);
					}
					// A background lookup failed while the learner still holds your earlier invitation or question: that ask stands, a new one is a second thing to answer.
					if (opts.teacher && turnState.resultTurn?.failed && failedResultAsks < 1) {
						failedResultAsks++;
						return invalidInputResult(tool.name, [`Not asked: the lookup failed, and they still have your earlier ${turnState.resultTurn.shown.length ? "message and its ask" : "question"} open. A new question now would be a second thing to answer. ${proseSent ? "Your text was shown: end the turn." : "Say in one sentence what could not be found and what you can do without it (send_to_user), then end the turn."}`]);
					}
					// Their level comes from a production question in the lesson, never a self-rating.
					if (tool.name === "ask_user_question" && !gradedBefore && !selfRatingHeld && bounces < MAX_BOUNCES_PER_TURN && matchesSelfRating(q)) {
						selfRatingHeld = true;
						bounces++;
						return invalidInputResult(tool.name, [`Not asked: find their level from a question in the lesson, never a self-rating. ${shown("ask a production question on the topic (predict, trace or explain) instead")}`]);
					}
					if (q && !multiHeld && bounces < MAX_BOUNCES_PER_TURN && (q.match(/\?/g) ?? []).length > 1) {
						multiHeld = true;
						bounces++;
						return invalidInputResult(tool.name, [`Not asked: this holds more than one question. ${shown("ask exactly one thing, the one that matters most now, and keep the rest for later turns")}`]);
					}
					if (q && answered?.question && !reaskHeld && reasksQuestion(q, answered.question)) {
						reaskHeld = true;
						bounces++;
						return invalidInputResult(tool.name, [`Not asked: this is the question they just answered. ${shown("ask a smaller question aimed at the exact gap in their answer, or a new one on the next step, never the same thing again")}`]);
					}
					// A question already asked earlier in the session (answered or passed over) is never asked again in the same words.
					if (q && !repeatHeld && askedBefore.some((p) => p !== answered?.question && reasksQuestion(q, p))) {
						repeatHeld = true;
						bounces++;
						return invalidInputResult(tool.name, [`Not asked: they were already asked this earlier in the session. ${shown("ask it from a new angle (other numbers, another case) or ask about the next step, never the same question again")}`]);
					}
					if (total > 0 && total < SECTION_MIN_WORDS && !bounced && bounces < MAX_BOUNCES_PER_TURN) {
						bounced = true;
						bounces++;
						const n = total;
						total = 0;
						return invalidInputResult(tool.name, [`The section you just sent is ${n} words and a teaching turn gives the learner at least one real step. The learner has it. Before asking, call send_to_user with the missing step: the reason, or a worked example with real numbers; do not repeat what they have and do not pad. ${alreadyShown("the missing step")} If that text was feedback, a repair, a tie-together or a wrap-up, send the same question again unchanged.`]);
					}
					posed++;
					const result = await execute(...args);
					if (result.isError) posed--;
					return result;
				},
			} as T;
		},
	};
}

const QUICK_MAX_WORDS = 120; // a short question's answer (purposes/ask.md: 40 to 120 words)

/** The learner's newest typed message in the conversation, or "". */
function lastLearnerText(history: readonly unknown[]): string {
	for (let i = history.length - 1; i >= 0; i--) {
		const m = history[i] as Msg;
		if (m.role === "user") return blocks(m).map((b) => b.text ?? "").join(" ").trim();
	}
	return "";
}

/** A lesson is under way: a lesson plan was laid out in this conversation (its sections set their own length). */
export function lessonUnderway(history: readonly unknown[]): boolean {
	return (history as Msg[]).some((m) => m.role === "assistant" && blocks(m).some((b) => b.type === "toolCall" && b.name === "plan_init"));
}

/** A short question: a dozen words or fewer, ending in "?". The asker wants the answer, not a lesson around it. */
export function isShortQuestion(text: string): boolean {
	const t = text.trim();
	return /\?[\s"')\]]*$/.test(t) && wordCount(t) <= 12;
}

/** Two messages that say the same thing (most of their content words shared, either way round). */
export function nearDuplicate(a: string, b: string): boolean {
	const x = new Set(tokens(a)), y = new Set(tokens(b));
	if (x.size < 6 || y.size < 6) return a.trim() === b.trim();
	const both = [...x].filter((t) => y.has(t)).length;
	return both / (x.size + y.size - both) >= 0.7;
}

/**
 * The run is ending: a held draft whose rewrite never came is delivered as it was (F-F-02, 9 Nov: a 167-word answer was
 * held, the model asked a question instead, and the learner saw only the question card). A guard may ask for a better
 * version but never leaves the learner with less than the answer, and a later question never stands in for it. Every hold
 * path marks its result `details.held`; any send_to_user delivered after a hold is its rewrite and settles it. The held
 * result is turned into the ordinary delivered one in place (the record, the view and the next turn's context all see the
 * message as shown). When a question call followed, a closing question line is left to the card, never shown twice.
 * Mutates `messages` (the run's own new messages); returns how many drafts it delivered. No model call.
 */
/** The text without its closing question (the last line's trailing sentences that end in "?"). */
export function withoutClosingQuestion(text: string): string {
	const lines = text.trim().split(/\n/);
	while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
	const sentences = (lines.pop() ?? "").split(/(?<=[.!?:])\s+/);
	while (sentences.length && /\?[\s*_"')\]]*$/.test(sentences[sentences.length - 1]!.trim())) sentences.pop();
	return [...lines, sentences.join(" ")].join("\n").trim();
}

/** Plain final text the guards held (message.heldPlain) whose resend never came: shown after all, never less than the answer (F-F-02). */
export function restoreHeldPlain(messages: readonly unknown[]): number {
	let n = 0;
	let resent = false;
	for (const raw of [...messages].reverse()) {
		const m = raw as Msg & { heldPlain?: boolean; isError?: boolean };
		if (m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && !m.isError) resent = true;
		if (m.role === "assistant" && m.heldPlain === true && !resent) { m.heldPlain = false; n++; }
	}
	return n;
}

export function deliverHeldDrafts(messages: readonly unknown[]): number {
	type Result = Msg & { isError?: boolean; details?: Record<string, unknown> | null; content?: unknown };
	const calls = new Map<string, { block: Block; seq: number }>();
	let lastQuestion = -1; // the position of the run's last question call
	let seq = 0;
	let pending: Array<{ result: Result; call: Block; seq: number }> = [];
	for (const raw of messages) {
		const m = raw as Result;
		if (m.role === "assistant") {
			for (const b of blocks(m)) {
				if (b.type !== "toolCall" || !b.id) continue;
				calls.set(b.id, { block: b, seq: ++seq });
				if (QUESTION_RESULT_TOOLS.includes(b.name ?? "")) lastQuestion = seq;
			}
		} else if (m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL) {
			const call = calls.get(m.toolCallId ?? "");
			if (!m.isError) pending = []; // a delivered message after a hold is its rewrite
			else if (m.details?.held === true && call) pending.push({ result: m, call: call.block, seq: call.seq });
		}
	}
	const shown: string[] = [];
	for (const p of [...pending].reverse()) {
		const args = (p.call.arguments ?? {}) as { message?: unknown };
		let text = typeof args.message === "string" ? args.message.trim() : "";
		if (lastQuestion > p.seq) text = withoutClosingQuestion(text);
		if (!text || shown.some((s) => nearDuplicate(s, text))) continue;
		shown.push(text);
		args.message = text;
		p.result.isError = false;
		p.result.content = [{ type: "text", text: SEND_TO_USER_ACK }];
		p.result.details = { ...(p.result.details ?? {}), deliveredAsHeld: true };
	}
	return shown.length;
}

/**
 * The delivery guard every send_to_user goes through, in every chat kind (the section guard adds the lesson rules inside it):
 *  - Said once: a message that repeats one the learner already got this turn (the same or a reworded copy) is not shown
 *    again (F-C-04, F-C-12). Only delivered messages count; a held draft and its resend are one message.
 *  - A short question gets a short answer: outside a lesson, a reply to a short question over 120 words is held once.
 */
export function createDeliveryGuard(history: readonly unknown[], opts: { quickBudget: boolean; otherOpenings?: readonly string[]; purpose?: string; noQuizzes?: boolean; /** The run's live messages (history plus this turn's), so the course check can see whether anything happened since its last message. */ live?: () => readonly unknown[] }) {
	const recentOpeners = [...ownOpenings(history), ...(opts.otherOpenings ?? [])].map(openerKey).filter(Boolean);
	let openerHeld = false;
	let askHeld = false;
	let slipHeld = false;
	let noQuizHeld = false;
	let endTalkHeld = false;
	let againHeld = 0; // the course check's "a second message with nothing between" refusals this turn (capped: never a loop)
	let sentAt: number | undefined; // live length right after the last message delivered this turn
	const learnerNow = lastLearnerText(history);
	// A job's result arriving while the learner is silent: what they were already shown is "delivered" too, so the result
	// turn cannot say it again in other words (the three-asks turn, 10 Nov).
	const delivered: string[] = [...(lessonTurnState(history).resultTurn?.shown ?? [])];
	let deliveredWords = 0;
	const quick = opts.quickBudget && isShortQuestion(lastLearnerText(history));
	let quickHeld = false;
	/** The holds every learner-visible message meets, whether it comes through send_to_user or as the turn's plain final text:
	 *  the note for the first one tripped (each fires once per turn), or null. */
	function verdict(message: string): string | null {
		const words = wordCount(message);
		if (!openerHeld && words >= OPENER_MIN_WORDS && !/^\s*(```|[-*\u2022]\s|\d+[.)]\s)/.test(message)) {
			const key = openerKey(message);
			if (key && recentOpeners.some((r) => sameOpener(key, r))) {
				openerHeld = true;
				return `Not shown: it opens like a recent message ("${key}"). Open differently: start from what this turn is about.`;
			}
		}
		// The course check ends only when probe_next says stop: no message says it is on its last stretch or wrapping up.
		if (!endTalkHeld && opts.purpose === "course-probe" && matchesCheckEndTalk(message)) {
			endTalkHeld = true;
			return "Not shown: it says the check is ending (last stretch, wrapping up, one last, nearly done). Only probe_next's stop ends it, and nothing says how much is left. Send it again without that, about the next question itself.";
		}
		if (!slipHeld && dictationCorrection(message, learnerNow)) {
			slipHeld = true;
			return "Not shown: it corrects how their dictation spelled a word. Read it as the word they meant and never mention the slip.";
		}
		// "Stop quizzing me" covers prose: to this learner a "what do you think...?" is a quiz. Their own question (inside their
		// quoted words) is not a question to them, and a mock exam is questions.
		if (!noQuizHeld && opts.noQuizzes && opts.purpose !== "mock-exam" && questionSentences(message) >= 1) {
			noQuizHeld = true;
			return "Not shown: they asked for no questions: tell it instead.";
		}
		if (!askHeld && opts.purpose !== "mock-exam" && questionSentences(message) > 1) {
			askHeld = true;
			return "Not shown: more than one question. One ask per turn; a teaser question about what comes next counts. Keep the one you want answered.";
		}
		if (quick && !quickHeld && deliveredWords + words > QUICK_MAX_WORDS) {
			quickHeld = true;
			return `Not shown yet: they asked a short question, so they want a short answer, and this is ${deliveredWords + words} words. The answer in the first sentence, the reason in a line or two, ${QUICK_MAX_WORDS} words at most; leave out code, formal laws and history they did not ask for. Send it again shorter.`;
		}
		return null;
	}
	return {
		/** The turn's plain final text (no send_to_user): the note if it must be held and resent through send_to_user, else null. */
		checkPlain(text: string): string | null {
			if (!text.trim()) return null;
			if (delivered.some((d) => nearDuplicate(text, d))) return null;
			const note = verdict(text);
			if (!note) { delivered.push(text); deliveredWords += wordCount(text); }
			return note;
		},
		wrapSend(tool: typeof sendToUserTool): typeof sendToUserTool {
			const execute = tool.execute;
			return {
				...tool,
				execute: async (...args: Parameters<typeof execute>) => {
					const message = (args[1] as { message?: string }).message ?? "";
					if (delivered.some((d) => nearDuplicate(message, d))) {
						return invalidInputResult(tool.name, ["Already shown: the learner has this message from earlier in this turn. Do not send it again in any wording; go on with the next step, or end the turn."]);
					}
					// The course check says one thing at a time: a second message with nothing done since the first (no question, no
					// probe_next, no conclusion) only repeats it ("Say go", "I'm waiting on your go", 13 Nov).
					if (opts.purpose === "course-probe" && opts.live && sentAt !== undefined && againHeld < MAX_BOUNCES_PER_TURN) {
						const since = opts.live().slice(sentAt) as Msg[];
						const acted = since.some((m) => m.role === "assistant" && blocks(m).some((b) => b.type === "toolCall" && b.name !== SEND_TO_USER_TOOL));
						if (!acted) {
							againHeld++;
							return invalidInputResult(tool.name, ["Not shown: they already have this turn's message, and nothing happened since. Say a thing once: ask the next question, conclude, or end the turn."]);
						}
					}
					const note = verdict(message);
					if (note) return holdDraft(tool.name, [note]);
					const result = await execute(...args);
					if (!result.isError) { delivered.push(message); deliveredWords += wordCount(message); if (opts.live) sentAt = opts.live().length; }
					return result;
				},
			};
		},
	};
}

/** send_to_user wrapped with the section guard (see createSectionGuard). */
export function withSectionLength(tool: typeof sendToUserTool, history: readonly unknown[]): typeof sendToUserTool {
	return createSectionGuard(history).wrapSend(tool);
}

/** Replies shorter than this are exempt from the repeat-opener guard. */
const OPENER_MIN_WORDS = 12;

/** How many question sentences a message asks the learner: "?" ending a sentence, outside code fences, inline code and quoted words. */
export function questionSentences(message: string): number {
	const plain = message
		.replace(/```[\s\S]*?(```|$)/g, " ")
		.replace(/`[^`\n]*`/g, " ")
		.replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d|\u2018[^\u2019\n]*\u2019/g, " ");
	return (plain.match(/\?(?=[\s*_)\]]|$)/g) ?? []).length;
}

/** Does the message's closing line put a question to them: a "?" in its last two sentences ("...which would produce /map? Rough guesses are fine.")?
 *  A card after such a message repeats its ask (12 Nov: the card was not dropped because the question was not the last sentence). */
export function asksInTail(message: string): boolean {
	const last = message.trim().split(/\n+/).pop() ?? "";
	return last.split(/(?<=[.!?])\s+/).filter(Boolean).slice(-2).some((x) => /\?[\s*_"')\]]*$/.test(x.trim()));
}

/** Does the message end on a question to the learner (its last line ends in "?")? */
export function endsWithQuestion(message: string): boolean {
	const last = message.trim().split(/\n+/).pop() ?? "";
	return /\?[\s*_"')\]]*$/.test(last.trim());
}

/**
 * One ask per turn for the agents that have no section guard (the prober outside a lesson, the companion): a prose message
 * may end on a question (it is the turn's ask), and a question card that follows such a message is dropped, never shown,
 * so the same question is not on the screen twice (the run ends on the text, teacher-agent.ts makeQuestionStopper).
 */
export function createProseAskGuard() {
	let askedInProse = false;
	return {
		wrapSend(tool: typeof sendToUserTool): typeof sendToUserTool {
			const execute = tool.execute;
			return {
				...tool,
				execute: async (...args: Parameters<typeof execute>) => {
					const message = (args[1] as { message?: string }).message ?? "";
					const r = await execute(...args);
					if (!(r as { isError?: boolean }).isError && asksInTail(message)) askedInProse = true;
					return r;
				},
			};
		},
		wrapQuestion<T extends AgentTool<any>>(tool: T): T {
			const execute = tool.execute;
			return {
				...tool,
				execute: async (...args: Parameters<typeof execute>) => {
					if (askedInProse) return droppedQuestionResult(tool.name, "Not asked: your message already ends on a question, and that is this turn's one ask; the card would put the same question in front of them twice. The card is dropped and this turn ends with your text.") as never;
					return execute(...args);
				},
			} as T;
		},
	};
}

/** Claude's documented verbatim mid-turn output channel. Availability is
 * model-gated at the shared conversation-agent construction boundary;
 * the native call remains in history, and the view renders its message. */
/**
 * What a delivered message returns to the model (opening policy item 10). The loop calls the model once more after a tool result,
 * and "Message received for display." drew a closing line ("I'm waiting for your guess") that was never meant for them: the result
 * says the turn can end on it, with nothing more written.
 */
export const SEND_TO_USER_ACK = "Shown to them. If nothing else is needed this turn, stop now and write nothing more: text after it is never shown.";

export const sendToUserTool: AgentTool<typeof sendToUserInput> = {
	name: SEND_TO_USER_TOOL,
	label: SEND_TO_USER_TOOL,
	description:
		"## REQUIRED OUTPUT CHANNEL — ALWAYS USE `send_to_user`\n\n" +
		"**ALL learner-facing messages MUST be sent using `send_to_user`.** This includes explanations, teaching, " +
		"feedback, corrections, hints, introductions, progress messages, and final responses. " +
		"There is no exception for short messages or the end of a turn.\n\n" +
		"Ordinary response text may be converted into summarized thinking instead of reaching the learner. " +
		"**Never rely on ordinary response text to communicate with the learner. Thinking is not delivery.**\n\n" +
		"Put the complete message in `message`. Markdown and LaTeX are supported. " +
		"Do not duplicate it in ordinary response text.\n\n" +
		"Question content belongs only in the appropriate question tool, once: never write the question in a " +
		"`send_to_user` message and then ask it again with the tool. Teaching or commentary that is not itself the " +
		"question goes through `send_to_user` before calling that tool.\n\n" +
		"This tool does not pause or end your turn. Continue with other tools when needed. " +
		"After delivering your final message, end the turn without additional ordinary response text.",
	parameters: sendToUserInput,
	executionMode: "sequential",
	execute: serverExecute(SEND_TO_USER_TOOL, sendToUserInput, () => SEND_TO_USER_ACK),
};
