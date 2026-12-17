/**
 * Who does the work (docs/LESSON_ARCHITECTURE.md 14, 10 Nov 2026). In chat_mwao61zk_8dc68c14 the learner said "okay,
 * let's pick a paper" with the paper selection due in three days; the companion started a lesson whose topic was "show a
 * few candidates, help choose one, and draft the approval email", and the lesson dispatched research for six papers and
 * offered a choice card. User feedback: "that will be too much reliance on AI ... I'm the one that's supposed to go on the
 * internet and look up topics ... unless I had a couple of hours left". These guard the mechanisms under that doctrine:
 * where help starts (from the work's due time, raised by what the learner says), the brief's line and its read-back, the
 * research gate, the turn note, and the runbook's decision, ladder and stumble.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import { asksToDoTheirWork, DOES_THE_WORK_FROM, findsForThem, helpBriefLine, helpRungIn, helpTurn, rungForHours, statedDueAt, statedHoursLeft } from "../src/core/assistance.ts";
import { servedWork, sessionBrief } from "../src/core/session-brief.ts";
import { matchesLogistics } from "../src/core/lesson-logistics.ts";
import { runbookShapeProblems } from "../src/core/runbook-shape.ts";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import { estimateTokens } from "../src/core/context-pack.ts";
import { CARD_MAX_TOKENS, initialRunbookState, stepCard } from "../src/server/runbook-context.ts";
import { withLearnerWork } from "../src/agent/tools/learner-work.ts";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";

const HOUR = 3_600_000;
/** Tue 10 Nov 2026, 13:31 local: the live chat's moment. */
const NOW = new Date(2026, 10, 10, 13, 31).getTime();
const hoursFrom = (text: string) => { const at = statedDueAt(text, NOW); return at === undefined ? undefined : Math.round(((at - NOW) / HOUR) * 10) / 10; };

describe("where help starts follows the time left", () => {
	it("days away: they drive; hours away: part of it, then a worked step", () => {
		assert.deepEqual([100, 75.5, 48, 30, 24, 9, 8, 4, 3, 0.5, undefined].map(rungForHours), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 0]);
		assert.equal(DOES_THE_WORK_FROM, 3);
	});
	it("the brief's line names the rung, round-trips, and never says when anything is due", () => {
		for (const h of [80, 40, 20, 6, 2]) {
			const line = helpBriefLine({ title: "Assignment 2- Scientific papers (10p): Paper selection", hoursLeft: h }, { lesson: true });
			assert.equal(helpRungIn(`# From StudyFlow, the learner's planner\nBlock: 15:15-19:05.\n${line}\nCourse: MB.`), rungForHours(h));
			assert.doesNotMatch(line, /\b\d+\s*(?:h|hours?|days?)\b|\b20\d\d-\d\d-\d\d\b|\b(?:mon|tue|wed|thu|fri)\w*day\b/i);
			assert.equal(matchesLogistics(line), false);
		}
		assert.match(helpBriefLine({ title: "A2", hoursLeft: 80 }, { lesson: true }), /^Help starts at: they drive\. .*make each decision and do the work.*Never say when it is due\.$/);
		assert.match(helpBriefLine({ title: "A2", hoursLeft: 5 }, { lesson: true }), /^Help starts at: part of it\. .*candidates for them to judge.*Say once that time is short, never when it is due\.$/);
		assert.equal(helpRungIn("no line here"), undefined);
		assert.equal(helpRungIn(undefined), undefined);
	});
});

describe("what the learner says about when it is due", () => {
	it("reads a deadline only when a deadline word is there", () => {
		assert.equal(hoursFrom("it's due in 2 hours"), 2);
		assert.equal(hoursFrom("it's due in two hours"), 2);
		assert.equal(hoursFrom("I have to finish it in a couple of hours"), 2);
		assert.equal(hoursFrom("I only have 3 hours until the deadline"), 3);
		assert.equal(hoursFrom("in 2 hours it's due"), 2);
		assert.equal(hoursFrom("the deadline is two hours away"), 2);
		assert.equal(hoursFrom("the deadline is in 3 days"), 72);
		assert.equal(hoursFrom("lämnas in om två timmar"), 2);
		assert.equal(hoursFrom("it's due tonight"), 10.5);
		assert.equal(hoursFrom("I need to submit it today"), 10.5);
		assert.equal(hoursFrom("the deadline is tomorrow morning"), 19.5);
		assert.equal(hoursFrom("due tomorrow"), 34.5);
		assert.equal(hoursFrom("it's due Friday"), 82.5);
		// The block or the sitting is not the work's deadline, and words that only contain "due" are not one.
		for (const t of ["we have 20 minutes left", "I have two hours before I need to leave", "I'm done today", "residue in 2 hours", "it is overdue in 2 hours", "okay, let's pick a paper"]) assert.equal(hoursFrom(t), undefined, t);
	});
	it("the newest statement counts, from when it was said, and a long-past one is history", () => {
		const said = (content: string, ago: number) => ({ role: "user", content, timestamp: NOW - ago * HOUR });
		assert.equal(statedHoursLeft([said("it's due Friday", 5), said("wait, it's due in 3 hours", 1)], NOW), 2);
		assert.equal(statedHoursLeft([said("it's due in 3 hours", 1), said("ok", 0)], NOW), 2);
		assert.equal(statedHoursLeft([said("it's due in 2 hours", 20)], NOW), undefined);
		assert.equal(statedHoursLeft([{ role: "assistant", content: "due in 2 hours" }], NOW), undefined);
	});
	it("knows a request to have their work done from a request for legwork or for the options", () => {
		for (const t of ["can you just find me some papers", "pick one for me", "write the email for me", "you choose the topic", "do it for me", "find me a paper on exploration", "hitta en artikel åt mig"]) assert.equal(asksToDoTheirWork(t), true, t);
		for (const t of ["can you look up the slide for me", "can you find the assignment brief", "give me some options", "what are my options", "do you have time for me", "can you explain this for me", "okay, let's pick a paper"]) assert.equal(asksToDoTheirWork(t), false, t);
	});
});

describe("one turn: the brief, raised by their word", () => {
	const brief = (h: number) => `# From StudyFlow\n${helpBriefLine({ title: "A2", hoursLeft: h }, { lesson: true })}`;
	it("takes the brief's rung, with nothing to say when nothing changed", () => {
		const calm = helpTurn({ context: brief(80), messages: [{ role: "user", content: "okay, let's pick a paper", timestamp: NOW }], nowMs: NOW });
		assert.deepEqual({ base: calm.base, rung: calm.rung, from: calm.from, lines: calm.lines }, { base: 0, rung: 0, from: "brief", lines: [] });
		const none = helpTurn({ messages: [], nowMs: NOW });
		assert.deepEqual({ base: none.base, rung: none.rung, from: none.from, lines: none.lines }, { base: 0, rung: 0, from: "default", lines: [] });
	});
	it("\"it's due in 2 hours\" raises it at once and says so; a later date they mention never lowers it", () => {
		const up = helpTurn({ context: brief(80), messages: [{ role: "user", content: "wait, it's due in 2 hours actually", timestamp: NOW }], nowMs: NOW });
		assert.equal(up.base, 4);
		assert.equal(up.from, "said");
		assert.match(up.lines.join("\n"), /help starts at a worked step now\. No planned stumbles/);
		const down = helpTurn({ context: brief(5), messages: [{ role: "user", content: "the other one is due Friday", timestamp: NOW }], nowMs: NOW });
		assert.equal(down.base, 3);
		assert.deepEqual(down.lines, []);
	});
	it("asked to do their work with days left: one clause of why, then one rung more help; with hours left, nothing to hold back", () => {
		const ask = (h: number) => helpTurn({ context: brief(h), messages: [{ role: "user", content: "can you just find me some papers", timestamp: NOW }], nowMs: NOW });
		assert.match(ask(80).lines.join("\n"), /No lecture: one plain clause of why, then one rung more help/);
		assert.deepEqual(ask(5).lines, []);
	});
});

describe("the work a session serves", () => {
	const MB = [
		{ title: "Digital tentamen Inspera", dueAtMs: NOW + 1500 * HOUR },
		{ title: "Assignment 2- Scientific papers (10p)", dueAtMs: NOW + 75 * HOUR },
		{ title: "Assignment 1- Basic ROS (10 p)", dueAtMs: NOW + 400 * HOUR },
		{ title: "Assignment 2- Scientific papers (10p): Paper selection", dueAtMs: NOW + 75 * HOUR },
	];
	it("the live case: the lesson's title names Assignment 2, and the paper selection is the closest fit", () => {
		assert.deepEqual(servedWork(MB, ["Assignment 2 paper pick: a short email, not 15 hours"], NOW), { title: "Assignment 2- Scientific papers (10p): Paper selection", dueAtMs: NOW + 75 * HOUR });
	});
	it("matches by shared words without a number, never by one word alone, and skips work long past", () => {
		assert.equal(servedWork([{ title: "Shader pipeline report", daysLeft: 1 }], ["Writing the shader pipeline report"], NOW)?.title, "Shader pipeline report");
		assert.equal(servedWork([{ title: "Shader pipeline report", daysLeft: 1 }], ["Shader basics"], NOW), undefined);
		assert.equal(servedWork([{ title: "Lab 3 ROS topics", dueAtMs: NOW + 10 * HOUR }], ["Laboration 3"], NOW)?.title, "Lab 3 ROS topics");
		assert.equal(servedWork([{ title: "Assignment 2", dueAtMs: NOW - 30 * HOUR }], ["Assignment 2"], NOW), undefined);
		assert.equal(servedWork(MB, [undefined, ""], NOW), undefined);
	});
	it("the brief carries the help line only for dated work it serves", () => {
		const now = new Date(NOW);
		const out = sessionBrief({ lesson: true, course: { name: "MB" }, serves: { title: "Assignment 2- Scientific papers (10p): Paper selection", dueAtMs: NOW + 75 * HOUR } }, now);
		assert.match(out, /^Help starts at: they drive\./m);
		assert.equal(helpRungIn(out), 0);
		assert.doesNotMatch(sessionBrief({ lesson: true, course: { name: "MB" } }, now), /Help starts at/);
		assert.equal(helpRungIn(sessionBrief({ course: { name: "MB" }, serves: { title: "Lab 2", dueAtMs: NOW + 2 * HOUR } }, now)), 4);
	});
});

type Result = { isError?: boolean; content: { text: string }[] };
const fakeResearch = () => {
	const calls: unknown[] = [];
	const tool = {
		name: "research",
		label: "research",
		description: "Dispatch a background web-research agent.",
		parameters: { type: "object", properties: { question: { type: "string" }, context: { type: "string" } }, required: ["question"] },
		execute: async (_id: string, input: unknown) => { calls.push(input); return { content: [{ type: "text", text: "Dispatched." }], details: null }; },
	};
	return { tool, calls };
};
const run = (tool: unknown, args: Record<string, unknown>) => (tool as { execute: (...a: unknown[]) => Promise<Result> }).execute("r1", args, undefined, undefined);

describe("research in a lesson keeps their search theirs", () => {
	const SIX = "List 6 well-known, real scientific papers published 2021-2026 (with exact title, authors, year, and a working link such as arXiv) on reinforcement learning for mobile robots.";
	it("adds a required `for` and says when a call for them may run", () => {
		const { tool } = fakeResearch();
		const wrapped = withLearnerWork(tool as never, () => 0) as unknown as { parameters: { properties: Record<string, unknown>; required: string[] }; description: string };
		assert.ok(wrapped.parameters.properties.question && wrapped.parameters.properties.for);
		assert.ok(wrapped.parameters.required.includes("for") && wrapped.parameters.required.includes("question"));
		assert.match(wrapped.description, /research briefs you or checks what they found/);
	});
	it("with days left, a call for them, or one that collects candidates whatever its label, is refused with what to do instead", async () => {
		const { tool, calls } = fakeResearch();
		const wrapped = withLearnerWork(tool as never, () => 0);
		for (const args of [{ question: "Recent papers on frontier exploration", for: "them" }, { question: SIX, for: "me" }, { question: "Which paper?", context: "A master's student must pick one paper for a course presentation.", for: "check" }]) {
			const r = await run(wrapped, args);
			assert.equal(r.isError, true);
			assert.match(r.content[0]!.text, /Not dispatched: .*Step them through it instead: the decision in front of them, its options and what each means/);
		}
		assert.equal(calls.length, 0);
	});
	it("briefing yourself or checking what they found runs, without the extra field; with hours left a call for them runs too", async () => {
		const { tool, calls } = fakeResearch();
		assert.equal((await run(withLearnerWork(tool as never, () => 0), { question: "Verify that 'Robot Operating System 2: Design, architecture, and uses in the wild' is Science Robotics 2022.", for: "check" })).isError, undefined);
		assert.equal((await run(withLearnerWork(tool as never, () => 1), { question: "What is the latest stable ROS 2 release?", context: "for the lesson", for: "me" })).isError, undefined);
		assert.equal((await run(withLearnerWork(tool as never, () => 3), { question: SIX, for: "them" })).isError, undefined);
		assert.deepEqual(calls[1], { question: "What is the latest stable ROS 2 release?", context: "for the lesson" });
		assert.equal(calls.length, 3);
		assert.equal(findsForThem("What is the latest stable sigma.js version?"), false);
	});
	it("the teacher's lesson gets the gated tool and the turn note; a loose chat keeps the plain tool", () => {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const sessionContext = `# Where you are\n${helpBriefLine({ title: "A2", hoursLeft: 80 }, { lesson: true })}`;
		const messages = [{ role: "user", content: "can you just find me some papers", timestamp: Date.now() }];
		const lesson = createTeacherAgent(undefined, { engine, lessonSession: true, messages: messages as never, sessionContext, tools: { research: fakeResearch().tool as never } }) as unknown as { state: { systemPrompt: string; tools: { name: string; parameters: { properties: Record<string, unknown> } }[] } };
		assert.ok(lesson.state.tools.find((t) => t.name === "research")!.parameters.properties.for);
		assert.match(lesson.state.systemPrompt, /# This turn\n[\s\S]*They asked you to do their work for them/);
		const loose = createTeacherAgent(undefined, { engine, messages: messages as never, tools: { research: fakeResearch().tool as never } }) as unknown as { state: { systemPrompt: string; tools: { name: string; parameters: { properties: Record<string, unknown> } }[] } };
		assert.equal(loose.state.tools.find((t) => t.name === "research")!.parameters.properties.for, undefined);
		assert.doesNotMatch(loose.state.systemPrompt, /They asked you to do their work/);
		// Not a lesson by the session test (a topic bound beside a course's next lesson), but its brief names the work it serves.
		const serving = createTeacherAgent(undefined, { engine, messages: messages as never, sessionContext, tools: { research: fakeResearch().tool as never } }) as unknown as { state: { tools: { name: string; parameters: { properties: Record<string, unknown> } }[] } };
		assert.ok(serving.state.tools.find((t) => t.name === "research")!.parameters.properties.for);
	});
});

describe("the runbook steps them through it", () => {
	const rb = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
	const work = {
		help: "nudge",
		ladder: ["Which of the four questions would you read about for a week?", "Each question maps to a part of the course: SLAM, planning, exploration, ROS 2.", "Here is how one topic narrows to a search phrase; now do yours.", "Watch me pick between two topics on a similar course, reasons aloud; then you pick."],
		decision: { what: "the topic the paper is about", options: [{ option: "Exploration", means: "Assignment 3's own problem, with RL papers to find" }, { option: "ROS 2 architecture", means: "safe and close to the labs" }, { option: "A topic outside the course", means: "fails the approval", poor: "the email has to say how it relates to the course" }] },
		stumble: { trap: "pick a 40-page survey", debrief: "what made it hard to present in ten minutes, and how a method paper differs" },
	};
	it("checks the fields when given, and asks nothing of a step without them", () => {
		const r = rb();
		assert.deepEqual(runbookShapeProblems(r), []);
		Object.assign(r.steps[0]!, work);
		assert.deepEqual(runbookShapeProblems(r), []);
		Object.assign(r.steps[0]!, { help: "lots", ladder: ["only one"], decision: { what: "x", options: [{ option: "a", means: "b" }] }, stumble: { trap: "t" } });
		const problems = runbookShapeProblems(r).join("\n");
		for (const re of [/help must be one of drive, nudge, pointer, partial, worked/, /ladder must be 2 to 4 lines/, /decision must be .* 2 to 5 options/, /stumble must be \{ trap, debrief \}/]) assert.match(problems, re);
	});
	it("a task's steps may form a tree, and an explored mistake may send them back: both name real steps", () => {
		const r = rb();
		const [a, b] = [r.steps[0]!, r.steps[1]!];
		Object.assign(b, { parent: a.id, stumble: { trap: "pick a survey", debrief: "why it is hard to present", backTo: a.id } });
		assert.deepEqual(runbookShapeProblems(r), []);
		assert.match(stepCard(r, { ...initialRunbookState(r), at: b.id }), new RegExp(`Then back to ${a.id}\\.`));
		Object.assign(b, { parent: "s99", stumble: { trap: "t", debrief: "d", backTo: "nowhere" } });
		const problems = runbookShapeProblems(r).join("\n");
		assert.match(problems, /parent must be the id of another step/);
		assert.match(problems, /stumble\.backTo must be the id of a step/);
		Object.assign(b, { parent: b.id, stumble: undefined });
		assert.match(runbookShapeProblems(r).join("\n"), /parent must be the id of another step/);
	});
	it("the step card shows the decision as theirs, the ladder, and the stumble with its debrief, within the cap and with no dates", () => {
		const r = rb();
		Object.assign(r.steps[0]!, work);
		const card = stepCard(r, initialRunbookState(r));
		assert.match(card, /^DECIDE \(theirs; if their message already makes the choice, take it \(confirm in a clause\) and go on, never lay the options out again; otherwise ask their take first, then name these options by what each means, only these; never choose for them; a \[poor\] note is for the debrief after they chose and tried, never said before\): the topic the paper is about\. Exploration: .* \[poor: the email has to say how it relates to the course\]/m);
		assert.match(card, /^HELP from a nudge \(higher when "Help starts at" is higher\), up one rung at a time: 1\) Which of the four questions/m);
		assert.match(card, /^STUMBLE \(only while room and load allow\): let them pick a 40-page survey\. Debrief: /m);
		assert.ok(estimateTokens(card) <= CARD_MAX_TOKENS);
		assert.doesNotMatch(card, /\b20\d\d-\d\d-\d\d\b/);
		assert.doesNotMatch(stepCard(rb(), initialRunbookState(rb())), /^(?:DECIDE|HELP|STUMBLE)/m);
	});
});
