import assert from "node:assert/strict";
import { test } from "node:test";
import { completedTextBlocks, createAutoReadTracker, feedbackSpeech, getAutoRead, lastTextBlock, optionsSpeech, questionSpeech } from "../lib/auto-read";
import { pendingQuestionSpeech } from "../lib/question-speech";

test("start position: the newest text block of a turn is read, not the turn from the top", () => {
	const parts = [{ type: "text", text: "First block." }, { type: "tool-quiz" }, { type: "text", text: "  Second block.  " }, { type: "reasoning", text: "hidden" }];
	assert.deepEqual(lastTextBlock("m1", parts), { id: "m1:2", text: "Second block." });
	assert.equal(lastTextBlock("m1", [{ type: "tool-quiz" }, { type: "text", text: " " }]), null);
});

test("question text: stem, details, then options as A: ..., B: ...", () => {
	assert.equal(optionsSpeech(["Newton", "Joule.", "Watt"]), "A: Newton. B: Joule. C: Watt");
	assert.equal(questionSpeech({ question: "Which is a unit of force", options: ["Newton", "Joule"] }), "Which is a unit of force.\n\nA: Newton. B: Joule.");
	assert.equal(questionSpeech({ question: "Why?", details: "Think of friction." }), "Why?\n\nThink of friction.");
	assert.equal(feedbackSpeech({ correct: false, correctAnswer: "Newton", explanation: "Force is measured in newtons." }), "Not quite. The answer is Newton. Force is measured in newtons.");
	assert.equal(feedbackSpeech({ correct: true }), "Correct.");
});

test("question text from a quiz tool call uses the options in the order the learner sees", () => {
	const input = { question: "Which is a unit of force?", options: [{ label: "Newton", value: "n" }, { label: "Joule", value: "j" }, { label: "Watt", value: "w" }], explanation: "Force is measured in newtons.", correctAnswer: "n" };
	const text = pendingQuestionSpeech("quiz", input, "call-1")!;
	assert.match(text, /^Which is a unit of force\?\n\nA: /);
	for (const o of ["Newton", "Joule", "Watt"]) assert.ok(text.includes(o));
	assert.equal(text, pendingQuestionSpeech("probe", input, "call-1")); // same seed, same order
	assert.equal(pendingQuestionSpeech("quiz", { nonsense: true }, "x"), null);
	assert.equal(pendingQuestionSpeech("explain", { question: "Explain entropy.", correctAnswer: "Disorder" }, "e")?.includes("Disorder"), false); // the committed answer is never read
});

test("auto-read trigger: history is never read, a new block is read once, a chat switch re-primes", () => {
	const t = createAutoReadTracker();
	assert.equal(t.offer("m1:0"), false); // before the page is primed nothing is read
	t.prime(["m1:0", "q:old"]);
	assert.equal(t.offer("m1:0"), false);
	assert.equal(t.offer("q:old"), false);
	assert.equal(t.offer("m2:0"), true);
	assert.equal(t.offer("m2:0"), false); // once
	assert.equal(t.offer("q:new"), true);
	t.prime(["zzz"]); // already primed: ignored
	assert.equal(t.offer("zzz"), true);
	t.reset();
	t.prime(["other-chat:0"]);
	assert.equal(t.offer("other-chat:0"), false);
});

test("recap and next step speech", async () => {
	const { recapSpeech, nextStepSpeech } = await import("../lib/auto-read");
	assert.equal(recapSpeech({ worked: "You did limits.", solid: ["epsilon-delta"], shaky: ["continuity", "squeeze"], next: "Try derivatives." }), "You did limits.\n\nSolid now: epsilon-delta.\n\nStill shaky: continuity; squeeze.\n\nNext: Try derivatives.");
	assert.equal(nextStepSpeech({ goal: "Pass the exam", factsLine: "3 of 8 lessons done", primary: "Continue lesson 4" }), "Next step. Pass the exam. 3 of 8 lessons done. Continue lesson 4.");
});

test("read aloud is on until the learner turns it off", () => {
	assert.equal(getAutoRead(), true);
});

test("options are read in full: the label and what it means", () => {
	assert.equal(optionsSpeech([{ label: "Newton", description: "The unit of force." }, { label: "Joule" }]), "A: Newton. The unit of force. B: Joule");
});

test("every complete text block of the turn is spoken in order, the first while the rest is still being written", () => {
	const msgs = [
		{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
		{ id: "a1", role: "assistant", parts: [{ type: "text", text: "First." }, { type: "step-start" }, { type: "text", text: "Second." }, { type: "tool-quiz" }, { type: "text", text: "Third, still arriving" }] },
	];
	assert.deepEqual(completedTextBlocks(msgs, true).map((b) => b.text), ["First.", "Second."]);
	assert.deepEqual(completedTextBlocks(msgs, false).map((b) => b.text), ["First.", "Second.", "Third, still arriving"]);
	assert.deepEqual(completedTextBlocks(msgs, false).map((b) => b.id), ["a1:0", "a1:2", "a1:4"]);
	assert.deepEqual(completedTextBlocks([{ id: "a0", role: "assistant", parts: [{ type: "text", text: "Old." }] }, ...msgs.slice(0, 1)], false), []);
});
