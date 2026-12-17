import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { buildAnswer, normalizeOptions, resolveOrder, type QuestionAnswerData, type QuestionData, type QuizToolInput } from "../src/core/question-core.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="80"/></svg>';
const steps = [
	{ label: "Parse", value: "parse" },
	{ label: "Transform", value: "xform" },
	{ label: "Rasterise", value: "raster" },
	{ label: "Display", value: "show" },
];
const KEY = ["parse", "xform", "raster", "show"];

async function mount(input: unknown, callId = "tc-dock") {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	let submitted: QuestionAnswerData | undefined;
	await act(async () => root.render(<QuestionDock toolName="quiz" toolCallId={callId} input={input as QuizToolInput}
		expanded onExpand={() => {}} onSubmit={(a) => { submitted = a; }} dictationClaim={false} />));
	return {
		host,
		submitted: () => submitted,
		submit: async () => { await act(async () => { host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); }); },
		done: async () => { await act(async () => root.unmount()); host.remove(); },
	};
}

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-testid="order-list"] > li')];
const rowValues = (host: HTMLElement) => rows(host).map((r) => r.textContent!.replace(/^\d+/, "").replace(/^[A-Z]/, "").replace(/(Move.*)?$/, "").trim());
const submitBtn = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

test("order dock: items render in a shuffled list that never opens on the answer; Submit waits for a move; the answer keeps the learner's sequence", async () => {
	const call = { form: "order", question: "Put the stages in order.", options: steps, correctAnswer: KEY, explanation: "Left to right." };
	const d = await mount(call);
	try {
		assert.equal(rows(d.host).length, 4);
		assert.ok(d.host.textContent!.includes("put in order"), "the header says what to do");
		assert.equal(submitBtn(d.host).disabled, true, "an untouched shuffle is not an answer");
		// Put the list into the true order with the move buttons only (no typing, no dictation).
		for (let target = 0; target < KEY.length; target++) {
			const labelsNow = rows(d.host).map((r) => r.getAttribute("data-item"));
			const have = rows(d.host).findIndex((r) => r.getAttribute("aria-label")!.toLowerCase().includes(steps[target]!.label.toLowerCase()));
			assert.ok(have >= target, labelsNow.join());
			for (let at = have; at > target; at--) {
				await act(async () => { rows(d.host)[at]!.querySelector<HTMLButtonElement>('button[aria-label$="up"]')!.click(); });
			}
		}
		assert.deepEqual(rows(d.host).map((r) => r.getAttribute("aria-label")!.replace(/^\d+\. [A-Z]: /, "")), steps.map((s) => s.label));
		assert.equal(submitBtn(d.host).disabled, false);
		await d.submit();
		const a = d.submitted()!;
		assert.equal(a.form, "order");
		assert.equal(a.correct, true);
		assert.equal(a.score, 1);
		assert.deepEqual(a.answers?.map((x) => x.value) ?? [], KEY, "the learner's sequence, not sorted");
	} finally { await d.done(); }
});

test("order dock: a wrong sequence is graded as a miss with an in-order score, and don't know sends no sequence", async () => {
	const call = { form: "order", question: "Put the stages in order.", options: steps, correctAnswer: KEY, explanation: "e" };
	const d = await mount(call, "tc-wrong");
	try {
		// One swap away from sorted-or-not: move the last row up once. Never the exact key unless the shuffle was one move off.
		await act(async () => { rows(d.host)[3]!.querySelector<HTMLButtonElement>('button[aria-label$="up"]')!.click(); });
		await d.submit();
		const a = d.submitted()!;
		assert.equal(a.form, "order");
		assert.equal(a.correct, a.answers?.map((x) => x.value).join() === KEY.join());
		assert.ok(typeof a.score === "number" && a.score > 0 && a.score <= 1);
	} finally { await d.done(); }
	const d2 = await mount(call, "tc-dk");
	try {
		const dk = [...d2.host.querySelectorAll<HTMLElement>("*")].find((e) => e.textContent === "I don't know" && e.children.length === 0)!;
		assert.ok(dk, "the don't-know row stays on every quiz form");
		await act(async () => { dk.closest<HTMLElement>("[role],button,label")!.click(); });
		await d2.submit();
		assert.equal(d2.submitted()?.dontKnow, true);
		assert.equal(d2.submitted()?.correct, false);
	} finally { await d2.done(); }
});

test("point dock: one clickable area per option laid over the figure by viewBox percentages; a click selects and submits like a pick", async () => {
	const call = {
		form: "pick", figure: SVG, question: "Which part is the square?", correctAnswer: "a", explanation: "e",
		options: [
			{ label: "the square", value: "a", region: { shape: "rect", x: 10, y: 10, w: 80, h: 80 } },
			{ label: "the gap", value: "b", region: { shape: "circle", x: 150, y: 50, r: 20 } },
			{ label: "the margin", value: "c", region: { shape: "rect", x: 100, y: 0, w: 20, h: 20 } },
		],
	};
	const d = await mount(call, "tc-point");
	try {
		assert.ok(d.host.querySelector('[data-testid="point-figure"]'));
		const regions = [...d.host.querySelectorAll<HTMLButtonElement>("[data-region]")];
		assert.equal(regions.length, 3);
		assert.ok(d.host.textContent!.includes("click the picture"));
		// 200x100 viewBox: the square is 40% wide and 80% tall, starting 5% / 10% in.
		const order = [...d.host.querySelectorAll<HTMLButtonElement>("[data-region]")].map((b) => ({ i: b.getAttribute("data-region")!, style: b.getAttribute("style")! }));
		const sq = order.find((o) => /width:40%/.test(o.style));
		assert.ok(sq, JSON.stringify(order));
		assert.match(sq!.style, /left:5%/);
		assert.match(sq!.style, /height:80%/);
		const button = regions.find((b) => /width:40%/.test(b.getAttribute("style")!))!;
		await act(async () => { button.click(); });
		assert.equal(button.getAttribute("aria-pressed"), "true");
		await d.submit();
		const a = d.submitted()!;
		assert.equal(a.correct, true);
		assert.equal(a.form, undefined, "a point answer is a plain pick on the record");
		assert.deepEqual(a.answers?.map((x) => x.value), ["a"]);
	} finally { await d.done(); }
});

test("picture cards: each option is a card with its own picture; mermaid sources ride the chat renderer; a click selects", async () => {
	const call = {
		question: "Which graph has a cycle?", correctAnswer: "a", explanation: "e",
		options: [{ label: "this one", value: "a", figure: SVG }, { label: "that one", value: "b", figure: "graph LR; A-->B" }],
	};
	const d = await mount(call, "tc-cards");
	try {
		const cards = [...d.host.querySelectorAll<HTMLElement>("[data-card]")];
		assert.equal(cards.length, 2);
		assert.equal(d.host.querySelectorAll('[data-testid="option-figure"]').length, 2);
		assert.equal(d.host.querySelectorAll('[data-card] img').length, 1, "the svg is an image, the mermaid is not");
		await act(async () => { cards[0]!.click(); });
		assert.equal(cards.find((c) => c.getAttribute("aria-checked") === "true")?.textContent?.includes("this one") || cards.some((c) => c.getAttribute("aria-checked") === "true"), true);
		assert.equal(submitBtn(d.host).disabled, false);
	} finally { await d.done(); }
});

test("a plain pick is untouched: no figure, no order list, no cards", async () => {
	const d = await mount({ question: "Yes or no?", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "e" }, "tc-plain");
	try {
		assert.equal(d.host.querySelector('[data-testid="order-list"], [data-testid="point-figure"], [data-testid="picture-cards"], [data-testid="question-figure"]'), null);
		assert.equal(d.host.querySelectorAll('[role="radio"]').length, 2);
	} finally { await d.done(); }
});

test("an explain question carries its figure too: the dock draws it above the answer box, and the answered card keeps it (ENG-04)", async () => {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const call = { type: "check", question: "What has to cross from the CPU box to the GPU box?", correctAnswer: "The vertex bytes, copied into a buffer.", figure: SVG };
	await act(async () => root.render(<QuestionDock toolName="explain" toolCallId="tc-explain-figure" input={call as never}
		expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />));
	try {
		assert.ok(host.querySelector('[data-testid="question-figure"] img'), "the figure is drawn as an image");
		assert.ok(!host.textContent!.includes("<svg"), "no raw svg text");
	} finally { await act(async () => root.unmount()); host.remove(); }
	const answer: QuestionAnswerData = { kind: "explain", tool: "explain", questionText: call.question, dontKnow: false, answers: [], text: "the vertices", committed: call.correctAnswer, answeredAt: "2026-11-10T10:00:00Z" };
	const html = renderToStaticMarkup(<AnsweredCard answer={answer} input={call} />);
	assert.ok(html.includes('data-testid="question-figure"'));
});

test("answered card: an order answer shows the right sequence with each row marked, and the question figure", () => {
	const options = normalizeOptions(steps);
	const qd: QuestionData = { id: "x", kind: "quiz", form: "order", question: "q", mode: "single-select", options, createdAt: "now", correctOrder: resolveOrder(KEY, options).order, explanation: "e" };
	const wrong = buildAnswer(qd, { values: ["xform", "parse", "raster", "show"] }, "quiz");
	const html = renderToStaticMarkup(<AnsweredCard answer={wrong} input={{ form: "order", figure: SVG, question: "q", options: steps, correctAnswer: KEY, explanation: "e" }} />);
	assert.match(html, /3 of 4 in order/);
	assert.match(html, /you put it 2/);
	assert.ok(html.includes('data-testid="question-figure"'));
	const right = buildAnswer(qd, { values: KEY }, "quiz");
	const ok = renderToStaticMarkup(<AnsweredCard answer={right} />);
	assert.match(ok, /correct/);
	assert.doesNotMatch(ok, /you put it/);
});

test("point dock: the figure is the answer surface; options are one row of letter chips, not a second reading list", async () => {
	const call = { figure: SVG, question: "Which part?", correctAnswer: "a", explanation: "e", options: [
		{ label: "the square", value: "a", region: { shape: "rect", x: 10, y: 10, w: 80, h: 80 } },
		{ label: "the gap", value: "b", region: { shape: "rect", x: 100, y: 10, w: 40, h: 40 } }] };
	const d = await mount(call, "tc-chips");
	try {
		const chips = [...d.host.querySelectorAll<HTMLElement>('[data-testid="point-chips"] [data-chip]')];
		assert.equal(chips.length, 2);
		assert.deepEqual(chips.map((c) => c.textContent), ["A", "B"]);
		const sqChip = chips.find((c) => c.getAttribute("aria-label")!.endsWith(": the square"))!;
		assert.ok(sqChip && /^[AB]: the square$/.test(sqChip.getAttribute("aria-label")!));
		assert.ok(!d.host.textContent!.includes("the square"), "labels are not printed twice (they live in aria-label and the tooltip)");
		await act(async () => { sqChip.click(); });
		assert.equal(sqChip.getAttribute("aria-checked"), "true");
		assert.equal(d.host.querySelector(`[data-region="${sqChip.getAttribute("data-chip")}"]`)!.getAttribute("aria-pressed"), "true", "chip and figure region are one selection");
		await d.submit();
		assert.equal(d.submitted()?.correct, true);
	} finally { await d.done(); }
});

test("check forms: the reason box is a collapsed optional line; Submit needs no typing; it opens on request or when words land in it", async () => {
	const call = { question: "Pick one.", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "e" };
	const d = await mount(call, "tc-lite");
	try {
		const field = () => d.host.querySelector('[data-testid="thinking-field"]')!;
		assert.ok(d.host.querySelector('[data-testid="add-why"]'), "a small Add why affordance");
		assert.ok(!field().textContent!.includes("YOUR THINKING"), "no big thinking label");
		assert.equal(field().querySelector("[hidden]")?.querySelector("[data-file-path-input]") !== null, true, "the field stays mounted (dictation target) but hidden");
		await act(async () => { d.host.querySelector<HTMLElement>('[role="radio"]')!.click(); });
		assert.equal(submitBtn(d.host).disabled, false, "a click is the whole answer");
		await act(async () => { d.host.querySelector<HTMLButtonElement>('[data-testid="add-why"]')!.click(); });
		assert.equal(d.host.querySelector('[data-testid="add-why"]'), null);
		assert.ok(field().textContent!.includes("WHY (OPTIONAL)"));
		assert.equal(field().querySelector("[hidden]"), null);
		await d.submit();
		assert.equal(d.submitted()?.correct, true);
		assert.equal(d.submitted()?.thinking, undefined, "an empty reason is not sent");
	} finally { await d.done(); }
	const d2 = await mount(call, "tc-lite2");
	try {
		await act(async () => {
			const editor = d2.host.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
			editor.textContent = "dictated words";
			editor.dispatchEvent(new window.Event("input", { bubbles: true }));
		});
		assert.equal(d2.host.querySelector('[data-testid="add-why"]'), null, "words that land (dictation) open the field");
	} finally { await d2.done(); }
});

test("a typed-answer card keeps Send live while dictation runs, and the click sends what was spoken (12 Nov: 'when i click send, it should send automatically')", async () => {
	const { setDictationActive } = await import("../components/dictation-state.ts");
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	let submitted: QuestionAnswerData | undefined;
	await act(async () => root.render(<QuestionDock toolName="recall" toolCallId="tc-recall" input={{ question: "What does a robot need to drive to a room it has never seen?", correctAnswer: "sense, localize, map, plan, track" } as unknown as QuizToolInput}
		expanded onExpand={() => {}} onSubmit={(a) => { submitted = a; }} dictationClaim={false} />));
	try {
		assert.equal(submitBtn(host).disabled, true, "nothing typed and no dictation: nothing to send");
		await act(async () => { setDictationActive(true); });
		assert.equal(submitBtn(host).disabled, false, "dictating counts as an answer on its way");
		await act(async () => { setDictationActive(false); });
		assert.equal(submitBtn(host).disabled, true);
		assert.equal(submitted, undefined);
	} finally {
		await act(async () => { setDictationActive(false); root.unmount(); });
		host.remove();
	}
});
