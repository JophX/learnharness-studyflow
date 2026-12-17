/**
 * The course check stays on one conversation (13 Nov, the Mobile Robotics check: "Why are we jumping around?"):
 * every knowledge question spends the budget, whatever unit it was on (A); a question on another strand than probe_next's pick
 * is refused once (B); the map the learner sees names each topic in plain words; the ladder is resent only when something outside
 * this check changed; and the check never says it is ending.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-strand-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { knowCheckStep, checkMap } = await import("../src/store/know-check.ts");
const { nextQuestion, replay, questionsSpent, topicLabel, topicStatuses, DEFAULT_BUDGET } = await import("../src/core/know-check.ts");
const { askedSinceProbe, checkAskRefusal, courseCheckGate, ladderSend, probeDoneTool, questionUnits, questionsInCheck, strandRefusal, withCheckAskGuard, withStrandGuard } = await import("../src/agent/tools/probe.ts");
const { readAssessment } = await import("../src/store/learner.ts");
const { createDeliveryGuard, sendToUserTool } = await import("../src/agent/tools/send-to-user.ts");
const { matchesCheckEndTalk } = await import("../src/core/lesson-logistics.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const FOLDER = "mbx";
const dir = path.join(PATHS.data, "exams", FOLDER);
fs.mkdirSync(dir, { recursive: true });
const skills = [
	{ id: "sensors-laser", name: "Describe robot sensors and the laser scanner", prerequisites: [] },
	{ id: "ros-concepts", name: "Explain ROS2 nodes, topics, services, actions and parameters", prerequisites: [] },
	{ id: "pure-pursuit", name: "Apply the pure pursuit algorithm", prerequisites: [] },
	{ id: "rrt", name: "Explain and run the RRT algorithm", prerequisites: [] },
];
fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder: FOLDER, draft: false, skills: skills.map((s) => ({ ...s, description: "", sources: [] })), updatedAt: "now" }));

const call = (name: string, args: Record<string, unknown>, id = `c${Math.random()}`) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const result = (toolName: string, text = "{\"kind\":\"explain\",\"text\":\"an answer\"}", isError = false) => ({ role: "toolResult", toolName, content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

describe("A: every knowledge question spends the budget", () => {
	it("counts the answered quizzing calls in the chat, never a refused one or an ask", () => {
		const msgs = [call("recall", { question: "q1" }), result("recall"), call("probe_next", {}), result("probe_next", "{}"), call("recall", { question: "q2" }), result("recall", "Invalid", true), call("ask_user_question", { question: "when?" }), result("ask_user_question"), call("probe", { question: "q3" }), result("probe")];
		assert.equal(questionsInCheck(msgs as never), 2);
	});
	it("the budget stops on questions asked, though none was credited on the chosen unit", () => {
		const units = skills.map((s) => ({ ...s, weight: 1, applies: false }));
		const state = replay(units, {}, []);
		assert.equal(questionsSpent(state, 0), 0);
		assert.equal(nextQuestion(units, state, { budget: 3, asked: 2 }).stop, false);
		assert.deepEqual(nextQuestion(units, state, { budget: 3, asked: 3 }), { stop: true, reason: "budget" });
	});
	it("probe_next's step reports the transcript count and stops at the default budget", () => {
		const step = knowCheckStep(FOLDER, [], { credits: [{ unit: "pure-pursuit", level: "explain", ok: false }], questions: 15 });
		assert.equal(step.asked, 15, "15 questions asked is 15, not the 1 unit credited as asked");
		assert.equal(knowCheckStep(FOLDER, [], { questions: DEFAULT_BUDGET }).question.stop, true);
	});
});

describe("B: the question stays on probe_next's strand", () => {
	const pending = { unit: "sensors-laser", name: "Describe robot sensors and the laser scanner" };
	it("passes the chosen strand by id or by name, and the opening overview before any question", () => {
		assert.equal(strandRefusal({ strand: "sensors-laser", pending, asked: 4 }), null);
		assert.equal(strandRefusal({ strand: "describe robot sensors and the laser scanner", pending, asked: 4 }), null);
		assert.equal(strandRefusal({ strand: "overview", asked: 0 }), null);
	});
	it("refuses another strand, a missing one, an overview later on, and anything after the stop, saying what to ask", () => {
		const off = strandRefusal({ strand: "ros-concepts", pending, asked: 7 })!;
		assert.match(off, /probe_next chose Describe robot sensors and the laser scanner/);
		assert.match(off, /strand "sensors-laser"/);
		assert.match(off, /pick/);
		assert.match(strandRefusal({ pending, asked: 7 })!, /strand "sensors-laser"/);
		assert.match(strandRefusal({ strand: "overview", pending, asked: 3 })!, /only the opening question/);
		assert.match(strandRefusal({ strand: "sensors-laser", done: true, asked: 20 })!, /probe_done/);
	});
	it("the guard reads the pick probe_next saved, refuses once per turn, then lets the call through", async () => {
		knowCheckStep(FOLDER, [], { pick: "ros-concepts" });
		let ran = 0;
		const tool = { name: "recall", label: "recall", description: "", parameters: {}, execute: async () => { ran++; return { content: [], details: null }; } };
		const guarded = withStrandGuard(tool as any, { folder: FOLDER, messages: () => [call("recall", { question: "q1", strand: "overview" }), result("recall")] as never });
		const refused = (await guarded.execute("t1", { question: "Path tracking?", correctAnswer: "x", strand: "pure-pursuit" } as never, undefined)) as { isError?: boolean; content: { text: string }[] };
		assert.equal(refused.isError, true);
		assert.match(refused.content[0]!.text, /strand "ros-concepts"/);
		assert.equal(ran, 0);
		await guarded.execute("t2", { question: "Path tracking?", correctAnswer: "x", strand: "pure-pursuit" } as never, undefined);
		assert.equal(ran, 1, "asked again: it goes through, so the guard never locks the check");
		const fresh = withStrandGuard(tool as any, { folder: FOLDER, messages: () => [] as never });
		await fresh.execute("t3", { question: "Topics or actions?", correctAnswer: "x", strand: "ros-concepts" } as never, undefined);
		assert.equal(ran, 2, "on the chosen strand: asked at once");
	});
	it("a question carrying the strand counts as asking that unit, whatever its words", () => {
		const msgs = [result("probe_next", "{}"), call("recall", { question: "Which ROS mechanism fits each?", strand: "sensors-laser" })];
		assert.equal(askedSinceProbe(msgs as never, "Describe robot sensors and the laser scanner", "sensors-laser"), true);
		assert.equal(askedSinceProbe(msgs as never, "Explain the RRT algorithm", "rrt"), false);
	});
});

describe("the unit a question was on is asked, whatever the report marked", () => {
	it("the live sequence: an off-strand path-tracking question is never asked again (13 Nov, question 7 then ~19)", () => {
		const F = "mbq";
		const d = path.join(PATHS.data, "exams", F);
		fs.mkdirSync(d, { recursive: true });
		const map = [
			{ id: "sensors-laser", name: "Describe robot sensors and the laser scanner", prerequisites: [] },
			{ id: "follow-the-carrot", name: "Apply the follow-the-carrot path tracking algorithm", prerequisites: [] },
			{ id: "pure-pursuit", name: "Apply the pure pursuit algorithm", prerequisites: ["follow-the-carrot"] },
			{ id: "pure-pursuit-lookahead", name: "Discuss the effect of the lookahead distance and compare path trackers", prerequisites: ["pure-pursuit"] },
			{ id: "ros-concepts", name: "Explain ROS2 nodes, topics, services, actions and parameters", prerequisites: [] },
		];
		fs.writeFileSync(path.join(d, "skill-map.json"), JSON.stringify({ version: 1, folder: F, draft: false, skills: map.map((s) => ({ ...s, description: "", sources: [] })), updatedAt: "now" }));
		// probe_next chose the laser scanner; the tutor asked path tracking instead, with no strand (the legacy record).
		knowCheckStep(F, [], { pick: "sensors-laser" });
		const msgs = [result("probe_next", "{}"), call("recall", { question: "The robot sits a bit off its path. Which way do you steer, and what does a short or long look-ahead change?", correctAnswer: "carrot" }, "q7"), { ...result("recall"), toolCallId: "q7" }];
		const credits = [{ unit: "follow-the-carrot", level: "explain" as const, ok: false, note: "said they do not know" }, { unit: "pure-pursuit", level: "explain" as const, ok: false }, { unit: "pure-pursuit-lookahead", level: "explain" as const, ok: false }];
		assert.deepEqual(questionUnits(msgs as never, credits), [{ unit: "follow-the-carrot", level: "explain" }]);
		const step = knowCheckStep(F, [], { credits, askedOn: questionUnits(msgs as never, credits), questions: questionsInCheck(msgs as never), pendingAsked: () => false });
		assert.ok(step.state.askedExplain.has("follow-the-carrot"), "the unit the question was on is asked");
		assert.ok(!step.question.stop && !(step.question.kind === "explain" && step.question.unit === "follow-the-carrot"), "never chosen again to explain");
		if (!step.question.stop) assert.ok(!step.question.candidates.includes("follow-the-carrot"));
		// The next report, with the question carrying its strand: that strand is the unit asked, not the report's first credit.
		const later = [...msgs, call("probe_next", { credits }), result("probe_next", "{}"), call("recall", { question: "Topics or actions?", correctAnswer: "x", strand: "ros-concepts" }, "q8"), { ...result("recall"), toolCallId: "q8" }];
		assert.deepEqual(questionUnits(later as never, [{ unit: "sensors-laser", level: "recall", ok: true } as never]).at(-1), { unit: "ros-concepts", level: "explain" });
	});
});

describe("the course map the learner sees", () => {
	it("names each topic without the study verb", () => {
		assert.equal(topicLabel("Explain ROS2 nodes, topics, services, actions and parameters"), "ROS2 nodes, topics, services, actions and parameters");
		assert.equal(topicLabel("Discuss the effect of the lookahead distance and compare path trackers"), "Effect of the lookahead distance");
		assert.equal(topicLabel("Convert between robot and world coordinate systems"), "Robot and world coordinate systems");
		assert.equal(topicLabel("caches"), "Caches");
	});
	it("marks a topic by its own answers: not yet, holds, partly, new", () => {
		const units = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }].map((u) => ({ ...u, name: u.id, prerequisites: [], weight: 1, applies: false }));
		const credits = [{ unit: "b", level: "explain" as const, ok: true, asked: true }, { unit: "c", level: "recall" as const, ok: true }, { unit: "c", level: "explain" as const, ok: false }, { unit: "d", level: "explain" as const, ok: false }];
		const s = topicStatuses(units, replay(units, {}, credits), credits);
		assert.deepEqual(s, { a: "not-yet", b: "holds", c: "partly", d: "new" });
	});
	it("lists the course's topics in course order with the current one", () => {
		const m = checkMap(FOLDER);
		assert.deepEqual(m.topics.map((t) => t.id), skills.map((s) => s.id));
		assert.ok(m.topics.every((t) => !/^(Explain|Describe|Apply)\b/.test(t.label)));
	});
});

describe("the ladder is resent only when something outside this check changed", () => {
	it("this course's own lines and the live percentages do not resend it; another course's change does", async () => {
		let read = { items: [], block: "elsewhere A\n- unit: UNKNOWN", outside: "elsewhere A" };
		const msgs: unknown[] = [];
		const ctx = { ladder: async () => read, messages: () => msgs as never };
		const first = await ladderSend(ctx, "mb");
		assert.ok(first.ladder);
		msgs.push(result("probe_next", JSON.stringify({ ladderDigest: first.ladderDigest })));
		read = { items: [], block: "elsewhere A\n- unit: FAMILIAR, 1 of 1 judged answer right", outside: "elsewhere A" };
		assert.equal((await ladderSend(ctx, "mb")).ladder, undefined);
		read = { items: [], block: "elsewhere B\n- unit: FAMILIAR", outside: "elsewhere B" };
		assert.equal((await ladderSend(ctx, "mb")).ladder, read.block);
	});
});

describe("the check never says it is ending", () => {
	it("holds the live chat's wrap-up lines, not a look back at the question before", () => {
		for (const t of ["Last stretch is sensors: sonar versus laser.", "Wrapping up the picture now.", "One last kind of thing, using the statistics you've done."]) assert.equal(matchesCheckEndTalk(t), true, t);
		for (const t of ["That last question was clumsy, my fault.", "Earlier you reached for A*.", "You are almost there with the formula."]) assert.equal(matchesCheckEndTalk(t), false, t);
	});
});

describe("the check ends itself, and on the learner's word", () => {
	const answered = (tool: string, id: string, args: Record<string, unknown>, text = "{\"kind\":\"explain\",\"text\":\"I don't know\"}") => [call(tool, args, id), { ...result(tool, text), toolCallId: id }];
	const transcript = () => [
		{ role: "user", content: "Find out what I already know in Mobile Robotics, so my plan starts where I am." },
		call("probe_next", { history: { status: "new" } }), result("probe_next", "{\"stop\":false}"),
		...answered("recall", "a1", { question: "q1", correctAnswer: "x", strand: "overview" }),
		...answered("recall", "a2", { question: "q2", correctAnswer: "x", strand: "sensors-laser" }),
		...answered("recall", "a3", { question: "q3", correctAnswer: "x", strand: "ros-concepts" }),
		call("probe_next", { credits: [] }), result("probe_next", "{\"stop\":false}"),
	];
	it("never asks them whether to go on once the check has their facts", () => {
		assert.equal(checkAskRefusal({ probed: false, history: false }), null, "the one-time facts, before the check starts");
		assert.equal(checkAskRefusal({ probed: true, history: false }), null, "facts still missing");
		assert.match(checkAskRefusal({ probed: true, history: true })!, /never ask them whether to go on, stop or take a break.*decided/s);
	});
	it("the ask guard refuses \"How do you want to handle the last few questions?\" once, from the saved history", async () => {
		knowCheckStep(FOLDER, [], { history: { status: "new" } });
		let ran = 0;
		const tool = { name: "ask_user_question", label: "ask", description: "", parameters: {}, execute: async () => { ran++; return { content: [], details: null }; } };
		const g = withCheckAskGuard(tool as any, { folder: FOLDER, messages: () => transcript() as never });
		const r = (await g.execute("t", { question: "How do you want to handle the last few questions?", options: [{ label: "Stop here and build the plan" }, { label: "One more question" }, { label: "Take a break" }] } as never, undefined)) as { isError?: boolean };
		assert.equal(r.isError, true);
		assert.equal(ran, 0);
	});
	it("probe_next stops by itself when every unit was asked", () => {
		const F = "mball";
		const d = path.join(PATHS.data, "exams", F);
		fs.mkdirSync(d, { recursive: true });
		fs.writeFileSync(path.join(d, "skill-map.json"), JSON.stringify({ version: 1, folder: F, draft: false, skills: skills.map((x) => ({ ...x, description: "", sources: [] })), updatedAt: "now" }));
		const step = knowCheckStep(F, [], { askedOn: skills.map((x) => ({ unit: x.id, level: "explain" as const })), credits: skills.map((x) => ({ unit: x.id, level: "explain" as const, ok: false })) });
		assert.deepEqual(step.question, { stop: true, reason: "done" });
	});
	it("decided stops the check, and probe_done in the same turn sees it, though the record does not hold that result yet", () => {
		const step = knowCheckStep(FOLDER, [], { decided: true });
		assert.deepEqual(step.question, { stop: true, reason: "decided" });
		assert.equal(readAssessment(FOLDER)!.done, true);
		const strands = [{ strand: "sensors", evidence: "I don't know" }];
		assert.equal(courseCheckGate(transcript() as never, { assessment: { strands } }, true), null);
		assert.match(courseCheckGate(transcript() as never, { assessment: { strands } })!, /call probe_next with decided \(in their words\), then probe_done/);
	});
	const endFolder = (F: string) => {
		const d = path.join(PATHS.data, "exams", F);
		fs.mkdirSync(d, { recursive: true });
		fs.writeFileSync(path.join(d, "skill-map.json"), JSON.stringify({ version: 1, folder: F, draft: false, skills: skills.map((x) => ({ ...x, description: "", sources: [] })), updatedAt: "now" }));
		knowCheckStep(F, [], { history: { status: "new" } });
	};
	const conclude = async (F: string, messages: unknown[]) => {
		const record = { id: "c", purpose: "course-probe", folder: F, messages };
		const tool = probeDoneTool({ chatId: "c", chatStore: { getChat: () => record, listChats: () => [] } as never, deliver: () => {} }).probe_done!;
		return JSON.stringify(await tool.execute("t", { assessment: { strands: [{ strand: "Sensors", assessment: "new", evidence: "I don't know" }] } } as never, undefined));
	};
	it("an early clarifying message after question 2 never lets probe_done conclude (\"concluding much earlier without having probed\")", async () => {
		const F = "mbearly";
		endFolder(F);
		const early = [...transcript().slice(0, 7), { role: "user", content: "What do you mean by a sensor model?" }];
		const out = await conclude(F, early);
		assert.match(out, /Not concluded: the check is not finished/);
		assert.match(out, /call probe_next with decided \(in their words\), then probe_done/, "the refusal names the way out");
		assert.equal(readAssessment(F)!.done, false);
	});
	it("the live end: \"Stop here and build the plan\" ends the check through decided, then probe_done concludes in the same turn", async () => {
		const F = "mbend";
		endFolder(F);
		const messages = [...transcript(), ...answered("ask_user_question", "s1", { question: "What do you want to do?", options: [{ label: "Stop here and build the plan" }] }, "{\"kind\":\"ask\",\"answers\":[{\"index\":1,\"label\":\"Stop here and build the plan\"}]}")];
		assert.match(await conclude(F, messages), /Not concluded/, "their answer alone is not the end");
		knowCheckStep(F, [], { decided: true }); // probe_next with decided, earlier in the same turn (not in the record yet)
		assert.doesNotMatch(await conclude(F, messages), /Not concluded/);
	});
	it("a spent budget ends the check without decided", async () => {
		const F = "mbspent";
		endFolder(F);
		const many = [...transcript(), ...Array.from({ length: 17 }, (_, i) => answered("recall", `b${i}`, { question: `q${i}`, correctAnswer: "x", strand: "rrt" })).flat()];
		assert.doesNotMatch(await conclude(F, many), /Not concluded/);
		assert.equal(readAssessment(F)!.done, true, "the check's own state stops too");
	});
	it("a second message with nothing done since the first is not shown (\"Say go\" ... \"I'm waiting on your go\")", async () => {
		const live: unknown[] = [];
		const base = { ...sendToUserTool, execute: async () => ({ content: [{ type: "text" as const, text: "Shown." }], details: null }) } as typeof sendToUserTool;
		const g = createDeliveryGuard([], { quickBudget: false, purpose: "course-probe", live: () => live }).wrapSend(base);
		const send = async (message: string) => {
			live.push({ role: "assistant", content: [{ type: "toolCall", id: `s${live.length}`, name: "send_to_user", arguments: { message } }] });
			const r = (await (g.execute as any)("id", { message })) as { isError?: boolean };
			live.push({ role: "toolResult", toolName: "send_to_user", content: [] });
			return r;
		};
		assert.equal((await send("You said stop, so the questions are over. Here is what the check showed about sensors and paths.")).isError, undefined);
		assert.equal((await send("I'm waiting on your go. Nothing is running. Say go and I start teaching.")).isError, true);
		live.push({ role: "assistant", content: [{ type: "toolCall", id: "p", name: "probe_done", arguments: {} }] }, { role: "toolResult", toolName: "probe_done", content: [] });
		assert.equal((await send("The plan is being written from this check now, from sensors first.")).isError, undefined, "after the conclusion: a new message");
	});
});
