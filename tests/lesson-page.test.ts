/**
 * M05: projectLessonPage, the pure model of the lesson page (DESIGN 7.5). Fixture transcripts (native messages) project
 * to sections, each followed by its activity; answers and feedback sit in place; tie-togethers and the synthesis carry
 * a marker; the header carries the course, the lesson, the section you are on and the minutes left.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { projectLessonPage, projectLessonPageFromView } from "../src/core/lesson-page.ts";
import { SEND_TO_USER_TOOL } from "../src/core/native-messages.ts";

const words = (n: number, tag = "w") => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");
let n = 0;
const id = () => `m${++n}`;
const send = (text: string) => ({ type: "toolCall", id: `s${++n}`, name: SEND_TO_USER_TOOL, arguments: { message: text } });
const ask = (callId: string, question: string) => ({ type: "toolCall", id: callId, name: "quiz", arguments: { question, type: "check", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] } });
const assistant = (content: unknown[], stopReason = "toolUse") => ({ id: id(), role: "assistant", content, stopReason }) as never;
const answer = (callId: string, text: string) => ({ id: id(), role: "toolResult", toolCallId: callId, toolName: "quiz", content: [{ type: "text", text }], details: { answer: text }, isError: false }) as never;
const user = (text: string) => ({ id: id(), role: "user", content: text }) as never;

describe("projectLessonPage", () => {
	it("three sections, the first two answered with feedback, the last question open", () => {
		const page = projectLessonPage([
			assistant([send(words(400, "one")), ask("q1", "First?")]),
			answer("q1", "a"),
			assistant([send("Right, and note why."), send(words(500, "two")), ask("q2", "Second?")]),
			answer("q2", "b"),
			assistant([send(words(120, "fb")), send(words(450, "three")), ask("q3", "Third?")]),
		] as never, { course: "Linear Algebra", lessonId: "L2", lessonTitle: "Eigenvalues" });
		assert.equal(page.sections.length, 3);
		const [a, b, c] = page.sections;
		assert.match(a!.text, /^one0 /);
		assert.equal(a!.activity?.status, "answered");
		assert.equal(a!.activity?.toolCallId, "q1");
		assert.deepEqual(a!.activity?.answer, { answer: "a" });
		assert.equal(a!.activity?.feedback, "Right, and note why.");
		assert.match(b!.text, /^two0 /);
		assert.equal(b!.activity?.feedback?.startsWith("fb0"), true);
		assert.match(c!.text, /^three0 /);
		assert.equal(c!.activity?.status, "open");
		assert.equal(c!.activity?.feedback, undefined);
		assert.equal(page.header.course, "Linear Algebra");
		assert.equal(page.header.lessonTitle, "Eigenvalues");
		assert.equal(page.header.sectionNumber, 3);
		assert.equal(page.openActivity?.toolCallId, "q3");
	});

	it("a short repair after a wrong answer is feedback, not a section", () => {
		const page = projectLessonPage([
			assistant([send(words(500)), ask("q1", "Q?")]),
			answer("q1", "b"),
			assistant([send(words(90, "repair")), send(words(600, "next")), ask("q2", "Q2?")]),
		] as never);
		assert.equal(page.sections.length, 2);
		assert.match(page.sections[0]!.activity!.feedback!, /^repair0 /);
		assert.match(page.sections[1]!.text, /^next0 /);
	});

	it("tie-together and synthesis headings become markers", () => {
		const page = projectLessonPage([
			assistant([send(words(400)), ask("q1", "Q?")]),
			answer("q1", "a"),
			assistant([send("## What we have now\n" + words(100)), send(words(450, "after")), ask("q2", "Q2?")]),
			answer("q2", "a"),
			assistant([send("## Synthesis: the module\n" + words(600))]),
		] as never);
		assert.deepEqual(page.sections.map((s) => s.kind), ["section", "tie-together", "section", "synthesis"]);
		assert.equal(page.sections[1]!.activity, undefined);
		assert.equal(page.header.sectionNumber, 2, "markers are not counted as sections");
	});

	it("resumed after an abort: the aborted partial is dropped and teaching carries on", () => {
		const page = projectLessonPage([
			assistant([send(words(400, "one")), ask("q1", "Q?")]),
			answer("q1", "a"),
			assistant([send(words(300, "lost"))], "aborted"),
			user("continue"),
			assistant([send(words(500, "again")), ask("q2", "Q2?")]),
		] as never);
		assert.equal(page.sections.length, 2);
		assert.doesNotMatch(page.sections.map((s) => s.text).join(" "), /lost0/);
		assert.equal(page.sections[0]!.learner?.text, "continue");
		assert.match(page.sections[1]!.text, /^again0 /);
		assert.equal(page.openActivity?.toolCallId, "q2");
	});

	it("a section with no question yet is incomplete; no messages is an empty page", () => {
		const page = projectLessonPage([assistant([send(words(300))])] as never);
		assert.equal(page.sections.length, 1);
		assert.equal(page.sections[0]!.activity, undefined);
		assert.equal(page.openActivity, undefined);
		assert.deepEqual(projectLessonPage([]).sections, []);
	});

	it("the header counts the minutes left in the block and the map marks where you are", () => {
		const now = new Date(2026, 0, 2, 13, 7, 0);
		const lessons = [{ id: "L1", title: "A", status: "done" }, { id: "L2", title: "B", status: "doing" }, { id: "L3", title: "C", status: "todo" }] as const;
		const page = projectLessonPage([], { lessonId: "L2", lessons: [...lessons], blockEndMs: new Date(2026, 0, 2, 13, 45, 0).getTime(), now });
		assert.equal(page.header.minutesLeft, 38);
		assert.deepEqual(page.header.map?.map((l) => [l.id, l.here]), [["L1", false], ["L2", true], ["L3", false]]);
		const over = projectLessonPage([], { blockEndMs: new Date(2026, 0, 2, 13, 0, 0).getTime(), now });
		assert.equal(over.header.minutesLeft, undefined);
		assert.equal(over.header.pastBlock, true);
	});

	it("a background job's delivery sits in the section where it arrived, or at the end when there is none", () => {
		const steer = { id: "st1", role: "user", metadata: { subagentResult: {} }, parts: [{ type: "text", text: "demo ready" }, { type: "data-subagent-artifact", data: {} }] } as never;
		const text = (t: string) => ({ id: "a1", role: "assistant", parts: [{ type: "text", text: t }] }) as never;
		const early = projectLessonPageFromView([steer, text(words(300))]);
		assert.equal(early.sections.length, 1);
		assert.equal(early.orphanSteers.length, 1, "no section yet: end of page");
		const later = projectLessonPageFromView([text(words(300)), steer]);
		assert.equal(later.sections[0]!.steers.length, 1);
		assert.equal(later.orphanSteers.length, 0);
		assert.equal(later.sections[0]!.learner, undefined, "the steer text is not a learner message");
	});
});
