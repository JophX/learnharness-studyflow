/**
 * The review harness (10 Nov): the visible transcript, the twelve-question judge (one bounded call), the baseline comparison,
 * the scripted learner's schedule and the card answer the driver sends. Faux engines only; nothing here talks to a server.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { JUDGE_QUESTIONS, compareToBaseline, judgeBrief, judgeTranscript, parseJudgeAnswers, type TranscriptVerdict } from "../src/agent/subagents/transcript-judge.ts";
import { renderTranscript, visibleLines } from "../src/core/transcript-text.ts";
import { cardAnswer } from "../scripts/harness/driver.ts";
import { learnerBrief, quirkAt } from "../scripts/harness/learner.ts";
import { formatTable } from "../scripts/harness/report.ts";
import { SCENARIOS, scenarioById } from "../scripts/harness/scenarios.ts";

const fauxEngine = (steps: FauxResponseStep[]): PiEngine => {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};
const answers = (over: Record<number, string> = {}) => JSON.stringify({ answers: JUDGE_QUESTIONS.map((_, i) => ({ n: i + 1, answer: over[i + 1] ?? (i + 1 === 5 || i + 1 === 11 ? "no" : "yes"), evidence: `line ${i + 1}` })) });

describe("the visible transcript", () => {
	const messages = [
		{ role: "user", content: "i have not done anything in CG" },
		{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "send_to_user", arguments: { message: "Held draft, never shown." } }] },
		{ role: "toolResult", toolCallId: "c1", toolName: "send_to_user", isError: true, content: [{ type: "text", text: "held" }] },
		{ role: "assistant", content: [{ type: "toolCall", id: "c2", name: "send_to_user", arguments: { message: "Look at this triangle." } }, { type: "toolCall", id: "c3", name: "lab_open", arguments: { labId: "gl-pipeline" } }] },
		{ role: "assistant", content: [{ type: "toolCall", id: "c4", name: "quiz", arguments: { question: "Which stage runs per vertex?", options: [{ label: "vertex" }, { label: "fragment" }] } }] },
		{ role: "toolResult", toolCallId: "c4", toolName: "quiz", content: [], details: { answers: [{ label: "fragment" }], correct: false } },
		{ role: "toolResult", toolCallId: "x", toolName: "course_info", content: [{ type: "text", text: "plumbing" }] },
	];
	it("keeps what the learner saw and did, and drops held drafts and plumbing", () => {
		const lines = visibleLines(messages);
		assert.deepEqual(lines.map((l) => l.who), ["learner", "tutor", "lab", "card", "answer"]);
		assert.equal(lines[1]!.text, "Look at this triangle.");
		assert.equal(lines[2]!.text, "opened lab gl-pipeline");
		assert.match(lines[3]!.text, /Which stage runs per vertex\? \[1\) vertex 2\) fragment\]/);
		assert.equal(lines[4]!.text, "fragment (wrong)");
	});
	it("a long transcript keeps its opening and its latest, and says it cut the middle", () => {
		const many = Array.from({ length: 400 }, (_, i) => ({ who: "tutor" as const, text: `message number ${i} ${"x".repeat(60)}` }));
		const t = renderTranscript(many, 5000);
		assert.ok(t.length <= 5200);
		assert.match(t, /\[1\] TUTOR: message number 0/);
		assert.match(t, /message number 399/);
		assert.match(t, /middle of the transcript cut/);
	});
});

describe("the twelve-question judge", () => {
	it("asks all twelve, with the plan when there is one", () => {
		const b = judgeBrief("[1] LEARNER: hi", "PLAN-TEXT");
		for (let i = 1; i <= 12; i++) assert.match(b, new RegExp(`^${i}\\. `, "m"));
		assert.match(b, /PLAN-TEXT/);
	});
	it("reads twelve verdicts; the faults (5 and 11) are good when answered no; na is neither", () => {
		const q = parseJudgeAnswers(answers({ 5: "yes", 11: "no", 6: "na" }))!;
		assert.equal(q.length, 12);
		assert.equal(q[4]!.good, false);
		assert.equal(q[10]!.good, true);
		assert.equal(q[5]!.good, null);
		assert.equal(q[0]!.good, true);
	});
	it("anything short of twelve readable verdicts is no verdict", () => {
		assert.equal(parseJudgeAnswers("fine"), null);
		assert.equal(parseJudgeAnswers(JSON.stringify({ answers: [{ n: 1, answer: "yes", evidence: "x" }] })), null);
		assert.equal(parseJudgeAnswers(JSON.stringify({ answers: JUDGE_QUESTIONS.map((_, i) => ({ n: i + 1, answer: "maybe" })) })), null);
	});
	it("one call: a verdict is counted; an unreadable answer is not judged, never a pass; a second scripted answer is never used", async () => {
		const ok = await judgeTranscript("[1] LEARNER: hi", { engine: fauxEngine([fauxAssistantMessage(answers({ 8: "no" }))]) });
		assert.deepEqual([ok.good, ok.bad, ok.na], [11, 1, 0]);
		const junk = await judgeTranscript("[1] LEARNER: hi", { engine: fauxEngine([fauxAssistantMessage("looks fine to me"), fauxAssistantMessage(answers())]) });
		assert.equal(junk.questions.length, 0);
		assert.match(junk.skipped!, /not twelve verdicts/);
	});
});

describe("no script gets worse", () => {
	const verdict = (over: Record<number, string>): TranscriptVerdict => {
		const questions = parseJudgeAnswers(answers(over))!;
		return { questions, good: questions.filter((q) => q.good === true).length, bad: questions.filter((q) => q.good === false).length, na: 0 };
	};
	it("names a question that was good and is bad now, and the change in good answers", () => {
		const { regressions, deltas } = compareToBaseline({ a: verdict({ 3: "no", 9: "no" }), b: verdict({}) }, { a: verdict({ 9: "no" }), b: verdict({ 2: "no" }) });
		assert.deepEqual(regressions.map((r) => [r.scenario, r.n]), [["a", 3]]);
		assert.deepEqual(deltas, { a: -1, b: 1 });
	});
	it("a scenario with no baseline, or one not judged, is compared with nothing", () => {
		const skipped: TranscriptVerdict = { questions: [], good: 0, bad: 0, na: 0, skipped: "x" };
		assert.deepEqual(compareToBaseline({ a: verdict({}), c: skipped }, { c: verdict({}) }), { regressions: [], deltas: {} });
	});
	it("the table shows the scenario, its counts and its bad questions", () => {
		const v = verdict({ 3: "no" });
		const t = formatTable([{ id: "mb", turns: 10, ended: "ran all turns", errors: 0, verdict: v }], { mb: -1 });
		assert.match(t, /^mb\s+10\s+11\s+1\s+0\s+-1\s+3$/m);
	});
});

describe("the scenarios and the scripted learner", () => {
	it("six scenarios; the real first messages are word for word", () => {
		assert.equal(SCENARIOS.length, 6);
		assert.equal(scenarioById("mb-paper-selection")!.opening[0], "man, I missed the whole week last week in mobile robotics. what should I do?");
		assert.equal(scenarioById("mb-paper-selection")!.opening[2], "okay, let's pick a paper");
		assert.deepEqual(scenarioById("cg-opengl-first")!.opening, ["i have not done anything in CG", "lets start a session right now, from the start"]);
	});
	it("each scenario chooses badly once, stalls once, asks once, after its opening", () => {
		for (const s of SCENARIOS) {
			const turns = Array.from({ length: s.turns }, (_, i) => quirkAt(s, i + 1));
			for (const k of ["wrong", "stall", "ask"] as const) assert.equal(turns.filter((t) => t === k).length, 1, `${s.id} ${k}`);
			assert.ok(s.opening.length < Math.min(s.quirks.wrong, s.quirks.stall, s.quirks.ask), `${s.id}: the quirks come after the opening`);
		}
	});
	it("the learner's brief carries the transcript tail and the one direction for this turn", () => {
		const s = scenarioById("cg-opengl-first")!;
		const lines = [{ who: "tutor" as const, text: "Which stage runs per vertex?" }];
		assert.match(learnerBrief(s, lines, s.quirks.stall), /you are stuck/);
		assert.match(learnerBrief(s, lines, s.quirks.wrong), /confident but wrong/);
		assert.doesNotMatch(learnerBrief(s, lines, 3), /you are stuck|confident but wrong|real question/);
		assert.match(learnerBrief(s, lines, 3), /Which stage runs per vertex\?/);
	});
});

describe("answering a card in the learner's words", () => {
	const pending = { tool: "quiz", input: { question: "Which stage?", options: [{ label: "vertex", value: "v" }, { label: "fragment", value: "f" }] } };
	it("an option number picks that option; idk is a don't-know; free text goes to a text card", () => {
		assert.deepEqual((cardAnswer(pending, "2 fragment, i guess") as { answers: unknown[] }).answers, [{ index: 2, label: "fragment", value: "f" }]);
		assert.equal((cardAnswer(pending, "idk") as { dontKnow: boolean }).dontKnow, true);
		const text = cardAnswer({ tool: "explain", input: { question: "Why?" } }, "because the cache is small") as { kind: string; text: string };
		assert.equal(text.kind, "explain");
		assert.equal(text.text, "because the cache is small");
	});
});

describe("the judge reads what the learner saw, not the raw record (10 Nov: one reply counted three times)", () => {
	it("text then the same words through send_to_user then a closing remark is ONE tutor line", () => {
		const said = "Those backticks are the cause. Delete the fence lines and recompile.";
		const lines = visibleLines([
			{ role: "user", content: "it fails" },
			{ role: "assistant", content: [{ type: "text", text: said }, { type: "toolCall", id: "c1", name: "send_to_user", arguments: { message: said } }] },
			{ role: "toolResult", toolName: "send_to_user", toolCallId: "c1", content: [{ type: "text", text: "Message received for display." }] },
			{ role: "assistant", content: [{ type: "text", text: "I have told you the fix. Say go." }] },
		]);
		assert.deepEqual(lines.map((l) => l.who), ["learner", "tutor"]);
		assert.equal(lines[1]!.text, said);
	});
	it("a new learner message starts a new turn: the same words may be shown again", () => {
		const t = (id: string) => [{ role: "user", content: "again" }, { role: "assistant", content: [{ type: "toolCall", id, name: "send_to_user", arguments: { message: "Try it." } }] }, { role: "toolResult", toolName: "send_to_user", toolCallId: id, content: [] }];
		assert.equal(visibleLines([...t("a"), ...t("b")]).filter((l) => l.who === "tutor").length, 2);
	});
});
