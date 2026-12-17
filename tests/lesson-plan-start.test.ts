/**
 * How a lesson meets its plan (10 Nov: a lesson ran with no plan and nobody noticed). A lesson with time to spare waits for
 * its plan, silently (no wait line); work due within hours starts at once; a failure starts it anyway, with one plain line and on the record. One StudyFlow task has one plan id,
 * pinned on the chat so a retitle never moves it. T2 re-prepares a plan an older planner prompt wrote, with a bounded retry.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lps-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const rbs = await import("../src/store/runbooks.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { PROMPT_VERSION } = await import("../src/server/lesson-plan/evidence.ts");
const { blockLessonId, taskLessonId, lessonIdForTopic } = await import("../src/core/runbook-shape.ts");
const { startStudying } = await import("../src/server/start-studying.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

type Runbook = import("../src/core/contracts/runbook.ts").Runbook;
type Steer = { id: string; content?: unknown };
const fixture = (lesson: string, course: string, over: Partial<Runbook> = {}): Runbook => {
	const rb = JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook;
	return { ...rb, key: `${course}/${lesson}`, course, lesson: { ...rb.lesson, id: lesson }, ...over };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (s: Steer) => String(s.content);
const course = folders.ensureFolder("Wait Course");
const lessonChat = (lesson: string) => {
	const id = chatStore.createChat("lesson").id;
	chatStore.setFolder(id, course);
	chatStore.patchChat(id, { lesson } as never);
	return id;
};
const rig = (lesson: string, over: Partial<import("../src/server/lesson-plan/triggers.ts").LessonStart> = {}) => {
	const chatId = lessonChat(lesson);
	const queued: Steer[] = [];
	const sent: Steer[] = [];
	const s = {
		chatId, course, lesson, kind: "course" as const, title: "A lesson",
		startText: () => "BEGIN THE LESSON",
		attach: (rb: Runbook) => { chatStore.patchChat(chatId, { runbook: { key: rb.key, version: 1, at: rb.steps[0]!.id, done: ["opening"] } } as never); return true; },
		queue: (x: Steer) => void queued.push(x), send: (x: Steer) => void sent.push(x), ...over,
	};
	return { chatId, queued, sent, s };
};
const logOf = (lesson: string) => { try { return fs.readFileSync(path.join(DATA, "runbooks", course, `${lesson}.log.jsonl`), "utf8"); } catch { return ""; } };

describe("the wait path", () => {
	it("a plan ready at the start: the lesson starts on it, no wait", () => {
		T.setPlannerForTests(async () => { throw new Error("must not plan"); });
		rbs.writeRunbook(fixture("t-ready", course));
		const r = rig("t-ready");
		assert.equal(T.startWithPlan(r.s), "planned");
		assert.equal(text(r.queued[0]!), "BEGIN THE LESSON");
		assert.ok(chatStore.getChat(r.chatId)!.runbook);
		assert.equal(T.waitingForPlan(r.chatId), false);
	});

	it("time to spare, no plan: the start waits silently, then starts on the plan the moment it is saved", async () => {
		T.setPlannerForTests(async (req) => { await sleep(40); return { status: "generated", runbook: fixture(req.lesson!, course), attempts: 1 } as never; });
		const r = rig("t-wait", { hoursLeft: 72 });
		assert.equal(T.startWithPlan(r.s), "waiting");
		assert.equal(T.waitingForPlan(r.chatId), true);
		assert.equal(r.queued.length, 0, "no wait line: nothing is said while the plan is written");
		assert.equal(chatStore.getChat(r.chatId)!.runbook, undefined);
		await sleep(150);
		assert.equal(T.waitingForPlan(r.chatId), false);
		assert.ok(chatStore.getChat(r.chatId)!.runbook, "the plan is on the chat");
		assert.equal(r.queued.length, 1);
		assert.equal(text(r.queued[0]!), "BEGIN THE LESSON");
		assert.equal(r.sent.length, 0);
	});

	it("nothing dated counts as time to spare: it waits", () => {
		T.setPlannerForTests(async () => new Promise(() => undefined));
		const r = rig("t-undated");
		assert.equal(T.startWithPlan({ ...r.s, waitMs: 20 }), "waiting");
	});

	it("work due within hours: it starts at once with no plan, and the plan is asked for by the chat's own trigger", () => {
		T.setPlannerForTests(async () => { throw new Error("the start itself must not plan"); });
		const r = rig("t-due", { hoursLeft: 3 });
		assert.equal(T.startWithPlan(r.s), "unplanned");
		assert.equal(text(r.queued[0]!), "BEGIN THE LESSON");
		assert.equal(T.waitingForPlan(r.chatId), false);
	});

	it("work due within hours with an older plan on disk (being refreshed): the older plan is used", () => {
		T.setPlannerForTests(async () => { throw new Error("no"); });
		rbs.writeRunbook(fixture("t-due-old", course, { provenance: { ...fixture("x", course).provenance, promptVersion: PROMPT_VERSION - 1 } }));
		rbs.setRunbookStatus(course, "t-due-old", { status: "stale" });
		const r = rig("t-due-old", { hoursLeft: 2 });
		assert.equal(T.startWithPlan(r.s), "planned");
		assert.ok(chatStore.getChat(r.chatId)!.runbook);
	});

	it("the planner fails: the lesson starts without it and says so in one line; the failure is on the log; no second planner run", async () => {
		let runs = 0;
		T.setPlannerForTests(async () => { runs++; return { status: "failed", error: "The plan was not done after 30 min, so it was stopped.", problems: [], attempts: 0 } as never; });
		const r = rig("t-fail", { hoursLeft: 100 });
		assert.equal(T.startWithPlan(r.s), "waiting");
		await sleep(80);
		assert.equal(r.queued.length, 1);
		assert.match(text(r.queued[0]!), new RegExp(T.PLAN_FAILED_TEXT.slice(0, 30)));
		assert.match(text(r.queued[0]!), /I could not prepare this one\. We start without it\./);
		assert.match(text(r.queued[0]!), /BEGIN THE LESSON/);
		assert.equal(chatStore.getChat(r.chatId)!.runbook, undefined);
		assert.match(logOf("t-fail"), /lesson-waits/);
		assert.match(logOf("t-fail"), /"plan":"none"/);
		assert.match(logOf("t-fail"), /not done after 30 min/);
		// The chat's own trigger (T5) does not ask for the plan again for this chat and lesson.
		assert.equal(T.urgentPlanFor(r.chatId, chatStore.getChat(r.chatId)!), false);
		assert.equal(runs, 1);
	});

	it("the wait runs out: the lesson starts without a line about it, and a plan that lands later is adopted", async () => {
		let release: ((v: unknown) => void) | undefined;
		T.setPlannerForTests(() => new Promise((r) => { release = r; }) as never);
		const r = rig("t-late", { hoursLeft: 100, waitMs: 40 });
		T.startWithPlan(r.s);
		await sleep(120);
		assert.equal(r.queued.length, 1);
		assert.equal(text(r.queued[0]!), "BEGIN THE LESSON");
		assert.equal(chatStore.getChat(r.chatId)!.runbook, undefined);
		release!({ status: "generated", runbook: fixture("t-late", course), attempts: 1 });
		await sleep(150);
		assert.ok(chatStore.getChat(r.chatId)!.runbook, "adopted late");
		assert.match(logOf("t-late"), /"why":"not ready in time"/);
	});

	it("by default a fresh plan is not waited for: the lesson starts at once and adopts the plan when it lands", async () => {
		assert.equal(T.PLAN_WAIT_MAX_MS, 0);
		let release: ((v: unknown) => void) | undefined;
		T.setPlannerForTests(() => new Promise((r) => { release = r; }) as never);
		const r = rig("t-nowait", { hoursLeft: 100 });
		T.startWithPlan(r.s);
		await sleep(30);
		assert.equal(r.queued.length, 1);
		assert.equal(text(r.queued[0]!), "BEGIN THE LESSON");
		release!({ status: "generated", runbook: fixture("t-nowait", course), attempts: 1 });
		await sleep(150);
		assert.ok(chatStore.getChat(r.chatId)!.runbook, "adopted late");
	});

	it("a chat that moved on while waiting is not touched", async () => {
		T.setPlannerForTests(async (req) => { await sleep(30); return { status: "generated", runbook: fixture(req.lesson!, course), attempts: 1 } as never; });
		const r = rig("t-moved", { hoursLeft: 100 });
		T.startWithPlan(r.s);
		chatStore.patchChat(r.chatId, { lesson: "elsewhere" } as never);
		await sleep(120);
		assert.equal(r.queued.length, 0);
		assert.equal(chatStore.getChat(r.chatId)!.runbook, undefined);
	});

	it("a throwing planner never leaves a chat waiting for ever", async () => {
		T.setPlannerForTests(async () => { throw new Error("boom"); });
		const r = rig("t-throw", { hoursLeft: 100 });
		T.startWithPlan(r.s);
		await sleep(80);
		assert.equal(T.waitingForPlan(r.chatId), false);
		assert.equal(r.queued.length, 1, "the lesson started");
	});
});

describe("one plan id for one task, pinned on the chat", () => {
	const mbBlock = "Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection";
	const mbTask = "Assignment 2- Scientific papers (10p): Paper selection";
	it("the block's title and its task's own title give the same id", () => {
		assert.equal(blockLessonId(mbBlock, "MB"), taskLessonId(mbTask, "MB"));
		assert.match(blockLessonId(mbBlock, "MB"), /^t-/);
	});

	it("a start for a block pins the block's id; a retitle or a changed topic never moves it", async () => {
		const slug = folders.ensureFolder("MB Pin Course");
		folders.updateFolderMeta(slug, { studyflowCourse: "MB" });
		const now = new Date(2026, 10, 10, 10, 0);
		const input = { now, connected: true, stale: false, work: [], studied: [], courses: [], recent: [], blocks: [{ id: "b1", title: mbBlock, course: "MB", startMs: now.getTime() + 3600_000, endMs: now.getTime() + 7200_000, durationMin: 120, kind: "study", taskId: "task1" }] } as never;
		T.setPlannerForTests(async () => new Promise(() => undefined));
		const id = chatStore.createChat("What now?", "companion").id;
		const queued: Steer[] = [];
		const r = startStudying(id, { block: "b1", course: slug }, input, ((s: Steer) => void queued.push(s)) as never);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(id)!;
		assert.equal(rec.planLesson, blockLessonId(mbBlock, "MB"));
		chatStore.renameChat(id, "Something else entirely");
		assert.equal(T.topicPlanId(chatStore.getChat(id)!), blockLessonId(mbBlock, "MB"), "the title no longer names the plan");
		assert.notEqual(lessonIdForTopic("Something else entirely"), T.topicPlanId(chatStore.getChat(id)!));
		// a plan prepared ahead for the block (T2) is the one the chat finds
		rbs.writeRunbook(fixture(T.topicPlanId(chatStore.getChat(id)!), slug));
		assert.equal(T.urgentDecision({ ...chatStore.getChat(id)!, messages: [{ role: "user", content: "go", timestamp: 1, details: { start: "lesson" } }] } as never), "no");
	});

	it("the chat that started a task's lesson waits on the task's plan, and the plan lands under that one id", async () => {
		const slug = folders.ensureFolder("MB Wait Course");
		const now = new Date(2026, 10, 10, 10, 0);
		const work = [{ taskId: "task9", title: mbTask, course: "MB", dueAtMs: now.getTime() + 5 * 86_400_000, daysLeft: 5 }];
		const input = { now, connected: true, stale: false, work, studied: [], courses: [], recent: [], blocks: [] } as never;
		const asked: string[] = [];
		T.setPlannerForTests(async (req) => { asked.push(req.lesson!); return { status: "generated", runbook: fixture(req.lesson!, slug), attempts: 1 } as never; });
		const id = chatStore.createChat("Paper selection?", "companion").id;
		const sent: Steer[] = [];
		const r = startStudying(id, { course: slug, topic: "choosing a paper" }, input, ((s: Steer) => void sent.push(s)) as never);
		assert.ok("text" in r, JSON.stringify(r));
		assert.equal(sent.length, 0, "the start is silent while the plan is written");
		await sleep(100);
		assert.equal(sent.length, 1, "and starts when it is saved");
		assert.equal(asked.length <= 1, true, "one plan asked for");
		assert.equal(new Set([...asked, chatStore.getChat(id)!.planLesson]).size, 1, "asked under the pinned id");
	});
});

describe("T2 re-prepares an older plan, boundedly", () => {
	const blk = (title: string, hours: number, now: number) => ({ title, course: "WC", startMs: now + hours * 3600_000, kind: "study", folder: course });
	it("a plan from an older prompt is re-prepared ahead of its block; a current one is not", async () => {
		const calls: { lesson?: string; reason?: string; mode?: string }[] = [];
		T.setPlannerForTests(async (req) => { calls.push(req); return { status: "failed", error: "x", problems: [], attempts: 0 } as never; });
		const now = Date.now();
		const title = "Deep Work · WC: Reading: Cache design";
		const lesson = blockLessonId(title, "WC");
		rbs.writeRunbook(fixture(lesson, course, { provenance: { ...fixture("x", course).provenance, promptVersion: PROMPT_VERSION - 1 } }));
		assert.equal(T.onStudyflowRefresh([blk(title, 4, now)], now), 1);
		await sleep(20);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.lesson, lesson, "under the block's id");
		assert.match(calls[0]!.reason ?? "", /prompt version/);
		// the same plan, current: nothing to do
		const title2 = "Deep Work · WC: Reading: Memory systems";
		rbs.writeRunbook(fixture(blockLessonId(title2, "WC"), course, { provenance: { ...fixture("x", course).provenance, promptVersion: PROMPT_VERSION, kitVersion: (await import("../src/server/lesson-plan/evidence.ts")).KIT_VERSION } }));
		T.setPlannerForTests(async (req) => { calls.push(req); return { status: "failed", error: "x", problems: [], attempts: 0 } as never; });
		assert.equal(T.onStudyflowRefresh([blk(title2, 4, now)], now), 0);
	});

	it("a refresh that failed is not retried by the automatic trigger for six hours, nor within the hour", async () => {
		const calls: unknown[] = [];
		T.setPlannerForTests(async (req) => { calls.push(req); return { status: "failed", error: "x", problems: [], attempts: 0 } as never; });
		const now = Date.now();
		const title = "Deep Work · WC: Reading: Branch prediction";
		const lesson = blockLessonId(title, "WC");
		rbs.writeRunbook(fixture(lesson, course, { provenance: { ...fixture("x", course).provenance, promptVersion: PROMPT_VERSION - 1 } }));
		assert.equal(T.onStudyflowRefresh([blk(title, 4, now)], now), 1);
		await sleep(10);
		// what a failed run leaves behind
		rbs.setRunbookStatus(course, lesson, { status: "stale", error: "The plan was not done after 30 min, so it was stopped." });
		assert.equal(T.onStudyflowRefresh([blk(title, 4, now + 30 * 60_000)], now + 30 * 60_000), 0, "within the hour");
		assert.equal(T.onStudyflowRefresh([blk(title, 4, now + 2 * 3600_000)], now + 2 * 3600_000), 0, "a failure waits AUTO_RETRY_MS");
		assert.equal(T.onStudyflowRefresh([blk(title, 4, now + T.AUTO_RETRY_MS + 3600_000)], now + T.AUTO_RETRY_MS + 3600_000), 1, "then it tries once more");
		await sleep(10);
		assert.equal(calls.length, 2);
	});
});
