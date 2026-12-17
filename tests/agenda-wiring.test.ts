/**
 * U06: the agenda in a session. Real stores under a throwaway data folder: a course with a v2 plan, the evidence
 * ledger, the chat record. The turn's system context holds the agenda (frame, moves with reasons, leftover); a
 * confirmed misconception comes first on the next turn; old purposes compose the one study doctrine; the context
 * stays inside its budget with 2,000 units on disk; a v1 folder is left alone.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agenda-wiring-"));
process.env.LH_DATA_DIR = DATA;

const { writeCourse, savePlan, getPlan } = await import("../src/store/folders.ts");
const { planFromLessons } = await import("../src/core/contracts/course-plan.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { sessionContextFor } = await import("../src/server/context-pack.ts");
const { setStudyflowReader } = await import("../src/server/session-brief.ts");
const { observe } = await import("../src/store/observe.ts");
const { purposeDoctrine, listPurposeSegments, effectivePromptSegments } = await import("../src/agent/prompt-segments.ts");
const { lessonMetaFor } = await import("../src/server/lesson-meta.ts");
const { estimateTokens, PACK_BUDGET } = await import("../src/core/context-pack.ts");

const L = (id: string, title: string, requires: string[], concepts: string[], hours = "1") => ({ id, title, requires, hours, concepts, teaches: "x", experience: "y", status: "todo" as const });
const day = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const LOG = path.join(DATA, "learner", "agenda-log.jsonl");

let slug = "";
function session(patch: Record<string, unknown>): string {
	const chat = chatStore.createChat("s");
	chatStore.setFolder(chat.id, slug);
	chatStore.patchChat(chat.id, patch as never);
	return chat.id;
}
const contextOf = async (id: string) => (await sessionContextFor(chatStore.getChat(id)!, id, chatStore.listChats()))!;

describe("the agenda in a session", () => {
	before(() => {
		slug = writeCourse({ title: "Machine Learning", goal: "pass", hoursPerDay: 2, why: "x", plan: "l1 | Gradient descent | none | 1 | gradient descent, learning rate | walk downhill | Run: sweep" });
		const plan = planFromLessons({ slug, title: "Machine Learning", examDate: day(12), lessons: [L("l1", "Gradient descent", [], ["gradient descent", "learning rate"]), L("l2", "Backpropagation", ["l1"], ["backpropagation", "chain rule"])] });
		for (const m of plan.modules) for (const s of m.skills) s.examWeight = 0.25;
		plan.modules[1]!.skills[0]!.requires = [plan.modules[0]!.skills[0]!.id];
		plan.lectures = [{ unit: "lec-2", eventId: "ev2", kind: "lecture", title: "Backpropagation", date: day(1), docs: [], skills: plan.modules[1]!.skills.map((s) => s.id) }];
		savePlan(slug, plan);
		setStudyflowReader(async () => ({ connected: true, ok: true, outbox: 0, courses: [], courseFolders: {}, exams: [], blocks: [], work: [] }));
	});
	after(() => {
		setStudyflowReader(null);
		fs.rmSync(DATA, { recursive: true, force: true });
	});

	it("a catch-up's system prompt holds the agenda and its leftover", async () => {
		const id = session({ purpose: "catch-up", catchUp: { item: { id: "ev2", kind: "lecture", title: "Backpropagation", date: day(-1) }, minutes: 20 } });
		const text = await contextOf(id);
		assert.match(text, /Agenda for this session \(20 min\)/);
		assert.match(text, /Still to do/i);
		assert.ok(estimateTokens(text) <= PACK_BUDGET.lesson, `${estimateTokens(text)} tokens`);
		const log = fs.readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
		assert.equal(log.at(-1).chatId, id);
		assert.ok(log.at(-1).moves.length > 0);
	});

	it("the lesson page header carries the frame line and the time plan", async () => {
		const chat = session({ purpose: "lesson", lesson: "l1" });
		const meta = await lessonMetaFor({ ...chatStore.getChat(chat)!, id: chat } as never);
		assert.ok(meta.agenda?.frame, "frame line");
		assert.match(meta.agenda!.plan, /\d+ min/);
	});

	it("after a recorded answer confirms a misconception, the next turn puts its repair first", async () => {
		const id = session({ purpose: "lesson", lesson: "l1" });
		const before = await contextOf(id);
		const first = (t: string) => t.slice(Math.max(0, t.indexOf("Agenda for this session"))).split("\n").find((l) => /^\d+\. (?!probe)/.test(l)) ?? ""; // the core's first move: probes are the diagnostic part before it
		assert.doesNotMatch(first(before), /repair/i);
		const unit = getPlan(slug)!.modules[0]!.skills[0]!.id;
		observe({ item: "q1", source: "quiz", correct: false, kind: "choice", targets: [{ folder: slug, unit, role: "primary", weight: 1 }], issue: { kind: "misconception", text: "a bigger step always converges faster" } } as never);
		const after = await contextOf(id);
		assert.match(first(after), /repair/i, first(after));
		assert.match(after, /a bigger step always converges faster/);
	});

	it("old purpose values compose the one study doctrine", () => {
		const study = purposeDoctrine("study", {})!;
		assert.ok(study.length > 200);
		assert.equal(purposeDoctrine("lesson", {}), study);
		assert.equal(purposeDoctrine("catch-up", {}), study);
		const names = listPurposeSegments().map((s) => s.purpose);
		assert.ok(names.includes("study") && names.includes("ask"));
		// How every conversation opens is one shared section (shared/13-opening.md, 12 Nov opening policy), not a purpose of its own.
		assert.ok(!names.includes("opening"));
		assert.ok(effectivePromptSegments("teacher", {}).some((s) => s.path === "shared/13-opening.md"));
		assert.ok(!names.includes("lesson") && !names.includes("catch-up"));
		// Recording evidence is said once, in the teacher's own doctrine (teacher/20-teaching.md), which every study session
		// composes; the purpose doctrine no longer repeats it (10 Nov restructure: one rule per idea, in one file).
		assert.match(effectivePromptSegments("teacher", {}).map((s) => s.sourceText).join("\n"), /call `evidence`/);
		assert.match(study, /one story/i);
	});

	it("the context stays inside its budget with 2,000 units on disk", async () => {
		const big = writeCourse({ title: "Big Course", goal: "x", hoursPerDay: 2, why: "x", plan: "l1 | A | none | 1 | a | x | Run: y" });
		const lessons = Array.from({ length: 100 }, (_, i) => L(`l${i + 1}`, `Lesson ${i + 1}`, i ? [`l${i}`] : [], Array.from({ length: 20 }, (_, j) => `idea ${i}-${j}`), "10"));
		const plan = planFromLessons({ slug: big, title: "Big Course", examDate: day(30), lessons });
		assert.ok(plan.modules.flatMap((m) => m.skills).length >= 2000);
		savePlan(big, plan);
		const chat = chatStore.createChat("big");
		chatStore.setFolder(chat.id, big);
		chatStore.patchChat(chat.id, { purpose: "lesson", lesson: "l1" } as never);
		const t0 = Date.now();
		const text = await contextOf(chat.id);
		const pack = text.slice(text.indexOf("# What you know of this learner"));
		assert.ok(estimateTokens(pack) <= PACK_BUDGET.lesson, `${estimateTokens(pack)} tokens in the pack`);
		assert.match(text, /Agenda for this session/);
		const agendaText = text.slice(text.indexOf("Agenda for this session"));
		assert.ok(estimateTokens(agendaText.split("\n\n---")[0]!) < 1200, "the agenda itself stays small");
		assert.ok(Date.now() - t0 < 20_000, "built in a reasonable time");
	});

	it("a v1 folder has no agenda and is left as it was", async () => {
		const v1 = writeCourse({ title: "Old Course", goal: "x", hoursPerDay: 2, why: "x", plan: "l1 | Basics | none | 1 | basics | x | Run: y" });
		const chat = chatStore.createChat("old");
		chatStore.setFolder(chat.id, v1);
		chatStore.patchChat(chat.id, { purpose: "lesson", lesson: "l1" } as never);
		assert.doesNotMatch(await contextOf(chat.id), /Agenda for this session/);
	});
});
