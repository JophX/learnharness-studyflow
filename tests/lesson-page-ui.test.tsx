/**
 * M06: the lesson page view, rendered statically (renderToStaticMarkup + linkedom). Sections in order, the open
 * activity inline right after its section, answered activities with their answer and the teacher's feedback in place,
 * the header (course, lesson, section, minutes left, map) and the toggle back to the chat view.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { LessonPageView } from "../components/lesson-page.tsx";
import type { LessonPage } from "../src/core/lesson-page.ts";
import { buildAnswer, normalizeOptions, resolveCorrect, type QuestionData } from "../src/core/question-core.ts";

const input = { question: "Which planet is closest to the sun?", options: [{ label: "Venus" }, { label: "Mercury" }], correctAnswer: "Mercury", explanation: "Innermost." };
const options = normalizeOptions(input.options);
const qd: QuestionData = { id: "q1", kind: "quiz", question: input.question, mode: "single-select", options, correctIndices: resolveCorrect(input.correctAnswer, options).indices, explanation: input.explanation, createdAt: new Date().toISOString() };

const page: LessonPage = {
	header: { course: "Astronomy", lessonId: "L2", lessonTitle: "Orbits", sectionNumber: 2, minutesLeft: 31, map: [{ id: "L1", title: "Sky", status: "done", here: false }, { id: "L2", title: "Orbits", status: "doing", here: true }] },
	sections: [
		{ id: "a", kind: "section", text: "First section text.", lastBlock: "First section text.", words: 3, artifacts: [], steers: [{ id: "st", role: "user", parts: [] }], activity: { toolCallId: "q1", tool: "quiz", input, status: "answered", answer: buildAnswer(qd, { values: ["Venus"] }), feedback: "Close, but Mercury." } },
		{ id: "b", kind: "tie-together", text: "## What we have now\nA recap.", lastBlock: "A recap.", words: 5, artifacts: [], steers: [] },
		{ id: "c", kind: "section", text: "Second section text.", lastBlock: "Second section text.", words: 3, artifacts: [], steers: [], activity: { toolCallId: "q2", tool: "quiz", input, status: "open" } },
	],
	orphanSteers: [],
	openActivity: { toolCallId: "q2", tool: "quiz", input, status: "open" },
};

const render = (p: LessonPage = page) => parseHTML(`<html><body>${renderToStaticMarkup(
	<LessonPageView page={p} renderOpenActivity={(a) => <div data-testid="open-activity-stub">{a.toolCallId}</div>} renderSteer={(m) => <div data-testid="steer-stub">{m.id}</div>} onShowChat={() => {}} />,
)}</body></html>`).document;

describe("LessonPageView", () => {
	it("sections come in order, with the open activity inline after its section", () => {
		const doc = render();
		const order = [...doc.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid"));
		const idx = (t: string) => order.indexOf(t);
		assert.ok(idx("lesson-section") >= 0);
		assert.ok(idx("answered-card") > idx("lesson-section"));
		assert.ok(idx("lesson-tie-together") > idx("answered-card"));
		assert.ok(idx("open-activity-stub") > idx("lesson-tie-together"));
		const text = doc.body.textContent ?? "";
		assert.ok(text.indexOf("First section text.") < text.indexOf("A recap.") && text.indexOf("A recap.") < text.indexOf("Second section text."));
	});

	it("an answered activity shows the answer and the teacher's feedback", () => {
		const doc = render();
		assert.equal(doc.querySelectorAll('[data-testid="answered-card"]').length, 1);
		assert.match(doc.querySelector('[data-testid="lesson-feedback"]')?.textContent ?? "", /Close, but Mercury\./);
		assert.equal(doc.querySelectorAll('[data-testid="open-activity-stub"]').length, 1);
		assert.equal(doc.querySelector('[data-testid="steer-stub"]')?.textContent, "st", "a job delivery renders in its section");
		assert.equal(doc.querySelector('[data-testid="open-activity-stub"]')?.textContent, "q2");
	});

	it("the header shows course, lesson, section, minutes left and the map; the toggle is present", () => {
		const doc = render();
		const header = doc.querySelector('[data-testid="lesson-header"]')?.textContent ?? "";
		assert.match(header, /Astronomy/);
		assert.match(header, /Orbits/);
		assert.match(header, /Section 2/);
		assert.match(header, /31 min left/);
		assert.equal(doc.querySelector('[data-testid="lesson-map"] [aria-current="step"]')?.textContent, "Orbits");
		assert.ok(doc.querySelector('[data-testid="lesson-view-toggle"]'));
	});

	it("an empty page says the lesson is starting", () => {
		const doc = render({ header: { sectionNumber: 0 }, sections: [], orphanSteers: [] });
		assert.match(doc.body.textContent ?? "", /starting/i);
	});
});
