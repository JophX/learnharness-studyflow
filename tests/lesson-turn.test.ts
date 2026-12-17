/**
 * ENG run 1 (10 Nov 2026, docs/ui-findings/ENG-run1.md): where the teacher's doctrine did not hold, and why.
 * - ENG-01/10: the first turn of a lesson bound mid-conversation asked a graded question (a predict) and ended on a dangling
 *   "Before I show you the mechanism:"; the opener said "You missed Wednesday's Shaders block". The guard's own first-message
 *   test looked for "no assistant message at all", which a bound lesson never has, so none of its opener rules ran.
 * - ENG-06: "idk, I'm lost" was judged as a wrong attempt, and the reply held two new checks, the first the missed question
 *   reworded: the re-ask rule shared a two-bounce budget that other holds had already spent, and nothing kept a reply to one card.
 * - ENG-04: ten questions on a visual pipeline, none with a picture: explain had no figure, and nothing said when to draw.
 * - A turn that showed nothing left its reply nudge in the record, and the next turn answered it again on top of the new message.
 * These guard the state reading (core/lesson-turn.ts), the rules that use it, and the signals behind them.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { isAskText, isDontKnowText } from "../src/core/answer-request.ts";
import { withTypedDontKnow } from "../src/core/input-events.ts";
import { lessonTurnNote, lessonTurnState, questionHasPicture } from "../src/core/lesson-turn.ts";
import { matchesCalendarFrame } from "../src/core/lesson-logistics.ts";
import { newReplyNudgeMarker, newUserMessage, SEND_TO_USER_TOOL, toLlmMessages } from "../src/core/native-messages.ts";
import { createSectionGuard, endsWithLeadIn, isDroppedQuestion, sendToUserTool } from "../src/agent/tools/send-to-user.ts";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { explainInputProblems, type QuestionAnswerData } from "../src/core/question-core.ts";
import { parseExplainInput } from "../src/core/tool-parts.ts";
import { catchUpStartText } from "../src/core/catch-up.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { legacyFolderEntryMessages } from "./fixtures/legacy-folder-entry.ts";

const start = (id = "steer_probe_c1") => ({ id, role: "custom", customType: "probe-handoff", content: "Begin now.", display: true, details: { chatId: "c1", start: "lesson" }, timestamp: 3 });
const said = (text: string, id = "s0") => ({ role: "assistant", content: [{ type: "toolCall", id, name: SEND_TO_USER_TOOL, arguments: { message: text } }] });
const shown = (id = "s0", isError = false) => ({ role: "toolResult", toolCallId: id, toolName: SEND_TO_USER_TOOL, content: [{ type: "text", text: "ok" }], isError });
const asked = (id: string, name: string, args: Record<string, unknown>) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const answer = (id: string, name: string, details: Record<string, unknown>, text = "{}") => ({ role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], details, isError: false });
/** A companion conversation that became a lesson: the learner's words, the companion's reply, the entry pair, the app's start marker. */
const bound = () => [newUserMessage("i have not done anything in CG"), said("You're not far behind yet."), shown(), newUserMessage("lets start a session right now, from the start"), start()];

const question = (name = "explain") => ({ name, execute: async () => ({ content: [{ type: "text", text: "Question posed" }], details: null }) }) as never;
const call = async (tool: unknown, args: Record<string, unknown> = { question: "What must cross to the GPU?" }) =>
	(await (tool as { execute: (...a: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean; details?: unknown }> }).execute("q", args)) ;
const send = async (tool: typeof sendToUserTool, message: string) => tool.execute("s", { message } as never, undefined as never, undefined as never) as Promise<{ isError?: boolean; details?: { held?: boolean }; content: { text: string }[] }>;

describe("a typed \"I don't know\" is the same signal as the button", () => {
	it("recognises a don't-know reply, and a hedge with a guess in it stays an attempt", () => {
		for (const t of ["idk", "idk, I'm lost", "I don't know", "i dont know", "no idea", "I'm lost", "lost", "not sure", "Honestly no idea, sorry", "vet inte", "jag vet inte", "ingen aning"]) assert.ok(isDontKnowText(t), t);
		for (const t of ["not sure, 24?", "I don't know, maybe the VBO", "the VBO", "sorry", "", "I'm confused about why the stride is 24", "ok"]) assert.ok(!isDontKnowText(t), t);
		assert.ok(isAskText("idk"), "it counts as an ask, like the button");
	});
	it("a free-text answer that only says so is recorded as dontKnow, their words kept; nothing else changes", () => {
		const base = { kind: "explain", questionText: "Why?", dontKnow: false, answers: [], answeredAt: "2026-11-10T10:00:00Z" } as QuestionAnswerData;
		assert.deepEqual(withTypedDontKnow({ ...base, text: "idk, I'm lost" }), { ...base, text: "idk, I'm lost", dontKnow: true });
		assert.equal(withTypedDontKnow({ ...base, text: "because the GPU has its own memory" }).dontKnow, false);
		assert.equal(withTypedDontKnow({ ...base, kind: "quiz", text: "idk" }).dontKnow, false, "a choice has its own button");
		assert.equal(withTypedDontKnow({ ...base, text: "idk", dismissed: true }).dontKnow, false);
	});
});

describe("the lesson's state at the start of a turn", () => {
	it("a lesson bound mid-conversation opens on its first turn, started by the app", () => {
		assert.deepEqual(lessonTurnState(bound()), { opening: true, appStarted: true, questions: 0, pictures: 0 });
	});
	it("a held message the learner never saw does not end the opening; a delivered one does", () => {
		assert.equal(lessonTurnState([...bound(), said("Before I show you:", "s1"), shown("s1", true)]).opening, true);
		assert.equal(lessonTurnState([...bound(), said("Three corners.", "s1"), shown("s1")]).opening, false);
	});
	it("a session the learner started by typing is not app-started, and the catch-up wrap-up nudge is not a start", () => {
		assert.equal(lessonTurnState([...legacyFolderEntryMessages("CG"), newUserMessage("quiz me on shaders")]).appStarted, false);
		const wrap = { ...start("steer_wrapup_c1") };
		const s = lessonTurnState([...bound(), said("A section.", "s1"), shown("s1"), wrap]);
		assert.equal(s.opening, false, "the lesson is under way; the wrap-up is not a new opening");
	});
	it("reads the last reply as a signal: the button, a typed don't-know, right and wrong", () => {
		const q = asked("q1", "explain", { type: "check", question: "Why?", correctAnswer: "x" });
		assert.equal(lessonTurnState([...bound(), said("A."), shown(), q, answer("q1", "explain", { dontKnow: true, text: "idk" })]).lastReply, "dontKnow");
		assert.equal(lessonTurnState([...bound(), said("A."), shown(), newUserMessage("idk, I'm lost")]).lastReply, "dontKnow");
		const quiz = asked("q2", "quiz", { type: "check", question: "Which?", options: [{ label: "a" }, { label: "b" }], correctAnswer: "a" });
		assert.equal(lessonTurnState([...bound(), said("A."), shown(), quiz, answer("q2", "quiz", { dontKnow: false, correct: true })]).lastReply, "right");
		assert.equal(lessonTurnState([...bound(), said("A."), shown(), quiz, answer("q2", "quiz", { dontKnow: false, correct: false })]).lastReply, "wrong");
	});
	it("counts the lesson's graded questions and the pictures among them", () => {
		assert.ok(questionHasPicture({ figure: "<svg viewBox=\"0 0 10 10\"></svg>" }));
		assert.ok(questionHasPicture({ details: "```mermaid\ngraph LR; A-->B\n```" }));
		assert.ok(questionHasPicture({ options: [{ label: "a", figure: "<svg></svg>" }] }));
		assert.ok(!questionHasPicture({ question: "Why can't the GPU read the array?" }));
		const msgs = [...bound(), said("A."), shown(),
			asked("q1", "explain", { question: "One?" }), answer("q1", "explain", { text: "x" }),
			asked("q2", "quiz", { question: "Two?", figure: "<svg></svg>" }), answer("q2", "quiz", { correct: true })];
		assert.deepEqual([lessonTurnState(msgs).questions, lessonTurnState(msgs).pictures], [2, 1]);
	});
});

describe("the teacher's \"This turn\" note says the state where the decision is made", () => {
	it("on the opening: no question, the subject not the calendar, end on an invitation", () => {
		const note = lessonTurnNote(lessonTurnState(bound()))!;
		assert.match(note, /^# This turn/);
		assert.match(note, /opens the lesson/);
		assert.match(note, /No graded question this turn, predictions included/);
		assert.match(note, /never from the calendar/);
	});
	it("after an \"I don't know\": the missing piece, a smaller step, never the same question reworded", () => {
		assert.match(lessonTurnNote({ opening: false, appStarted: false, questions: 1, pictures: 0, lastReply: "dontKnow" })!, /never that question in other words/);
	});
	it("names text-only questions once there are two, and says nothing when nothing applies", () => {
		assert.match(lessonTurnNote({ opening: false, appStarted: false, questions: 2, pictures: 0 })!, /none with a picture/);
		assert.equal(lessonTurnNote({ opening: false, appStarted: false, questions: 2, pictures: 1, lastReply: "right" }), undefined);
	});
	it("rides at the end of the teacher's context; the lesson's turn lines only in a lesson", () => {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const lesson = createTeacherAgent(undefined, { engine, lessonSession: true, messages: bound() as never, sessionContext: "# Context" }) as unknown as { state: { systemPrompt: string } };
		assert.match(lesson.state.systemPrompt, /# Context\n\n---\n\n# This turn\nState:\n- Step: .+\n- Uses: .+\n- Bring back: .+\n- Room to explore: \w+\n- Load: \w+\n- Help starts at: [a-z ]+\n- Ear: \w+\n- Seen this session: .+\n(?:- Questions asked this session: \d+\n)?This turn opens the lesson/);
		const loose = createTeacherAgent(undefined, { engine, messages: bound() as never }) as unknown as { state: { systemPrompt: string } };
		// Every agent that teaches knows the learner through the State block; only a lesson gets the lesson's turn lines.
		assert.match(loose.state.systemPrompt, /# This turn\nState:\n- Step: /);
		assert.doesNotMatch(loose.state.systemPrompt, /This turn opens the lesson/);
	});
});

describe("the guard enforces the objective rules on that state", () => {
	it("the lesson's first turn asks nothing graded, predictions included; a logistics question may still be asked", async () => {
		const g = createSectionGuard(bound(), { teacher: true });
		const r = await call(g.wrapQuestion(question("explain")), { type: "predict", question: "What must the program tell the GPU?" });
		assert.equal(r.isError, true);
		assert.match(r.content[0]!.text, /lesson's first turn/);
		assert.equal((await call(createSectionGuard(bound(), { teacher: true }).wrapQuestion(question("ask_user_question")))).isError, undefined);
		assert.equal((await call(createSectionGuard(bound(), {}).wrapQuestion(question("explain")))).isError, undefined, "the prober's flow is its own");
	});
	it("the first turn's message may not hang on a colon, but may end on a plain question", async () => {
		assert.ok(endsWithLeadIn("Before I show you the mechanism:"));
		assert.ok(!endsWithLeadIn("Look at the three corners."));
		const r = await send(createSectionGuard(bound(), { teacher: true }).wrapSend(sendToUserTool), "Your three corners are floats in CPU memory. Before I show you the mechanism:");
		assert.equal(r.details?.held, true);
		assert.match(r.content[0]!.text, /first turn/);
		for (const end of ["What do you think?", "Picture them crossing to the GPU."]) {
			const ok = await send(createSectionGuard(bound(), { teacher: true }).wrapSend(sendToUserTool), `Your three corners are floats in CPU memory. ${end}`);
			assert.notEqual(ok.isError, true, end);
			assert.notEqual(ok.details?.held, true, end);
		}
	});
	it("a bound lesson's opener is held when it frames the calendar, as a fresh one already was for dates", async () => {
		const r = await send(createSectionGuard(bound(), { teacher: true }).wrapSend(sendToUserTool), "You missed Wednesday's Shaders block, so here is the spine of it. The GPU runs two small programs.");
		assert.equal(r.details?.held, true);
		assert.match(r.content[0]!.text, /not on the calendar/);
		for (const t of ["You missed Wednesday's Shaders block.", "Let's catch up on shaders.", "The Monday's lab block covered it.", "Since you missed the lecture, here it is."]) assert.ok(matchesCalendarFrame(t), t);
		for (const t of ["Last week you built the triangle.", "The consumer has to catch up with the producer.", "The read missed in L1, so the cache block is fetched.", "Every cache miss costs 100 cycles."]) assert.ok(!matchesCalendarFrame(t), t);
	});
	it("one question card per reply: a second is dropped (the run ends on the first); a refused first does not count", async () => {
		const g = createSectionGuard([newUserMessage("go on")], { teacher: true });
		const q = g.wrapQuestion(question("quiz"));
		assert.equal((await call(q, { question: "First?" })).isError, undefined);
		const second = await call(q, { question: "Second, about something else?" });
		assert.equal(second.isError, true);
		assert.ok(isDroppedQuestion(second));
		const failing = { name: "quiz", execute: async () => ({ content: [{ type: "text", text: "bad nodeId" }], isError: true, details: null }) } as never;
		const g2 = createSectionGuard([newUserMessage("go on")], { teacher: true });
		await call(g2.wrapQuestion(failing));
		assert.equal((await call(g2.wrapQuestion(question("quiz")), { question: "Fixed?" })).isError, undefined);
	});
	it("the run really ends on the first card: no model call is spent on the dropped one", async () => {
		const faux = createFauxCore({ provider: "anthropic", models: [{ id: "claude-opus-5-5" }] });
		const ask = (id: string, q: string) => ({ type: "toolCall" as const, id, name: "ask_user_question", arguments: { question: q } });
		faux.setResponses([
			fauxAssistantMessage([{ type: "toolCall", id: "s1", name: SEND_TO_USER_TOOL, arguments: { message: `The GPU has its own memory, so the corners are copied across first. ${"w ".repeat(40)}` } }, ask("q1", "Which part did you already read?"), ask("q2", "And which part was hardest?")], { stopReason: "toolUse" }),
			fauxAssistantMessage("should never be called"),
		]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const history = [...bound(), said("Three corners in your array.", "s0"), shown("s0"), newUserMessage("ok")];
		const agent = createTeacherAgent(undefined, { engine, lessonSession: true, messages: history as never });
		await agent.continue();
		assert.equal(faux.state.callCount, 1);
		const results = agent.state.messages.filter((m) => (m as { role?: string }).role === "toolResult" && (m as { toolName?: string }).toolName === "ask_user_question") as Array<{ toolCallId: string; isError?: boolean; details?: unknown }>;
		assert.equal(results.find((r) => r.toolCallId === "q2")?.isError, true);
		assert.ok(isDroppedQuestion(results.find((r) => r.toolCallId === "q2")!));
	});
	it("the re-ask rule holds even after other holds spent the turn's bounces", async () => {
		const missed = "Your C++ program has an array with the three corners of a triangle, and you want it on screen. Where must those corners end up, and why can't the GPU just read your array?";
		const history = [...bound(), said("Three corners.", "s0"), shown("s0"),
			asked("q1", "explain", { type: "predict", question: missed, correctAnswer: "In GPU memory, copied across." }),
			answer("q1", "explain", { dontKnow: true, text: "idk, I'm lost" }, JSON.stringify({ kind: "explain", dontKnow: true, text: "idk, I'm lost" }))];
		const g = createSectionGuard(history, { teacher: true });
		const s = g.wrapSend(sendToUserTool);
		// two stylistic holds spend the shared budget (probe talk, then an invented claim about them)
		assert.equal((await send(s, "Let's see if you know the pipeline. The GPU has its own memory.")).details?.held, true);
		assert.equal((await send(s, "Here is the gap, and that is how you got 64 earlier: the GPU has its own memory, separate from your program's.")).details?.held, true);
		const reask = await call(g.wrapQuestion(question("quiz")), { question: "Your program holds the three corners of a triangle in an array. Why can't the GPU just read that array where it sits?" });
		assert.equal(reask.isError, true);
		assert.match(reask.content[0]!.text, /the question they just answered/);
	});
});

describe("pictures can ride any graded question", () => {
	it("explain takes a figure, checked like the quiz's, and its display parse keeps it", () => {
		const svg = "<svg viewBox=\"0 0 120 40\"><rect x=\"4\" y=\"4\" width=\"40\" height=\"20\"/><text x=\"8\" y=\"18\">CPU</text></svg>";
		assert.deepEqual(explainInputProblems({ correctAnswer: "x", figure: svg }), []);
		assert.match(explainInputProblems({ correctAnswer: "x", figure: "a box with an arrow" })[0]!, /whole <svg>/);
		assert.equal(parseExplainInput({ question: "What crosses?", correctAnswer: "the bytes", figure: svg })?.figure, svg);
	});
});

describe("a reply nudge belongs to its own run", () => {
	it("is shown while its run is going, and dropped once the learner has written again", () => {
		const nudge = newReplyNudgeMarker(true);
		const user = newUserMessage("c, 6 floats times 4 bytes is 24");
		const live = toLlmMessages([user, nudge] as never);
		assert.ok(JSON.stringify(live).includes("did not reach the learner"));
		const later = toLlmMessages([user, nudge, newUserMessage("c, 6 floats times 4 bytes is 24")] as never);
		assert.ok(!JSON.stringify(later).includes("did not reach the learner"));
	});
});

describe("the catch-up start teaches the subject, not the calendar around it", () => {
	it("says so beside the date, which stays in words", () => {
		const t = catchUpStartText({ item: { id: "b1", kind: "block", title: "Deep Work · CG: Shaders", date: "2026-11-04" }, minutes: 110 }, true);
		assert.match(t, /never the calendar around it: not a word about missing it, catching up or the day it was/);
		assert.match(t, /of Wednesday 4 November,/);
	});
});

/** A finished job's steer, as the wake pipeline records it. */
const steer = (failed: boolean, id = "steer_job_1") => ({
	id, role: "custom", customType: "subagent-steer", display: true, timestamp: 9,
	content: failed ? "Research failed: the researcher produced no text" : "Research complete",
	details: { jobId: "job_1", kind: "research", toolCallId: "tc1", result: failed ? { brief: "Research failed: the researcher produced no text", sources: [] } : { brief: "## Summary\nFound.", sources: [{ url: "https://x.test", title: "x" }] } },
});

describe("a job's result arriving while the learner is silent completes the exchange, it does not start another (10 Nov: three asks in one turn)", () => {
	const invited = () => [...bound(), said("Picking a paper starts with what the course wants. Tell me which area interests you.", "s1"), shown("s1")];

	it("is read from the trailing result steer: failed or not, holding what was shown", () => {
		const f = lessonTurnState([...invited(), steer(true)]).resultTurn!;
		assert.equal(f.failed, true);
		assert.equal(f.holding, true);
		assert.deepEqual(f.shown, ["Picking a paper starts with what the course wants. Tell me which area interests you."]);
		assert.equal(lessonTurnState([...invited(), steer(false)]).resultTurn!.failed, false);
	});
	it("is not a result turn once the learner spoke, when nothing was shown, or when the held draft is all there is", () => {
		assert.equal(lessonTurnState([...invited(), newUserMessage("immunology"), steer(false)]).resultTurn, undefined);
		assert.equal(lessonTurnState([...bound(), steer(false)]).resultTurn, undefined);
		assert.equal(lessonTurnState([...bound(), said("Pick one?", "s1"), shown("s1", true), steer(false)]).resultTurn, undefined);
		assert.equal(lessonTurnState(invited()).resultTurn, undefined, "an ordinary turn is unchanged");
	});
	it("a question card already shown counts as held", () => {
		const r = lessonTurnState([...bound(), said("Here is the setup.", "s1"), shown("s1"), asked("q1", "ask_user_question", { question: "Which area?" }), steer(true)]).resultTurn;
		assert.equal(r?.holding, true);
	});
	it("the teacher's note says what to do: say it once, ask nothing new (failure), or deliver in one message (success)", () => {
		const fail = lessonTurnNote(lessonTurnState([...invited(), steer(true)]))!;
		assert.match(fail, /Ask nothing new this turn: no question card, no second invitation/);
		const ok = lessonTurnNote(lessonTurnState([...invited(), steer(false)]))!;
		assert.match(ok, /ONE message/);
		assert.match(ok, /replaces the earlier invitation/);
		assert.equal(lessonTurnNote(lessonTurnState(invited())), undefined);
	});
	it("a question card on a failed-lookup turn is refused once (the earlier ask stands); a successful result may ask one thing", async () => {
		const failedTurn = createSectionGuard([...invited(), steer(true)] as never, { teacher: true });
		const r = await call(failedTurn.wrapQuestion(question("ask_user_question")), { question: "Which topic do you want to scout?" });
		assert.equal(r.isError, true);
		assert.match(r.content[0]!.text, /the lookup failed/);
		const again = await call(failedTurn.wrapQuestion(question("ask_user_question")), { question: "Which topic do you want to scout?" });
		assert.equal(again.isError, undefined, `its own cap: never starved: ${again.content[0]!.text}`);
		const okTurn = createSectionGuard([...invited(), steer(false)] as never, { teacher: true });
		assert.equal((await call(okTurn.wrapQuestion(question("ask_user_question")), { question: "Which of these three papers looks most interesting?" })).isError, undefined);
	});
	it("the delivery guard knows what was already shown: the result turn cannot say it again in other words", async () => {
		const { createDeliveryGuard } = await import("../src/agent/tools/send-to-user.ts");
		const live = { ...sendToUserTool, execute: async () => ({ content: [{ type: "text" as const, text: "Message received for display." }], details: null }) } as typeof sendToUserTool;
		const g = createDeliveryGuard([...invited(), steer(true)] as never, { quickBudget: false }).wrapSend(live);
		const dup = await send(g, "Picking a paper starts with what the course wants. Tell me which area interests you.");
		assert.equal(dup.isError, true);
		assert.match(dup.content[0]!.text, /Already shown/);
		assert.equal((await send(g, "The lookup found nothing usable, so work from the course page for now.")).isError, undefined);
	});
});
