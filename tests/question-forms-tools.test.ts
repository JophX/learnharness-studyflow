/**
 * P9: the check forms through the teacher's `quiz` tool, the display parse, the answered-record path into evidence, and read-aloud.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Value } from "typebox/value";
import { teachQuizToolFor } from "../src/agent/tools.ts";
import { chatStore } from "../src/store/chats.ts";
import { parseQuizInput } from "../src/core/tool-parts.ts";
import { evidenceFromTranscript } from "../src/core/bkt.ts";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { buildAnswer, normalizeOptions, resolveOrder, type QuestionData } from "../src/core/question-core.ts";
import { pendingQuestionSpeech } from "../lib/question-speech.ts";
import { formLead } from "../lib/auto-read.ts";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="80"/></svg>';
const steps = [
	{ label: "Parse", value: "parse" },
	{ label: "Transform", value: "xform" },
	{ label: "Rasterise", value: "raster" },
];
const orderCall = { type: "check", nodeId: "pipe", form: "order", question: "Put the stages in order.", options: steps, explanation: "Data flows left to right.", correctAnswer: ["parse", "xform", "raster"] };

function chatWithNode(): string {
	const chat = chatStore.createChat("P9 forms");
	chatStore.saveTree(chat.id, { nodes: [{ id: "pipe", title: "Pipeline" }], edges: [], version: 1 });
	return chat.id;
}

async function pose(input: unknown) {
	const chatId = chatWithNode();
	const tool = teachQuizToolFor({ chatId, chatStore });
	if (!Value.Check(tool.parameters, input)) return { ok: false as const, problems: ["schema"] };
	const res = (await tool.execute("tc", input as never)) as { isError?: boolean; details: { problems?: string[] } };
	return res.isError ? { ok: false as const, problems: res.details.problems ?? [] } : { ok: true as const, problems: [] };
}

describe("the teacher's quiz tool poses the new forms", () => {
	it("an order question is posed; a bad key is returned to the teacher with the rule", async () => {
		assert.equal((await pose(orderCall)).ok, true);
		const bad = await pose({ ...orderCall, correctAnswer: ["parse", "xform"] });
		assert.equal(bad.ok, false);
		assert.match(bad.problems.join("\n"), /every item value/);
	});
	it("a point question and a picture-option question are posed", async () => {
		const point = { ...orderCall, form: undefined, figure: SVG, question: "Which part is the square?", correctAnswer: "a", options: [{ label: "square", value: "a", region: { shape: "rect", x: 10, y: 10, w: 80, h: 80 } }, { label: "elsewhere", value: "b", region: { shape: "rect", x: 100, y: 10, w: 50, h: 50 } }] };
		assert.equal((await pose(point)).ok, true);
		const cards = { ...orderCall, form: "pick", correctAnswer: "a", options: [{ label: "one", value: "a", figure: SVG }, { label: "two", value: "b", figure: "graph LR; A-->B" }] };
		assert.equal((await pose(cards)).ok, true);
		const leaky = { ...cards, options: [{ label: "one", value: "a", figure: SVG.replace("</svg>", "<text>correct</text></svg>") }, cards.options[1]!] };
		const res = await pose(leaky);
		assert.equal(res.ok, false);
		assert.match(res.problems.join("\n"), /correct\/right\/wrong/);
	});
});

describe("display parse, answer record, evidence and read-aloud", () => {
	it("parseQuizInput keeps form, figure, option pictures and regions of a persisted call", () => {
		const parsed = parseQuizInput({ ...orderCall, figure: SVG, options: steps.map((o) => ({ ...o, figure: SVG })) });
		assert.equal(parsed?.form, "order");
		assert.equal(parsed?.figure, SVG);
		assert.equal(parsed?.options[0]?.figure, SVG);
		assert.equal(parseQuizInput({ ...orderCall, correctAnswer: ["parse"] }), undefined, "a call that could never be posed renders the quiet fallback");
	});
	it("an order answer reaches the transcript evidence like a pick: kind choice, correct only on the exact order", () => {
		const options = normalizeOptions(steps);
		const qd: QuestionData = { id: "tc1", kind: "quiz", form: "order", question: "q", mode: "single-select", options, createdAt: "now", correctOrder: resolveOrder(["parse", "xform", "raster"], options).order, explanation: "e" };
		const call = { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "quiz", arguments: orderCall }] };
		const right = newAnswerResult("tc1", "quiz", buildAnswer(qd, { values: ["parse", "xform", "raster"] }, "quiz"));
		const wrong = newAnswerResult("tc1", "quiz", buildAnswer(qd, { values: ["xform", "parse", "raster"] }, "quiz"));
		const ev = (result: unknown) => evidenceFromTranscript([call, result]);
		assert.equal(ev(right)[0]?.skill, "pipe");
		assert.equal(ev(right)[0]?.evidence.correct, true);
		assert.equal(ev(right)[0]?.evidence.kind, "choice");
		assert.equal(ev(wrong)[0]?.evidence.correct, false);
		// what the teacher reads back
		assert.match((wrong as { content: { text: string }[] }).content[0]!.text, /"order":\["Transform","Parse","Rasterise"\].*"inOrder":"1 of 3"|"inOrder":"2 of 3".*"order"|"order":\["Transform","Parse","Rasterise"\]/);
	});
	it("read-aloud: the order form says how to answer; options are lettered in the order shown", () => {
		const said = pendingQuestionSpeech("quiz", orderCall, "tc-speech")!;
		assert.match(said, /^Put the stages in order\./);
		assert.match(said, /Put these in order, first to last\./);
		assert.match(said, /A: \w+\. B: \w+\. C: \w+\./);
	});
	it("formLead: nothing for a pick, a line for each form", () => {
		assert.equal(formLead({ options: [{}, {}] }), undefined);
		assert.match(formLead({ form: "order" })!, /in order/);
		assert.match(formLead({ figure: SVG, options: [{ region: {} }, { region: {} }] })!, /marked on the picture/);
		assert.match(formLead({ options: [{ figure: SVG }, {}] })!, /picture/);
	});
});
