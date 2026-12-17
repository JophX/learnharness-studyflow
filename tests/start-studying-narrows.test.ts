/**
 * 10 Nov, a live replay: the MB lesson "Paper selection" was prepared and ready; the learner said "okay, let's pick a paper"
 * and the companion started a TOPIC ("choose the topic for the Assignment 2 paper: ...") with no lesson. The app made a new
 * lesson key, wrote a new plan for 45 s, and never used the prepared one. A topic that narrows what is already there belongs
 * to it. Also: a plan that lands late is adopted silently (no turn of its own), and the card tells the teacher the conversation came first.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-narrow-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const rbs = await import("../src/store/runbooks.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { startStudying } = await import("../src/server/start-studying.ts");
const { resolveOpenLesson, asksForExam } = await import("../src/core/start-studying.ts");
const { stepCard, LATE_PLAN_LINE } = await import("../src/server/runbook-context.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

type Runbook = import("../src/core/contracts/runbook.ts").Runbook;
const now = new Date(2026, 10, 10, 20, 0);
const slug = folders.writeCourse({ title: "Mobile robotics", goal: "pass", hoursPerDay: 2, why: "x", plan: "" });
folders.updateFolderMeta(slug, { studyflowCourse: "MB" });
const fixture = (lesson: string, title: string): Runbook => {
	const rb = JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook;
	return { ...rb, key: `${slug}/${lesson}`, course: slug, lesson: { ...rb.lesson, id: lesson, title } };
};
const work = (taskId: string, title: string) => ({ taskId, course: "MB", title, dueAtMs: now.getTime() + 5 * 86_400_000 });
const input = { now, connected: true, stale: false, blocks: [], studied: [], courses: [], recent: [],
	work: [work("T1", "Assignment 2- Scientific papers (10p)"), work("T2", "Assignment 2- Scientific papers (10p): Paper selection"), work("T3", "Assignment 1- Basic ROS (10 p)")] };
const PAPER_TOPIC = "choose the topic for the Assignment 2 paper: decide which robotics area you want to read about and turn it into a search";

describe("resolveOpenLesson (pure)", () => {
	const cands = [
		{ kind: "prepared" as const, lesson: "t-paper-selection", labels: ["Paper selection", "Assignment 2- Scientific papers (10p): Paper selection"] },
		{ kind: "work" as const, lesson: "t-assignment-2-scientific-papers-10p", labels: ["Assignment 2- Scientific papers (10p)"] },
		{ kind: "work" as const, lesson: "t-assignment-1-basic-ros-10-p", labels: ["Assignment 1- Basic ROS (10 p)"] },
	];
	it("a topic that narrows the prepared lesson is that lesson, ahead of the parent task", () => {
		assert.equal(resolveOpenLesson(`${PAPER_TOPIC} Picking your MB paper`, cands)?.lesson, "t-paper-selection");
	});
	it("with nothing prepared, the best open item; with nothing close, nothing", () => {
		assert.equal(resolveOpenLesson(PAPER_TOPIC, cands.slice(1))?.lesson, "t-assignment-2-scientific-papers-10p");
		assert.equal(resolveOpenLesson("spatial locality in caches", cands), undefined);
		assert.equal(resolveOpenLesson("paper", cands), undefined, "one shared word is not a match");
	});
	it("two equally close items are not a match", () => {
		const two = [{ kind: "work" as const, lesson: "a", labels: ["Assignment 2 paper"] }, { kind: "work" as const, lesson: "b", labels: ["Assignment 2 paper"] }];
		assert.equal(resolveOpenLesson("assignment paper", two), undefined);
	});
});

describe("strict matching and mock exams", () => {
	it("words shared by the whole course, or generic study words, never name a lesson", () => {
		const c = [{ kind: "prepared" as const, lesson: "t-exam-prep", labels: ["Mobile robotics exam preparation"] }, { kind: "plan" as const, lesson: "l3", labels: ["Kinematics of mobile robots"] }];
		assert.equal(resolveOpenLesson("make a mock exam on mobile robotics", c, "Mobile robotics"), undefined);
		assert.equal(resolveOpenLesson("mobile robotics exam practice", c, "Mobile robotics"), undefined);
		assert.equal(resolveOpenLesson("kinematics of mobile robots", c, "Mobile robotics")?.lesson, "l3", "a lesson the words really name still matches");
		assert.equal(resolveOpenLesson("kinematics please", c, "Mobile robotics"), undefined, "one distinctive word is not enough");
		assert.equal(resolveOpenLesson("a lesson on robots in a warehouse", c, "Mobile robotics"), undefined);
	});
	it("asksForExam reads an explicit mock exam or re-exam, not any mention of an exam", () => {
		for (const t of ["Make me a fake exam", "can we do a mock exam", "I have the re-exam on Friday", "a practice test please", "omtentan i MB"]) assert.ok(asksForExam(t), t);
		for (const t of ["kalman filters for the exam", "what is on the exam?", "explain the exam grading", undefined]) assert.ok(!asksForExam(t), String(t));
	});
	it("examStartText is one short line with no lesson opening", async () => {
		const { examStartText } = await import("../src/core/start-studying.ts");
		const withCarry = examStartText("Performance Programming", "make me a fake exam");
		assert.equal(withCarry, "Begin the mock exam now, carrying on from my last words: «make me a fake exam».");
		assert.equal(examStartText("Performance Programming"), 'Begin the mock exam now. The exam is on "Performance Programming".');
		for (const t of [withCarry, examStartText("x")]) assert.doesNotMatch(t, /no quiz yet|concrete case|look at or try/);
	});
	it("a purpose with no doctrine file is a no-op, never a crash", async () => {
		const { purposeDoctrine } = await import("../src/agent/prompt-segments.ts");
		assert.equal(purposeDoctrine("no-such-purpose", {}), undefined);
		assert.doesNotThrow(() => purposeDoctrine("mock-exam", {}));
		const { isValidSegmentPath } = await import("../src/core/prompt-segments.ts");
		assert.ok(isValidSegmentPath("purposes/mock-exam.md"));
	});
	it("an exam request never reuses an existing lesson: a fresh plan key, and no planner run", async () => {
		rbs.writeRunbook(fixture("t-mobile-robotics-exam-preparation", "Mobile robotics exam preparation"));
		const reqs: { kind?: string; lesson?: string; topic?: string }[] = [];
		T.setPlannerForTests(async (req) => { reqs.push(req as never); return { status: "failed", error: "test", problems: [], attempts: 0 } as never; });
		const chat = chatStore.createChat("What now?", "companion");
		const queued: unknown[] = [];
		const r = startStudying(chat.id, { course: "MB", topic: "mock exam on mobile robotics", title: "Mock exam" }, input as never, ((s: unknown) => void queued.push(s)) as never);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.notEqual(rec.planLesson, "t-mobile-robotics-exam-preparation");
		assert.match(String(rec.planLesson), /^t-mock-exam-on-mobile-/);
		assert.equal(rec.runbook, undefined);
		await new Promise((res) => setTimeout(res, 50));
		assert.equal(reqs.length, 0, "a mock exam asks for no plan");
		// the chat is a mock-exam session and its start text is the one short exam line, never the lesson's generic opening
		assert.equal(rec.purpose, "mock-exam");
		assert.equal(rec.exam, true);
		const steer = queued[0] as { content?: unknown } | undefined;
		if (steer) assert.doesNotMatch(String(steer.content), /no quiz yet|concrete case/);
		// the same words without the exam ask still narrow an existing lesson as before (no kind)
		const again = chatStore.createChat("What now?", "companion");
		const reqs2 = reqs.length;
		startStudying(again.id, { course: "MB", topic: "kalman filters for the exam", title: "Kalman filters" }, input as never, (() => undefined) as never);
		await new Promise((res) => setTimeout(res, 50));
		assert.equal(reqs.slice(reqs2).every((x) => x.kind === undefined), true);
	});
});

describe("start_studying binds a prepared plan only by its key (11 Nov restructure)", () => {
	it("a bare topic is never matched to a prepared plan by words: it gets a fresh plan", async () => {
		rbs.writeRunbook(fixture("t-paper-selection", "Paper selection"));
		const reqs: { lesson?: string }[] = [];
		T.setPlannerForTests(async (req) => { reqs.push(req as never); return { status: "failed", error: "test", problems: [], attempts: 0 } as never; });
		const chat = chatStore.createChat("What now?", "companion");
		startStudying(chat.id, { course: "MB", topic: PAPER_TOPIC, title: "Picking your MB paper" }, { ...input, work: [] } as never, (() => undefined) as never);
		const rec = chatStore.getChat(chat.id)!;
		assert.notEqual(rec.planLesson, "t-paper-selection");
		assert.equal(rec.runbook, undefined);
		await new Promise((res) => setTimeout(res, 50));
		assert.equal(reqs[0]?.lesson, rec.planLesson, "a new plan is asked for");
	});
	it("an unknown plan key is an error the model can fix", () => {
		const chat = chatStore.createChat("What now?", "companion");
		const r = startStudying(chat.id, { plan: `${slug}/t-no-such-plan` }, input as never, (() => undefined) as never);
		assert.ok("error" in r && /No plan/.test(r.error), JSON.stringify(r));
	});
	it("a plan key alone is enough, and an exam plan continues as the exam session", () => {
		const id = "t-mock-exam-key-test-abc";
		rbs.writeRunbook({ ...fixture(id, "Mobile robotics mock exam"), kind: "exam" });
		T.setPlannerForTests(async () => { throw new Error("must not plan"); });
		const chat = chatStore.createChat("What now?", "companion");
		const r = startStudying(chat.id, { plan: `${slug}/${id}` }, input as never, (() => undefined) as never);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.planLesson, id);
		assert.equal(rec.exam, true);
		assert.equal(rec.runbook?.key, `${slug}/${id}`);
	});
	it("the companion context lists each course's plans: key, progress, last touched", async () => {
		const { plansForCourse } = await import("../src/server/course-plans.ts");
		const { companionContext } = await import("../src/core/companion.ts");
		const plans = plansForCourse(slug);
		assert.ok(plans.length >= 2 && plans.length <= 5);
		assert.ok(plans.some((p) => p.key === `${slug}/t-paper-selection` && p.progress === "not started"));
		assert.ok(plans.some((p) => p.exam));
		const text = companionContext({ ...input, courses: [{ slug, title: "Mobile robotics", lessonsDone: 0, lessonsTotal: 0, shaky: [], fading: [], plans }] } as never);
		assert.ok(text.includes(`  - "Paper selection" [plan ${slug}/t-paper-selection]: not started; last touched 20`), text);
		assert.ok(text.includes(`"Mobile robotics mock exam" (mock exam) [plan `), text);
	});
});

describe("start_studying with a topic that narrows a prepared lesson", () => {
	it("uses the prepared plan: no planner run, no new lesson key, the start is on the prepared steps", () => {
		let runs = 0;
		T.setPlannerForTests(async () => { runs++; throw new Error("must not plan"); });
		rbs.writeRunbook(fixture("t-paper-selection", "Paper selection"));
		const chat = chatStore.createChat("What now?", "companion");
		const queued: { id: string; content?: unknown }[] = [];
		const r = startStudying(chat.id, { course: "MB", plan: `${slug}/t-paper-selection`, topic: PAPER_TOPIC, title: "Picking your MB paper" }, input as never, ((s: { id: string }) => void queued.push(s)) as never);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.planLesson, "t-paper-selection");
		assert.equal(rec.runbook?.key, `${slug}/t-paper-selection`, "the prepared plan is on the chat");
		assert.equal(runs, 0);
		assert.equal(queued.length, 1, "the lesson starts at once");
		assert.equal(rbs.readRunbookIndex(slug)["t-choose-the-topic-for-the-assignment-2-pa"], undefined);
	});

	it("a topic that matches nothing is still a topic lesson", () => {
		T.setPlannerForTests(async () => { throw new Error("not awaited here"); });
		const chat = chatStore.createChat("What now?", "companion");
		const r = startStudying(chat.id, { course: "MB", topic: "kalman filters for the exam", title: "Kalman filters" }, input as never, (() => undefined) as never);
		assert.ok("text" in r, JSON.stringify(r));
		assert.equal(chatStore.getChat(chat.id)!.planLesson, "t-kalman-filters-for-the-exam");
	});
});

describe("a plan that lands late", () => {
	it("is adopted silently: no turn of its own while a question is open; the card says the conversation came first, until the step moves", async () => {
		let release: ((v: unknown) => void) | undefined;
		T.setPlannerForTests(() => new Promise((r) => { release = r; }) as never);
		const chatId = chatStore.createChat("lesson").id;
		chatStore.setFolder(chatId, slug);
		chatStore.patchChat(chatId, { lesson: "t-late-plan" } as never);
		const queued: unknown[] = [], sent: unknown[] = [];
		T.startWithPlan({ chatId, course: slug, lesson: "t-late-plan", kind: "course", title: "x", hoursLeft: 100, waitMs: 30, startText: () => "BEGIN", attach: () => true, queue: (x) => void queued.push(x), send: (x) => void sent.push(x) });
		await new Promise((r) => setTimeout(r, 100));
		assert.equal(queued.length, 1);
		release!({ status: "generated", runbook: fixture("t-late-plan", "Late"), attempts: 1 });
		await new Promise((r) => setTimeout(r, 150));
		const rec = chatStore.getChat(chatId)!;
		assert.ok(rec.runbook, "adopted");
		assert.equal(queued.length, 1, "the late plan starts no turn");
		assert.equal(sent.length, 0);
		const rb = fixture("t-late-plan", "Late");
		const card = stepCard(rb, rec.runbook!);
		assert.ok(card.includes(LATE_PLAN_LINE), card.slice(0, 400));
		const moved = rb.steps[1] ? { ...rec.runbook!, at: rb.steps[1].id } : undefined;
		if (moved) assert.ok(!stepCard(rb, moved).includes(LATE_PLAN_LINE), "gone once the lesson is on another step");
	});
});

describe("11 Nov sandbox: an exam plan is never bound to a non-exam start", () => {
	const pslug = folders.writeCourse({ title: "Prestanda", goal: "pass", hoursPerDay: 2, why: "x", plan: "" });
	folders.updateFolderMeta(pslug, { studyflowCourse: "PP" });
	const pin = { ...input, work: [] };
	const examRb = (id: string, kind?: "exam"): Runbook => {
		const rb = JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook;
		return { ...rb, key: `${pslug}/${id}`, course: pslug, lesson: { ...rb.lesson, id, title: "Performance programming mock exam" }, ...(kind ? { kind } : {}) };
	};
	const say = (id: string, text: string) => chatStore.saveMessages(id, [{ role: "user", content: text, timestamp: 0 }] as never);

	it("writeRunbook records the kind on the index entry and the runbook", () => {
		rbs.writeRunbook(examRb("t-mock-exam-for-performance-mwbz98dj", "exam"));
		assert.equal((rbs.readRunbookIndex(pslug)["t-mock-exam-for-performance-mwbz98dj"] as { kind?: string }).kind, "exam");
		assert.equal(rbs.readRunbook(pslug, "t-mock-exam-for-performance-mwbz98dj")?.kind, "exam");
	});
	it("the sandbox sequence: a fresh 'what is a cache' start gets its own plan, even when an old exam plan has no kind", async () => {
		const reqs: { kind?: string; lesson?: string }[] = [];
		T.setPlannerForTests(async (req) => { reqs.push(req as never); return { status: "failed", error: "test", problems: [], attempts: 0 } as never; });
		for (const kind of ["exam", undefined] as const) {
			rbs.writeRunbook(examRb("t-mock-exam-for-performance-mwbz98dj", kind));
			if (!kind) { // an exam plan written before the kind was recorded: its id is the exam id shape
				const ix = rbs.readRunbookIndex(pslug); delete (ix["t-mock-exam-for-performance-mwbz98dj"] as { kind?: string }).kind;
			}
			const chat = chatStore.createChat("What now?", "companion");
			say(chat.id, "I think I'm gonna fail performance programming, I don't even know what a cache is");
			const r = startStudying(chat.id, { course: "PP", topic: "Performance programming: starting from caches", title: "Starting from caches" }, pin as never, (() => undefined) as never);
			assert.ok("text" in r, JSON.stringify(r));
			const rec = chatStore.getChat(chat.id)!;
			assert.notEqual(rec.planLesson, "t-mock-exam-for-performance-mwbz98dj", `kind=${kind}`);
			assert.equal(rec.runbook, undefined);
		}
		await new Promise((res) => setTimeout(res, 50));
		assert.ok(reqs.every((x) => x.kind === undefined));
	});
	it("an exam start never binds a non-exam plan; a mock exam starts at once and asks for no planner", async () => {
		rbs.writeRunbook(examRb("t-performance-programming-lesson"));
		let asked = 0;
		T.setPlannerForTests(async () => { asked++; return await new Promise<never>(() => undefined); });
		const chat = chatStore.createChat("What now?", "companion");
		const queued: unknown[] = [];
		startStudying(chat.id, { course: "PP", topic: "make me a fake exam for performance programming", title: "Mock exam" }, pin as never, ((q: unknown) => void queued.push(q)) as never);
		assert.match(String(chatStore.getChat(chat.id)!.planLesson), /^t-make-me-a-fake|^t-mock-exam/);
		assert.equal(queued.length, 1, "the exam starts at once");
		await new Promise((res) => setTimeout(res, 50));
		assert.equal(asked, 0, "a mock exam asks for no plan: the paper on screen is the exam");
		assert.equal(chatStore.getChat(chat.id)!.runbook, undefined, "and gets no runbook card");
	});
});
