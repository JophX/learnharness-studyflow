/**
 * G25 (docs/LESSON_ARCHITECTURE.md 10.4, 10.7): plans are prepared by triggers, never by a companion turn; one lesson ahead is enough;
 * a topic born in a conversation plans only after two graded answers or eight minutes; an urgent plan is adopted by the chat once.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-trg-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const rbs = await import("../src/store/runbooks.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { lessonIdForTopic } = await import("../src/core/runbook-shape.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

type Runbook = import("../src/core/contracts/runbook.ts").Runbook;
const fixture = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
const slug = folders.writeCourseV2({ title: "Trigger Course", plan: {
	version: 2, course: "x", kind: "course", title: "Trigger Course", goal: { statement: "pass" },
	modules: [{ id: "m1", title: "M", why: "w", requires: [], skills: [{ id: "m1.k1", statement: "can do it", concepts: ["c"], requires: [], plannedMin: 15, examWeight: 0.2, depth: "working" }], brief, supports: [] }],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never });

let calls: { lesson?: string; mode?: string; soFar?: string; kind?: string }[] = [];
const fake = (rb?: Runbook) => async (req: { lesson?: string; mode?: string; soFar?: string }) => {
	calls.push(req);
	return rb ? ({ status: "generated", runbook: rb } as never) : ({ status: "failed", error: "x", problems: [], attempts: 0 } as never);
};
const tick = () => new Promise((r) => setTimeout(r, 20));
const quiz = (id: string, correct: boolean, at: string) => [
	{ role: "assistant", content: [{ type: "toolCall", id, name: "quiz", arguments: { nodeId: "x", question: `q${id}` } }] },
	{ role: "toolResult", toolName: "quiz", toolCallId: id, details: { kind: "quiz", correct, answeredAt: at } },
];
const start = (ts: number) => ({ role: "user", content: "go", timestamp: ts, details: { start: "lesson" } });

describe("G25: decisions", () => {
	const base = { folder: slug, title: "Rasterisation", messages: [] as unknown[] };
	it("a companion or practice chat never plans; a course lesson with no runbook plans at once", () => {
		assert.equal(T.urgentDecision({ ...base, kind: "companion", lesson: "m1" } as never), "no");
		assert.equal(T.urgentDecision({ ...base, kind: "practice" } as never), "no");
		assert.equal(T.urgentDecision({ ...base, lesson: "m1" } as never), "course");
		assert.equal(T.urgentDecision({ ...base, folder: undefined } as never), "no");
	});
	it("a topic waits for two graded answers or eight minutes", () => {
		const now = 10_000_000_000;
		assert.equal(T.urgentDecision({ ...base, messages: [{ role: "user", content: "hi" }] } as never, now), "no", "no start steer, no plan");
		assert.equal(T.urgentDecision({ ...base, messages: [start(now - 60_000)] } as never, now), "wait");
		assert.equal(T.urgentDecision({ ...base, messages: [start(now - 9 * 60_000)] } as never, now), "topic");
		const two = [start(now - 60_000), ...quiz("a", true, "2026-11-09T10:00:00Z"), ...quiz("b", false, "2026-11-09T10:01:00Z")];
		assert.equal(T.urgentDecision({ ...base, messages: two } as never, now), "topic");
		assert.equal(T.urgentDecision({ ...base, messages: two.slice(0, 3) } as never, now), "wait");
	});
});

describe("G25: urgent plan", () => {
	it("a course lesson plans urgently, once, and the chat adopts the plan", async () => {
		calls = [];
		T.setPlannerForTests(fake({ ...fixture(), covered: ["s1"] }));
		const id = chatStore.createChat("lesson").id;
		chatStore.setFolder(id, slug);
		chatStore.patchChat(id, { lesson: "m1" } as never);
		const rec = chatStore.getChat(id)!;
		assert.equal(T.urgentPlanFor(id, rec as never), true);
		assert.equal(T.urgentPlanFor(id, rec as never), false, "once per chat and lesson");
		await tick();
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.mode, "urgent");
		const st = chatStore.getChat(id)!.runbook!;
		assert.equal(st.at, "s2");
		assert.deepEqual(st.done, ["opening", "s1"]);
	});
	it("a failed plan leaves the chat as it was; a chat that moved on does not adopt", async () => {
		calls = [];
		T.setPlannerForTests(fake());
		const id = chatStore.createChat("lesson").id;
		chatStore.setFolder(id, slug);
		chatStore.patchChat(id, { lesson: "m1" } as never);
		T.urgentPlanFor(id, chatStore.getChat(id)! as never);
		await tick();
		assert.equal(chatStore.getChat(id)!.runbook, undefined);
		T.setPlannerForTests(fake(fixture()));
		const id2 = chatStore.createChat("lesson").id;
		chatStore.setFolder(id2, slug);
		chatStore.patchChat(id2, { lesson: "m1" } as never);
		T.urgentPlanFor(id2, chatStore.getChat(id2)! as never);
		chatStore.patchChat(id2, { lesson: "other" } as never);
		await tick();
		assert.equal(chatStore.getChat(id2)!.runbook, undefined);
	});
	it("an exam session asks for no urgent plan (the paper on screen is the exam)", async () => {
		calls = [];
		T.setPlannerForTests(fake(fixture()));
		const id = chatStore.createChat("Mock exam on rasterisation").id;
		chatStore.setFolder(id, slug);
		chatStore.patchChat(id, { messages: [start(Date.now() - 60_000), ...quiz("a", true, "2026-11-09T10:00:00Z"), ...quiz("b", false, "2026-11-09T10:01:00Z")], exam: true } as never);
		assert.equal(T.urgentPlanFor(id, chatStore.getChat(id)! as never), false);
		await tick();
		assert.equal(calls.length, 0);
	});
	it("a topic lesson that has not taken hold plans nothing", async () => {
		calls = [];
		T.setPlannerForTests(fake(fixture()));
		const id = chatStore.createChat("Rasterisation").id;
		chatStore.setFolder(id, slug);
		chatStore.patchChat(id, { messages: [start(Date.now() - 1000)] } as never);
		T.urgentPlanFor(id, chatStore.getChat(id)! as never);
		await tick();
		assert.equal(calls.length, 0);
	});
});

describe("G25: ahead", () => {
	it("a study block in the next 36 hours prepares one lesson, once; a lesson already ahead blocks another", async () => {
		calls = [];
		T.setPlannerForTests(fake());
		const now = Date.now();
		const blk = (title: string, hours: number) => ({ title, course: "TC", startMs: now + hours * 3600_000, kind: "study", folder: slug });
		assert.equal(T.onStudyflowRefresh([blk("Study Rasterisation", 3), blk("Study Shaders", 5)], now), 1, "one per course");
		assert.equal(T.onStudyflowRefresh([blk("Study Rasterisation", 3)], now), 0, "not again within the hour");
		assert.equal(T.onStudyflowRefresh([blk("Study Far", 80)], now), 0, "too far off");
		await tick();
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.mode, "normal");
		// a prepared lesson that is not the target blocks
		rbs.setRunbookStatus(slug, "t-other", { status: "ready" });
		assert.equal(T.planAhead(slug, "t-else"), true);
		assert.equal(T.planAhead(slug, "t-other"), false);
		assert.equal(T.planAhead(slug, "t-else", Date.now() + 72 * 3600_000), false, "aged out");
		assert.equal(T.onStudyflowRefresh([blk("Study Elsewhere", 4)], now + 2 * 3600_000), 1, "a planned block gets its own plan even when another lesson is ahead");
		assert.equal(T.courseFirstTouched(slug), false, "one is enough ahead");
	});
	it("each of the day's blocks gets its plan, one run at a time, and an ended block gets none", async () => {
		calls = [];
		T.setPlannerForTests(fake());
		const now = Date.now();
		const topicSlug = folders.ensureFolder("Topic Course");
		const blk = (title: string, hours: number, endH = hours + 1) => ({ title, course: "TC", startMs: now + hours * 3600_000, endMs: now + endH * 3600_000, kind: "study", folder: topicSlug });
		const day = [blk("Study Alpha topic", -3, -2), blk("Study Beta topic", 1), blk("Study Gamma topic", 3), blk("Study Delta topic", 5)];
		assert.equal(T.onStudyflowRefresh(day, now), 1, "one run at a time");
		assert.equal(T.onStudyflowRefresh(day, now + 1000), 1, "the next refresh takes the next block");
		assert.equal(T.onStudyflowRefresh(day, now + 2000), 1);
		assert.equal(T.onStudyflowRefresh(day, now + 3000), 0, "all prepared; the block that ended got none");
		await tick();
		assert.equal(calls.length, 3);
	});
	it("a failed plan is retried and stays visible", async () => {
		calls = [];
		T.setPlannerForTests(fake());
		const status = await import("../src/server/lesson-plan/status.ts");
		status.resetPlannerStatus();
		const now = Date.now() + 30 * 24 * 3600_000;
		const topicSlug = folders.ensureFolder("Topic Course");
		const b = { title: "Study Epsilon topic", course: "TC", startMs: now + 3600_000, endMs: now + 7200_000, kind: "study", folder: topicSlug };
		const { blockLessonId } = await import("../src/core/runbook-shape.ts");
		const lesson = blockLessonId(b.title, b.course);
		rbs.setRunbookStatus(topicSlug, lesson, { status: "failed", error: "boom", at: new Date(now - 24 * 3600_000).toISOString() });
		assert.equal(T.onStudyflowRefresh([b], now), 1, "retried");
		assert.ok(status.recentPlanFailures(now).some((f) => f.lesson === lesson && f.error === "boom"), "and shown");
	});
	it("switched off: no trigger fires", () => {
		T.setPlannerForTests(fake());
		process.env.LH_AUTO_PREPARE = "off";
		try { assert.equal(T.courseFirstTouched(slug), false); } finally { delete process.env.LH_AUTO_PREPARE; }
		assert.ok(lessonIdForTopic("A b"));
	});
});

describe("a simple question never starts the planner (9 Nov, SM-01)", () => {
	it("T2 does not run while a companion chat is active, and a companion chat never plans (urgent)", async () => {
		calls = [];
		T.setPlannerForTests(fake());
		const now = Date.now();
		const c = chatStore.createChat("what is due this week?");
		chatStore.patchChat(c.id, { kind: "companion" } as never);
		const blk = { title: "Study Rasterisation", course: "TC", startMs: now + 3600_000, kind: "study", folder: slug };
		assert.equal(T.onStudyflowRefresh([blk], now), 0, "a conversation is going on");
		assert.equal(T.urgentPlanFor(c.id, { ...chatStore.getChat(c.id)!, folder: slug, lesson: "m1" } as never), false);
		await tick();
		assert.equal(calls.length, 0);
	});
	it("a view read of StudyFlow (Today's start) does not call T2; only the quiet pump does", () => {
		const sf = fs.readFileSync("src/server/studyflow.ts", "utf8");
		assert.ok(!/m\.onStudyflowRefresh\(/.test(sf), "studyflow.ts must not start the planner");
		const pump = fs.readFileSync("src/server/studyflow-pump.ts", "utf8");
		assert.match(pump, /onStudyflowRefresh/);
		assert.match(pump, /T2_WARMUP_MS/);
		const callers = fs.readdirSync("src/server", { recursive: true }).map(String).filter((f) => f.endsWith(".ts")).filter((f) => /onStudyflowRefresh/.test(fs.readFileSync(path.join("src/server", f), "utf8")));
		assert.deepEqual(callers.map((f) => f.split(path.sep).join("/")).sort(), ["lesson-plan/triggers.ts", "studyflow-pump.ts"]);
	});
});
