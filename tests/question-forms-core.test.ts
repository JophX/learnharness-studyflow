/**
 * P9: the check forms in question-core (order, point on a figure, picture options). Pure logic, no UI.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Value } from "typebox/value";
import type { TSchema } from "typebox";
import {
	buildAnswer,
	compactAnswerForModel,
	moveRow,
	normalizeOptions,
	orderScore,
	parseSpokenChoice,
	parseSpokenOrder,
	spokenChoiceBack,
	probeQuizInputSchema,
	quizDisplayInputSchema,
	quizInputProblems,
	quizInputSchema,
	regionBox,
	resolveCorrect,
	resolveOrder,
	seededRandom,
	shuffleItems,
	svgViewBox,
	type QuestionData,
} from "../src/core/question-core.ts";

const items = [
	{ label: "Parse", value: "parse" },
	{ label: "Transform", value: "xform" },
	{ label: "Rasterise", value: "raster" },
	{ label: "Shade", value: "shade" },
];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="80"/><circle cx="150" cy="50" r="30"/></svg>';
const withComment = (n: number) => SVG.replace("</svg>", `<!--${"x".repeat(n)}--></svg>`);

describe("order form: authoring contract", () => {
	const order = { form: "order", options: items, correctAnswer: ["parse", "xform", "raster", "shade"] };
	it("accepts a permutation of the item values", () => {
		assert.deepEqual(quizInputProblems(order), []);
		assert.deepEqual(quizInputProblems({ ...order, correctAnswer: ["shade", "parse", "raster", "xform"] }), []);
	});
	it("refuses a missing, repeated or unknown value", () => {
		for (const correctAnswer of [["parse", "xform", "raster"], ["parse", "parse", "raster", "shade"], ["parse", "xform", "raster", "paint"]]) {
			assert.ok(quizInputProblems({ ...order, correctAnswer }).some((p) => /every item value/.test(p)), JSON.stringify(correctAnswer));
		}
	});
	it("refuses a single string answer, multiSelect, and the wrong number of items", () => {
		assert.ok(quizInputProblems({ ...order, correctAnswer: "parse" }).length > 0);
		assert.ok(quizInputProblems({ ...order, multiSelect: true }).some((p) => /multiSelect/.test(p)));
		assert.ok(quizInputProblems({ form: "order", options: items.slice(0, 2), correctAnswer: ["parse", "xform"] }).some((p) => /3-7/.test(p)));
	});
	it("accepts the ordered answer as a JSON-encoded string (the wobble the grader already heals)", () => {
		assert.deepEqual(quizInputProblems({ ...order, correctAnswer: '["parse","xform","raster","shade"]' }), []);
	});
	it("is a plain pick when form is absent or pick: several correct values still need multiSelect", () => {
		assert.ok(quizInputProblems({ options: items, correctAnswer: ["parse", "xform"] }).some((p) => /multiSelect/.test(p)));
		assert.deepEqual(quizInputProblems({ form: "pick", options: items, correctAnswer: "parse" }), []);
	});
	it("the teach schema takes form, figure, option figure and region; the prober's stays bare", () => {
		const teach = { type: "check", nodeId: "n", form: "order", question: "Order them", options: items, explanation: "x", correctAnswer: ["parse", "xform", "raster", "shade"] };
		assert.ok(Value.Check(quizInputSchema as TSchema, teach));
		assert.ok(Value.Check(quizInputSchema as TSchema, { ...teach, form: "pick", figure: SVG, options: items.map((o) => ({ ...o, figure: SVG, region: { shape: "rect", x: 1, y: 1, w: 2, h: 2 } })) }));
		assert.ok(!Value.Check(quizInputSchema as TSchema, { ...teach, form: "shuffle" }), "an unknown form is refused");
		assert.ok(!("form" in (probeQuizInputSchema as unknown as { properties: object }).properties));
	});
	it("the display schema keeps the form fields (Value.Clean would otherwise drop them)", () => {
		const raw = { question: "q", options: items.map((o) => ({ ...o, figure: SVG })), explanation: "e", correctAnswer: "parse", form: "pick", figure: SVG, nodeId: "n" };
		const cleaned = Value.Clean(quizDisplayInputSchema as TSchema, structuredClone(raw)) as Record<string, unknown>;
		assert.equal(cleaned.form, "pick");
		assert.equal(cleaned.figure, SVG);
		assert.equal((cleaned.options as { figure?: string }[])[0]!.figure, SVG);
		assert.equal("nodeId" in cleaned, false);
	});
});

describe("order form: grading and the model's record", () => {
	const options = normalizeOptions(items);
	// the shown order (what the learner starts with): xform, shade, parse, raster = indices 1..4
	const shown = [options[1]!, options[3]!, options[0]!, options[2]!];
	const qd: QuestionData = {
		id: "q", kind: "quiz", form: "order", question: "Order", mode: "single-select", options: shown, createdAt: "now",
		correctOrder: resolveOrder(["parse", "xform", "raster", "shade"], shown).order, explanation: "because",
	};
	it("resolveOrder maps the answer key to display indices, first to last", () => {
		assert.deepEqual(qd.correctOrder, [3, 1, 4, 2]);
		assert.ok(resolveOrder(["parse", "xform", "raster", "paint"], shown).error);
		assert.ok(resolveOrder(["parse", "xform"], shown).error);
	});
	it("an exact order is correct with score 1; the learner's sequence is kept, not sorted", () => {
		const a = buildAnswer(qd, { values: ["parse", "xform", "raster", "shade"] }, "quiz");
		assert.equal(a.correct, true);
		assert.equal(a.score, 1);
		assert.equal(a.form, "order");
		assert.deepEqual(a.answers.map((x) => x.value), ["parse", "xform", "raster", "shade"]);
		assert.deepEqual(a.correctIndices, [3, 1, 4, 2]);
	});
	it("a near miss is incorrect with a partial score (rows in relative order over n)", () => {
		const a = buildAnswer(qd, { values: ["xform", "parse", "raster", "shade"] }, "quiz");
		assert.equal(a.correct, false);
		assert.equal(a.score, 0.75);
		assert.equal(buildAnswer(qd, { values: ["shade", "raster", "xform", "parse"] }, "quiz").score, 0.25);
	});
	it("I don't know is incorrect with no order", () => {
		const a = buildAnswer(qd, { dontKnow: true, values: [] }, "quiz");
		assert.equal(a.correct, false);
		assert.equal(a.score, 0);
		assert.deepEqual(compactAnswerForModel(a), { kind: "quiz", dontKnow: true });
	});
	it("compactAnswerForModel gives the sequence in words, the verdict and 'n of m'; never the key or the explanation", () => {
		const a = buildAnswer(qd, { values: ["xform", "parse", "raster", "shade"], thinking: "guess", confidence: 70 }, "quiz");
		const m = compactAnswerForModel(a);
		assert.deepEqual(m.order, ["Transform", "Parse", "Rasterise", "Shade"]);
		assert.equal(m.inOrder, "3 of 4");
		assert.equal(m.correct, false);
		assert.equal(m.thinking, "guess");
		assert.equal("answers" in m, false);
		assert.doesNotMatch(JSON.stringify(m), /because|correctIndices/);
	});
	it("orderScore: longest in-order run over n", () => {
		assert.equal(orderScore([1, 2, 3], [1, 2, 3]), 1);
		assert.equal(orderScore([3, 2, 1], [1, 2, 3]), 1 / 3);
		assert.equal(orderScore([2, 1, 3, 4], [1, 2, 3, 4]), 0.75);
		assert.equal(orderScore([], []), 0);
	});
	it("shuffleItems never starts on the answer", () => {
		const key = ["parse", "xform", "raster", "shade"];
		for (const seed of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
			assert.notDeepEqual(shuffleItems(options, seededRandom(seed), key).map((o) => o.value), key);
		}
		assert.notDeepEqual(shuffleItems(options, () => 0.999, key).map((o) => o.value), key);
	});
	it("moveRow and parseSpokenOrder", () => {
		assert.deepEqual(moveRow([0, 1, 2, 3], 3, 1), [0, 3, 1, 2]);
		assert.deepEqual(moveRow([0, 1, 2], 0, 9), [0, 1, 2]);
		assert.deepEqual(parseSpokenOrder("C, A, B", 3), [2, 0, 1]);
		assert.deepEqual(parseSpokenOrder("c then a then b.", 3), [2, 0, 1]);
		assert.equal(parseSpokenOrder("A, B", 3), null);
		assert.equal(parseSpokenOrder("A, A, B", 3), null);
		assert.equal(parseSpokenOrder("D, A, B", 3), null);
		assert.equal(parseSpokenOrder("I think the first one goes before the rest", 3), null);
	});
});

describe("parseSpokenChoice: a pick card answered by voice alone", () => {
	const labels = ["Newton", "Joule per second", "Watt", "The kilogram"];
	it("a letter, said plainly or with filler around it", () => {
		assert.deepEqual(parseSpokenChoice("B", labels), { picks: [1] });
		assert.deepEqual(parseSpokenChoice("b.", labels), { picks: [1] });
		assert.deepEqual(parseSpokenChoice("I think it's C", labels), { picks: [2] });
		assert.deepEqual(parseSpokenChoice("the answer is D", labels), { picks: [3] });
		assert.deepEqual(parseSpokenChoice("Bee", labels), { picks: [1] });
		assert.equal(parseSpokenChoice("E", labels), null);
	});
	it("an ordinal or a number", () => {
		assert.deepEqual(parseSpokenChoice("the second one", labels), { picks: [1] });
		assert.deepEqual(parseSpokenChoice("option 3", labels), { picks: [2] });
		assert.deepEqual(parseSpokenChoice("first", labels), { picks: [0] });
		assert.deepEqual(parseSpokenChoice("number four", labels), { picks: [3] });
	});
	it("the option's own words, with a little around them", () => {
		assert.deepEqual(parseSpokenChoice("Newton", labels), { picks: [0] });
		assert.deepEqual(parseSpokenChoice("I'd say watt", labels), { picks: [2] });
		assert.deepEqual(parseSpokenChoice("joule per second", labels), { picks: [1] });
		assert.deepEqual(parseSpokenChoice("kilogram", labels), { picks: [3] });
	});
	it("I don't know", () => {
		assert.deepEqual(parseSpokenChoice("I don't know", labels), { dontKnow: true });
		assert.deepEqual(parseSpokenChoice("no idea", labels), { dontKnow: true });
	});
	it("several letters pick several options only on a multi-select card", () => {
		assert.deepEqual(parseSpokenChoice("A and C", labels, true), { picks: [0, 2] });
		assert.equal(parseSpokenChoice("A and C", labels, false), null);
	});
	it("reasoning is not a choice", () => {
		assert.equal(parseSpokenChoice("I think the first one goes before the rest", labels), null);
		assert.equal(parseSpokenChoice("Newton is a unit but I am not sure it applies to a rate of energy", labels), null);
		assert.equal(parseSpokenChoice("", labels), null);
	});
	it("says back what it took", () => {
		assert.equal(spokenChoiceBack({ picks: [1] }), "B, sent.");
		assert.equal(spokenChoiceBack({ picks: [0, 2, 3] }), "A, C and D, sent.");
		assert.equal(spokenChoiceBack({ dontKnow: true }), "I don't know, sent.");
	});
});

describe("point form and picture options: authoring contract", () => {
	const pointOptions = [
		{ label: "the square", value: "sq", region: { shape: "rect" as const, x: 10, y: 10, w: 80, h: 80 } },
		{ label: "the circle", value: "ci", region: { shape: "circle" as const, x: 150, y: 50, r: 30 } },
	];
	it("accepts regions on every option with a measurable figure", () => {
		assert.deepEqual(quizInputProblems({ options: pointOptions, correctAnswer: "sq", figure: SVG }), []);
	});
	it("refuses regions without a figure, on some options only, with a bad shape, or outside the figure", () => {
		const bad = (region: unknown) => [{ ...pointOptions[0]!, region: region as never }, pointOptions[1]!];
		assert.ok(quizInputProblems({ options: pointOptions, correctAnswer: "sq" }).some((p) => /needs a figure/.test(p)));
		assert.ok(quizInputProblems({ options: [pointOptions[0]!, { label: "b", value: "b" }], correctAnswer: "sq", figure: SVG }).some((p) => /every option a region/.test(p)));
		assert.ok(quizInputProblems({ options: bad({ shape: "rect", x: 1, y: 1 }), correctAnswer: "sq", figure: SVG }).some((p) => /w > 0/.test(p)));
		assert.ok(quizInputProblems({ options: bad({ shape: "circle", x: 1, y: 1 }), correctAnswer: "sq", figure: SVG }).some((p) => /r > 0/.test(p)));
		assert.ok(quizInputProblems({ options: bad({ shape: "rect", x: 500, y: 1, w: 5, h: 5 }), correctAnswer: "sq", figure: SVG }).some((p) => /outside the figure/.test(p)));
		assert.ok(quizInputProblems({ options: pointOptions, correctAnswer: "sq", figure: "<svg><rect/></svg>" }).some((p) => /viewBox/.test(p)));
	});
	it("refuses a figure that is not one whole svg, or over 40k", () => {
		assert.ok(quizInputProblems({ options: items, correctAnswer: "parse", figure: "graph TD; A-->B" }).some((p) => /whole <svg>/.test(p)));
		assert.ok(quizInputProblems({ options: items, correctAnswer: "parse", figure: withComment(40_000) }).some((p) => /40k/.test(p)));
	});
	it("option figures are neutral and small", () => {
		const withFigure = (figure: string) => [{ label: "a", value: "a", figure }, { label: "b", value: "b", figure: SVG }];
		const leak = /correct\/right\/wrong/;
		assert.deepEqual(quizInputProblems({ options: withFigure(SVG), correctAnswer: "a" }), []);
		assert.deepEqual(quizInputProblems({ options: withFigure("graph LR; A-->B"), correctAnswer: "a" }), [], "mermaid is allowed");
		assert.ok(quizInputProblems({ options: withFigure('<svg viewBox="0 0 9 9"><text>This is the right one</text></svg>'), correctAnswer: "a" }).some((p) => leak.test(p)));
		assert.ok(quizInputProblems({ options: withFigure("graph LR; A-->|wrong| B"), correctAnswer: "a" }).some((p) => leak.test(p)));
		assert.deepEqual(quizInputProblems({ options: withFigure('<svg viewBox="0 0 9 9" data-note="right"><text>90 degrees</text></svg>'), correctAnswer: "a" }), [], "markup is not text");
		assert.ok(quizInputProblems({ options: withFigure(withComment(8_000)), correctAnswer: "a" }).some((p) => /8k/.test(p)));
	});
	it("svgViewBox reads viewBox, else width and height; regionBox gives percentages of the viewBox", () => {
		assert.deepEqual(svgViewBox(SVG), { x: 0, y: 0, w: 200, h: 100 });
		assert.deepEqual(svgViewBox('<svg width="300px" height="150"></svg>'), { x: 0, y: 0, w: 300, h: 150 });
		assert.equal(svgViewBox("<svg></svg>"), null);
		const vb = svgViewBox(SVG)!;
		assert.deepEqual(regionBox({ shape: "rect", x: 10, y: 10, w: 80, h: 80 }, vb), { left: 5, top: 10, width: 40, height: 80 });
		assert.deepEqual(regionBox({ shape: "circle", x: 150, y: 50, r: 30 }, vb), { left: 60, top: 20, width: 30, height: 60 });
		assert.deepEqual(regionBox({ shape: "rect", x: 60, y: 20, w: 20, h: 10 }, { x: 50, y: 0, w: 100, h: 100 }), { left: 10, top: 20, width: 20, height: 10 });
	});
	it("a point or picture question grades exactly like a pick (option values)", () => {
		const options = normalizeOptions(pointOptions);
		assert.deepEqual(options.map((o) => o.region?.shape), ["rect", "circle"]);
		const qd: QuestionData = { id: "q", kind: "quiz", question: "q", mode: "single-select", options, createdAt: "now", correctIndices: resolveCorrect("sq", options).indices };
		assert.equal(buildAnswer(qd, { values: ["sq"] }, "quiz").correct, true);
		assert.equal(buildAnswer(qd, { values: ["ci"] }, "quiz").correct, false);
		assert.deepEqual(compactAnswerForModel(buildAnswer(qd, { values: ["ci"] }, "quiz")), { kind: "quiz", answers: [{ index: 2, label: "the circle" }], correct: false });
	});
});
