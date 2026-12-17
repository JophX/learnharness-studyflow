/**
 * M01: the session brief. The pure formatter (src/core/session-brief.ts) at a fixed time, and one handler turn
 * with a faux engine whose captured system prompt carries the brief (pattern: tests/chat-flow.test.ts).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { assignmentLabel, findAssignmentText, sessionBrief } from "../src/core/session-brief.ts";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { handleChatRequest } from "../src/server/chat-handler.ts";
import { setStudyflowReader } from "../src/server/session-brief.ts";
import { runningTurn } from "../src/server/turn-runs.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

// Local time on purpose: the formatter counts on the local calendar.
const NOW = new Date(2026, 0, 2, 13, 7, 0); // Fri 2 Jan 2026 13:07
const at = (h: number, m: number) => new Date(2026, 0, 2, h, m, 0).getTime();
const BLOCK = { title: "Exam MATRIS - concept review", startMs: at(13, 0), endMs: at(13, 45) };

describe("assignment sheet in the brief", () => {
	const slides = "## ASSIGNMENT 1 (page 9)\n\n- Lab thing\n\n## ASSIGNMENT 2 (page 14)\n\n# SCIENTIFIC PAPERS (10P)\n\n- Read a paper\n- Approved by Nov 13\n\n## ASSIGNMENT 3 (page 15)\n\n- Other";
	it("names the numbered work from a block title", () => {
		assert.equal(assignmentLabel("Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection")?.num, "2");
		assert.equal(assignmentLabel("Deep Work · MB: Paper selection"), undefined);
	});
	it("finds the section up to the next assignment, and loads it into the brief", () => {
		const hit = findAssignmentText([{ title: "Slides", text: slides }], "MB: Assignment 2- Scientific papers");
		assert.match(hit!.text, /Approved by Nov 13/);
		assert.doesNotMatch(hit!.text, /Other|Lab thing/);
		const out = sessionBrief({ assignment: { label: "Assignment 2", doc: hit!.doc, text: hit!.text } }, NOW);
		assert.match(out, /requirements for Assignment 2, verbatim from "Slides"[\s\S]*Approved by Nov 13/);
	});
	it("no document holding it says so plainly and forbids narrating a search", () => {
		assert.equal(findAssignmentText([{ title: "Slides", text: "## Lecture 1" }], "Assignment 2"), undefined);
		const out = sessionBrief({ assignment: { label: "Assignment 2" } }, NOW);
		assert.match(out, /holds no copy of the Assignment 2 sheet[\s\S]*do not narrate/);
	});
});

describe("sessionBrief (pure)", () => {
	it("no StudyFlow gives an empty brief", () => {
		assert.equal(sessionBrief({}, NOW), "");
		assert.equal(sessionBrief({ deadlines: [] }, NOW), "");
	});

	it("block minutes left at a fixed time, the work and its phase from the block title", () => {
		const out = sessionBrief({ block: BLOCK, work: { taskId: "T93", title: "Exam MATRIS" } }, NOW);
		assert.match(out, /Block: 13:00-13:45, 38 min left\./);
		assert.match(out, /Work: "Exam MATRIS" \(StudyFlow task T93\), phase: concept review/);
	});

	it("a block title naming no phase leaves the phase out; a block that is over has no minutes left", () => {
		const plain = sessionBrief({ block: { title: "Study", startMs: at(13, 0), endMs: at(13, 45) }, work: { taskId: "T1", title: "Study" } }, NOW);
		assert.doesNotMatch(plain, /phase/);
		const over = sessionBrief({ block: { title: "Study", startMs: at(11, 0), endMs: at(11, 45) } }, NOW);
		assert.doesNotMatch(over, /min left/);
	});

	it("exam days count calendar days, not hours", () => {
		const late = new Date(2026, 0, 2, 23, 59, 0);
		assert.match(sessionBrief({ course: { name: "Linear Algebra", examDate: "2026-01-14" } }, late), /Course: Linear Algebra\. Exam 14 Jan \(in 12 days\)\./);
		assert.match(sessionBrief({ course: { name: "LA", examDate: "2026-01-03" } }, late), /\(in 1 day\)/);
		assert.match(sessionBrief({ course: { name: "LA", examDate: "2026-01-02" } }, late), /\(today\)/);
	});

	it("an exam already past is left out", () => {
		assert.doesNotMatch(sessionBrief({ course: { name: "LA", examDate: "2025-12-20" } }, NOW), /Exam/);
	});

	it("deadlines outside the next 14 days are excluded, the rest sorted with weekday", () => {
		const out = sessionBrief({
			deadlines: [
				{ title: "Lab 1", date: "2026-01-05" },
				{ title: "Assignment 2", date: "2026-01-04" },
				{ title: "Report", date: "2026-01-16" },
				{ title: "Too far", date: "2026-01-17" },
				{ title: "Old", date: "2026-01-01" },
			],
		}, NOW);
		assert.match(out, /Next 14 days: Assignment 2 \(Sun\), Lab 1 \(Mon\), Report \(Fri\)\./);
		assert.doesNotMatch(out, /Too far|Old/);
		assert.equal(sessionBrief({ deadlines: [{ title: "Too far", date: "2026-01-17" }] }, NOW), "");
	});

	it("why this now comes only from data: work due within 14 days", () => {
		assert.match(sessionBrief({ work: { title: "Assignment 2", daysLeft: 2 } }, NOW), /Why this now: "Assignment 2" is due in 2 days\./);
		assert.doesNotMatch(sessionBrief({ work: { title: "Assignment 2" } }, NOW), /Why this now/);
	});
});

describe("a lesson's brief carries no dates (LESSON_ARCHITECTURE 6, item 4)", () => {
	const input = {
		lesson: true,
		block: BLOCK,
		work: { taskId: "T93", title: "Assignment 2", daysLeft: 2 },
		course: { name: "Computer Graphics", examDate: "2026-01-14" },
		deadlines: [{ title: "Lab 1", date: "2026-01-05" }, { title: "Assignment 2", date: "2026-01-04" }],
	};
	it("drops the exam countdown, Next N days and the due-in line; keeps the block minutes and the graded-work flag", () => {
		const out = sessionBrief(input, NOW);
		assert.doesNotMatch(out, /Exam \d|Next 14 days|in \d+ days?|due in|Why this now/);
		assert.match(out, /Block: 13:00-13:45, 38 min left\./);
		assert.match(out, /Work: "Assignment 2" \(StudyFlow task T93\)/);
		assert.match(out, /Graded work: "Assignment 2"/);
		assert.match(out, /Course: Computer Graphics\./);
	});
	it("the same input outside a lesson keeps every date (the companion and the planner)", () => {
		const out = sessionBrief({ ...input, lesson: false }, NOW);
		assert.match(out, /Exam 14 Jan \(in 12 days\)/);
		assert.match(out, /Next 14 days: Assignment 2 \(Sun\), Lab 1 \(Mon\)/);
		assert.match(out, /Why this now: "Assignment 2" is due in 2 days/);
	});
});

describe("session brief in a turn", () => {
	const made: string[] = [];
	after(() => {
		setStudyflowReader(null);
		for (const id of made) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
	});

	it("a chat with a StudyFlow target gets the brief in its system prompt", async () => {
		const prompts: string[] = [];
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
		// The faux response factory sees only the messages; the wrapped stream function sees the whole request, whose leading system message is the prompt.
		const streamFn: typeof faux.streamSimple = (model, context, options) => { prompts.push(JSON.stringify(context.messages)); return faux.streamSimple(model, context, options); };
		const engine = { model: faux.getModel(), streamFn };
		const today = new Date();
		const start = new Date(today); start.setMinutes(today.getMinutes() - 5, 0, 0);
		const end = new Date(today); end.setMinutes(today.getMinutes() + 40, 0, 0);
		setStudyflowReader(async () => ({
			connected: true, ok: true, outbox: 0, courses: ["MATRIS"], courseFolders: {}, exams: [],
			blocks: [{ id: "B1", title: "Exam MATRIS - concept review", course: "MATRIS", startMs: start.getTime(), endMs: end.getTime(), durationMin: 45, taskId: "T93", kind: "study", isPast: false, isActive: true }],
			work: [{ taskId: "T93", course: "MATRIS", title: "Exam MATRIS" }],
		}));
		const chat = chatStore.createChat("brief test");
		made.push(chat.id);
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.patchChat(chat.id, { studyflow: { taskId: "T93", blockId: "B1", course: "MATRIS" } });
		assert.deepEqual(chatStore.getChat(chat.id)!.studyflow, { taskId: "T93", blockId: "B1", course: "MATRIS" });
		const req = new Request("http://test/api/chat", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "start" } }),
		});
		const ack = await handleChatRequest(req, (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages, sessionContext: opts.sessionContext }));
		assert.equal(ack.status, 200);
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.equal(prompts.length, 1);
		assert.match(prompts[0]!, /Work: \\"Exam MATRIS\\" \(StudyFlow task T93\), phase: concept review/);
		assert.match(prompts[0]!, /Block: \d\d:\d\d-\d\d:\d\d, \d+ min left\./);
	});
});
