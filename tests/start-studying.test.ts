/**
 * start_studying: the companion's commit tool. A companion chat becomes the work the learner chose, in the SAME chat:
 * filed under the course, kind teach (the teacher's by its record, no synthetic probe_done), retitled, and the teacher's start queued. The next turn is
 * composed from the record, so it is the teacher with the course loaded. Faux models only; run through scripts/test-safe.mjs.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Type } from "typebox";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { CalBlock, CompanionInput } from "../src/core/companion.ts";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-start-studying-"));
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { startStudying } = await import("../src/server/start-studying.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { writeCourse, updateFolderMeta, getFolder, markLesson } = await import("../src/store/folders.ts");
const { hasProbeDone } = await import("../src/core/native-messages.ts");
const { chatAgent } = await import("../src/core/chat-role.ts");
const { startStudyingTools } = await import("../src/agent/tools/start-studying.ts");
const { companionTools } = await import("../src/agent/tools/companion.ts");
const { createTeacherAgent, createCompanionAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { matchLesson, topicStartText, START_STUDYING_ACK, studyTitle } = await import("../src/core/start-studying.ts");
const { needsContinuation } = await import("../src/core/native-messages.ts");
const topicText = (c: boolean) => topicStartText("caches", c);
const START_ACK = START_STUDYING_ACK;

const now = new Date(2026, 10, 6, 10, 0);
const at = (daysAgo: number, h = 9) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h, 0, 0, 0); return d.getTime(); };
const block = (id: string, daysAgo: number, over: Partial<CalBlock> = {}): CalBlock => ({ id, title: `Block ${id}`, course: "ML1", startMs: at(daysAgo), endMs: at(daysAgo) + 2 * 3600_000, durationMin: 120, kind: "study", ...over });
const input = (blocks: CalBlock[]): CompanionInput => ({ now, connected: true, stale: false, blocks, work: [], studied: [], courses: [], recent: [] });

const slug = writeCourse({
	title: "Machine Learning", goal: "pass", hoursPerDay: 2, why: "x",
	plan: "l1 | Gradient descent | none | 1 | gradient descent, learning rate | walk downhill | Run: sweep\nl2 | Backpropagation | l1 | 2 | backpropagation, chain rule | reuse gradients | Data: a tiny net",
});
updateFolderMeta(slug, { studyflowCourse: "ML1" });

const queued: { id: string; content?: unknown }[] = [];
const queue = (s: { id: string; content?: unknown }) => void queued.push(s);
const companion = (title = "What do I have today?") => chatStore.createChat(title, "companion");
const bind = (chatId: string, spec: Parameters<typeof startStudying>[1], blocks: CalBlock[] = []) => startStudying(chatId, spec, input(blocks), queue as never);
const folderEntryPairs = (chatId: string) => chatStore.getChat(chatId)!.messages.filter((m) => (m as { model?: string }).model === "synthetic-folder-entry").length;

describe("start_studying binds the companion chat", () => {
	it("a lesson of a course: filed, lesson marked, teach kind, the teacher's by its record, retitled, start queued", () => {
		const chat = companion();
		const r = bind(chat.id, { course: "machine learning", lesson: "backprop" });
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.kind, "teach");
		assert.equal(rec.folder, slug);
		assert.equal(rec.lesson, "l2");
		assert.equal(rec.purpose, "lesson");
		assert.equal(rec.title, "Backpropagation");
		assert.equal(folderEntryPairs(chat.id), 0, "no synthetic probe_done (12 Nov opening policy)");
		assert.equal(hasProbeDone(rec.messages), false);
		assert.equal(chatAgent(rec), "teacher", "the record makes it the teacher's");
		assert.equal(getFolder(slug)!.lessons.find((l) => l.id === "l2")!.chatId, chat.id);
		assert.equal(queued.at(-1)!.id, `steer_probe_${chat.id}`);
	});

	it("no lesson named: the course's next lesson, tied to the calendar block", () => {
		const chat = companion();
		const r = bind(chat.id, { block: "b7" }, [block("b7", -1, { taskId: "t9" })]);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.kind, "teach");
		assert.equal(rec.folder, slug);
		assert.equal(rec.lesson, getFolder(slug)!.lessons.find((l) => l.chatId === chat.id)!.id);
		assert.deepEqual(rec.studyflow, { course: "ML1", blockId: "b7", taskId: "t9" });
	});

	it("a missed block: a catch-up session in the course folder", () => {
		const chat = companion();
		const r = bind(chat.id, { block: "b1" }, [block("b1", 3, { title: "Graphs and trees" })]);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.kind, "teach");
		assert.equal(rec.purpose, "catch-up");
		assert.equal(rec.folder, slug);
		assert.equal(rec.catchUp!.item.id, "b1");
		assert.equal(rec.catchUp!.item.title, "Graphs and trees");
		assert.equal(rec.catchUp!.minutes, 120);
		assert.deepEqual(rec.studyflow, { course: "ML1", blockId: "b1" });
		assert.equal(rec.title, "Catch-up: Graphs and trees");
		assert.equal(folderEntryPairs(chat.id), 0);
		assert.equal(chatAgent(rec), "teacher");
		assert.equal(queued.at(-1)!.id, `steer_probe_${chat.id}`);
	});

	it("a plain topic: a teacher chat with no folder, no menu, one short teaching start", () => {
		const chat = companion();
		const r = bind(chat.id, { topic: "spatial locality" });
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.kind, "teach");
		assert.equal(rec.folder, undefined);
		assert.equal(rec.title, "spatial locality");
		assert.equal(hasProbeDone(rec.messages), false);
		assert.equal(chatAgent(rec), "teacher");
		const text = String(queued.at(-1)!.content);
		assert.match(text, /spatial locality/);
		assert.doesNotMatch(text, /before you teach|ONE open question/); // the lesson carries on, it does not quiz
		assert.match(text, /No list of options/);
	});

	it("a topic inside a course: filed there, studied as a topic", () => {
		const chat = companion();
		assert.ok("text" in bind(chat.id, { course: "ML1", topic: "momentum" }));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.folder, slug);
		assert.equal(rec.lesson, undefined);
		assert.equal(rec.title, "momentum");
		assert.match(String(queued.at(-1)!.content), /in this course/);
	});

	it("the title is short and human: the model's own label, else the topic's first clause, never the whole brief", () => {
		const brief = "Pick a paper for MB Assignment 2: deadlines 21 Nov for selection, then the written report; the learner wants to scout candidates (contact: prof@uni.example)";
		const a = companion();
		assert.ok("text" in bind(a.id, { topic: brief, title: "Picking your MB paper" }));
		assert.equal(chatStore.getChat(a.id)!.title, "Picking your MB paper");
		const b = companion();
		assert.ok("text" in bind(b.id, { topic: brief }));
		const t = chatStore.getChat(b.id)!.title;
		assert.equal(t, "Pick a paper for MB Assignment 2");
		assert.ok(t.length <= 48 && !/prof@|deadline/.test(t));
		// a title that is itself a sentence is not taken over the topic
		assert.ok(studyTitle(brief, brief).length <= 48);
		assert.equal(studyTitle("spatial locality"), "spatial locality");
		assert.equal(studyTitle("  "), "Study");
	});

	it("a successful start leaves nothing owed: the open client sends no foreground continuation beside the lesson start", () => {
		const call = (id: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "start_studying", arguments: { topic: "x" } }], stopReason: "toolUse", timestamp: 1 }) as never;
		const result = (id: string, isError: boolean) => ({ role: "toolResult", toolCallId: id, toolName: "start_studying", content: [{ type: "text", text: START_STUDYING_ACK }], isError, timestamp: 2 }) as never;
		const user = { role: "user", content: "okay, let's pick a paper.", timestamp: 0 } as never;
		assert.equal(needsContinuation([user, call("s1"), result("s1", false)]), false);
		assert.equal(needsContinuation([user, call("s2"), result("s2", true)]), true, "a refused start is still answered by the model");
	});

	it("refuses what does not exist and leaves the chat a companion; a second start is refused", () => {
		const chat = companion();
		const before = queued.length;
		for (const spec of [{ course: "astrology" }, { course: "ML1", lesson: "quantum" }, { block: "nope" }, {}, { catchUp: true, topic: "x" }]) {
			const r = bind(chat.id, spec);
			assert.ok("error" in r, JSON.stringify(spec));
		}
		assert.equal(chatStore.getChat(chat.id)!.kind, "companion");
		assert.equal(folderEntryPairs(chat.id), 0);
		assert.equal(queued.length, before);
		assert.ok("text" in bind(chat.id, { topic: "caches" }));
		const queuedBefore = queued.length;
		const again = bind(chat.id, { topic: "caches" });
		assert.ok("error" in again && /already started/.test(again.error) && /^Already on this/.test(again.error) && /switching/.test(again.error));
		assert.equal(queued.length, queuedBefore, "no wake for the same target");
	});

	it("matchLesson takes an id, a title or a part of one", () => {
		const ls = [{ id: "l1", title: "Gradient descent" }, { id: "l2", title: "Backpropagation" }];
		assert.equal(matchLesson(ls, "l2")?.id, "l2");
		assert.equal(matchLesson(ls, "gradient")?.id, "l1");
		assert.equal(matchLesson(ls, "Lecture on Backpropagation")?.id, "l2");
		assert.equal(matchLesson(ls, "kernels"), undefined);
	});
});

describe("the tool", () => {
	it("a StudyFlow block title is retitled readably, never the raw string", () => {
		const raw = "Deep Work · ML1: Project - Part 1: Learn: OpenGL 4.5 pipeline and GLFW";
		const chat = companion();
		assert.ok("text" in bind(chat.id, { block: "b9", catchUp: true }, [block("b9", 3, { title: raw })]));
		assert.equal(chatStore.getChat(chat.id)!.title, "Catch-up: OpenGL 4.5 pipeline and GLFW");
	});

	it("the teacher registry carries the companion's read tools (start_studying only when wired)", async () => {
		const { createTeacherTools } = await import("../src/agent/tools.ts");
		const reads = { calendar: async () => "", course: async () => "", today: { review: () => ({ due: [], later: 0, exams: [] }), next: async () => ({ next: [], stale: false, pending: false }), reading: () => [], bridges: () => [], readiness: () => [] } };
		const names = Object.keys(createTeacherTools({ chatId: "x", chatStore, jobStore: {} as never, spawn: () => {}, reads } as never));
		for (const n of ["calendar_range", "course_info", "review_due", "study_next", "reading_pickup", "bridges", "readiness"]) assert.ok(names.includes(n), n);
		assert.ok(!names.includes("start_studying"), "not offered unless the host wires it");
		const wired = createTeacherTools({ chatId: "x", chatStore, jobStore: {} as never, spawn: () => {}, reads, start: async () => ({ text: "ok" }) } as never) as Record<string, { description: string }>;
		assert.ok("start_studying" in wired);
		assert.match(wired.start_studying!.description, /ONLY when the learner has clearly committed/);
		assert.match(wired.start_studying!.description, /Never for a passing question/);
	});

	it("is in the companion's list when wired, ends the turn on success, and is an error result on failure", async () => {
		const ctx = { calendar: async () => "", course: async () => "", concept: () => "", link: async () => ({ markdown: "" }) };
		assert.ok(!("start_studying" in companionTools(ctx)));
		const tools = companionTools({ ...ctx, start: async (s) => (s.topic ? { text: "ok" } : { error: "Say what they chose." }) });
		assert.ok("start_studying" in tools);
		const t = startStudyingTools(async () => ({ text: "ok" })).start_studying!;
		const done = (await t.execute("c1", { topic: "x" }, undefined as never)) as { terminate?: boolean };
		assert.equal(done.terminate, true);
		const bad = startStudyingTools(async () => ({ error: "Say what they chose." })).start_studying!;
		await assert.rejects(async () => bad.execute("c2", {}, undefined as never), /Say what they chose/);
	});
});

describe("the next turn", () => {
	it("is the teacher with the course's lessons in its context, not the companion or the prober", async () => {
		const chat = companion();
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		assert.ok("text" in bind(chat.id, { course: "ML1", lesson: "l1" }));
		const faux = createFauxCore({});
		faux.setResponses([() => fauxAssistantMessage([fauxText("Imagine standing on a hill in fog.")])]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		let seen: { teaching: boolean; sessionContext?: string; tools: string[] } | undefined;
		const ack = await handleChatRequest(
			new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "go" } }) }),
			(opts) => {
				const agent = createTeacherAgent(undefined, { ...opts, engine });
				seen = { teaching: opts.teaching, sessionContext: opts.sessionContext, tools: agent.state.tools.map((x) => x.name) };
				return agent;
			},
		);
		assert.equal(ack.status, 200);
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.equal(seen!.teaching, true);
		assert.match(seen!.sessionContext ?? "", /Backpropagation/);
		assert.match(seen!.sessionContext ?? "", /Gradient descent/);
		assert.equal(chatStore.getChat(chat.id)!.kind, "teach");
	});
});

const cgSlug = writeCourse({
	title: "Computer Graphics", goal: "pass", hoursPerDay: 2, why: "x",
	plan: "g1 | Rasterisation | none | 1 | rasterisation | triangles to pixels | Run: fill\ng2 | Shading models | g1 | 2 | phong shading | light on a surface | Run: shade",
});
updateFolderMeta(cgSlug, { studyflowCourse: "CG1" });
const mbSlug = writeCourse({
	title: "Medical Biology", goal: "pass", hoursPerDay: 2, why: "x",
	plan: "m1 | Paper selection | none | 1 | paper selection | choose sources | Run: pick\nm2 | Cell signalling | m1 | 2 | signalling | messengers | Run: map",
});
updateFolderMeta(mbSlug, { studyflowCourse: "MB1" });
const lessonStatus = (slug: string, id: string) => getFolder(slug)!.lessons.find((l) => l.id === id)!.status;

describe("start_studying from inside a lesson moves the same chat", () => {
	it("lesson A (CG) to lesson B (MB): A is put down, the record belongs to B, one chat", () => {
		const chat = companion();
		assert.ok("text" in bind(chat.id, { course: "CG1", lesson: "g2" }));
		assert.equal(lessonStatus(cgSlug, "g2"), "doing");
		const before = chatStore.getChat(chat.id)!.messages.length;
		const r = bind(chat.id, { course: "MB1", lesson: "m1" });
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.notEqual(lessonStatus(cgSlug, "g2"), "doing", "the old lesson is no longer open");
		assert.equal(lessonStatus(mbSlug, "m1"), "doing");
		assert.equal(rec.folder, mbSlug);
		assert.equal(rec.lesson, "m1");
		assert.equal(rec.purpose, "lesson");
		assert.equal(rec.atLesson, undefined);
		assert.equal(rec.catchUp, undefined);
		assert.equal(rec.kind, "teach");
		assert.equal(rec.title, "Paper selection");
		assert.ok(rec.messages.length >= before, "the old lesson's messages stay in the history");
		assert.equal(folderEntryPairs(chat.id), 0, "no entry pair, before or after the move");
		const wake = queued.at(-1)!;
		assert.notEqual(wake.id, `steer_probe_${chat.id}`, "its own wake id, so delivery does not skip it");
		assert.doesNotMatch(String(wake.content) + rec.title, /(folder|switch|new chat|another chat|session)/i);
	});

	it("a finished lesson stays done; studyflow and catch-up fields of the old target are cleared", () => {
		const chat = companion();
		assert.ok("text" in bind(chat.id, { block: "bk", catchUp: true }, [block("bk", 3, { course: "CG1", title: "Lecture on shading" })]));
		assert.equal(chatStore.getChat(chat.id)!.purpose, "catch-up");
		assert.ok("text" in bind(chat.id, { course: "CG1", lesson: "g1" }));
		markLesson(cgSlug, "g1", "done", { chatId: chat.id });
		assert.ok("text" in bind(chat.id, { course: "MB1", topic: "peer review" }));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(lessonStatus(cgSlug, "g1"), "done");
		assert.equal(rec.folder, mbSlug);
		assert.equal(rec.lesson, undefined);
		assert.equal(rec.catchUp, undefined);
		assert.equal(rec.studyflow, undefined);
		assert.equal(rec.title, "peer review");
	});

	it("the same work again is refused; a practice chat cannot move", () => {
		const chat = companion();
		assert.ok("text" in bind(chat.id, { course: "MB1", lesson: "m2" }));
		const again = bind(chat.id, { course: "MB1", lesson: "m2" });
		assert.ok("error" in again && /already started/.test(again.error));
		assert.equal(lessonStatus(mbSlug, "m2"), "doing");
		const practice = chatStore.createChat("drill", "practice");
		assert.ok("error" in bind(practice.id, { course: "MB1", lesson: "m1" }));
	});

	it("the next turn composes B's context, not A's", async () => {
		const chat = companion();
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		assert.ok("text" in bind(chat.id, { course: "CG1", lesson: "g1" }));
		assert.ok("text" in bind(chat.id, { course: "MB1", lesson: "m2" }));
		const faux = createFauxCore({});
		faux.setResponses([() => fauxAssistantMessage([fauxText("Start with what messengers do.")])]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		let ctx: string | undefined;
		const ack = await handleChatRequest(
			new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "go" } }) }),
			(opts) => { ctx = opts.sessionContext; return createTeacherAgent(undefined, { ...opts, engine }); },
		);
		assert.equal(ack.status, 200);
		const handle = runningTurn(chat.id);
		if (handle) await new Response(handle.subscribe()).text();
		assert.match(ctx ?? "", /Cell signalling/);
		assert.match(ctx ?? "", /Medical Biology/);
		assert.doesNotMatch(ctx ?? "", /Rasterisation|Shading models/);
	});
});

describe("the companion prompt", () => {
	it("commits with start_studying, keeps app_link for pages, and never speaks of chats, folders or switching to the learner", async () => {
		const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
		const prompt = composeInstructions("companion");
		assert.match(prompt, /`start_studying`/);
		assert.match(prompt, /[Uu]se `app_link` only when they ask for a page/);
		assert.doesNotMatch(prompt, /start the next lesson of a course, catch up on a missed block/);
		assert.match(prompt, /Never say that you are starting, opening, switching or moving anything, and never mention chats, folders or sessions/);
		assert.doesNotMatch(prompt, /a lesson is a different place|send them there/);
		const wake = [topicText(false), topicText(true), START_ACK].join("\n");
		assert.doesNotMatch(wake, /\b(folder|switch|new chat|another chat)\b/i);
	});
});

describe("the chat view follows the bind without a reload", () => {
	it("adopts the record's kind and title when it syncs, and shows no banner for the change", () => {
		const src = fs.readFileSync(path.join(import.meta.dirname, "..", "components", "chat.tsx"), "utf8");
		assert.match(src, /const \[kind, setKind\] = useState\(kindProp\)/);
		assert.match(src, /if \(record\.kind\) setKind\(record\.kind\)/);
		assert.match(src, /if \(record\.title && !renamingRef\.current\) setTitleText\(record\.title\)/);
		assert.match(src, /setLessonPage\(record\.lessonPage\)/);
	});
	it("the lesson page facts appear on the record right after the bind (what GET /api/chats/[id] serves), no reload", async () => {
		const { lessonPageFor } = await import("../src/server/lesson-meta.ts");
		const chat = companion();
		assert.equal(await lessonPageFor(chatStore.getChat(chat.id)!), undefined, "a companion is not a lesson page");
		const r = bind(chat.id, { course: "machine learning", lesson: "backprop" });
		assert.ok("text" in r, JSON.stringify(r));
		const page = await lessonPageFor(chatStore.getChat(chat.id)!);
		assert.equal(page?.lessonId, "l2");
		assert.equal(page?.course, "Machine Learning");
	});
});

describe("the teacher names the work in words: one resolver", () => {
	const mbBlock = block("mb-sel", -1, { course: "MB1", title: "Deep Work · MB1: Assignment 2- Scientific papers (10p): Paper selection", taskId: "t-mb" });
	const cgBlock = block("cg-gl", -1, { course: "CG1", title: "Deep Work · CG1: Project: Learn: OpenGL" });
	const inCg = () => { const c = companion(); assert.ok("text" in bind(c.id, { course: "CG1", lesson: "g2" })); return c.id; };

	it("topic only, from a CG lesson: the MB StudyFlow block is found and the chat moves to the MB folder", () => {
		const id = inCg();
		const r = bind(id, { topic: "MB1 paper selection" }, [cgBlock, mbBlock]);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(id)!;
		assert.equal(rec.folder, mbSlug);
		assert.equal(rec.studyflow?.blockId, "mb-sel");
		assert.equal(rec.title, "MB1 paper selection");
		assert.notEqual(lessonStatus(cgSlug, "g2"), "doing");
	});

	it("words with filler resolve the same way; a course word alone files the chat in that course", () => {
		const id = inCg();
		assert.ok("text" in bind(id, { topic: "ok now let's do the MB1 paper selection instead" }, [mbBlock]));
		assert.equal(chatStore.getChat(id)!.folder, mbSlug);
		const id2 = inCg();
		assert.ok("text" in bind(id2, { topic: "MB1" }));
		assert.equal(chatStore.getChat(id2)!.folder, mbSlug);
	});

	it("open work (no block) resolves to its course", () => {
		const id = inCg();
		const inp = { ...input([]), work: [{ taskId: "t9", course: "MB1", title: "Assignment 2- Scientific papers (10p): Paper selection" }] };
		assert.ok("text" in startStudying(id, { topic: "paper selection" }, inp, queue as never));
		const rec = chatStore.getChat(id)!;
		assert.equal(rec.folder, mbSlug);
		assert.equal(rec.studyflow?.taskId, "t9");
	});

	it("ambiguous words move nothing: no title change, no folder change", () => {
		const id = inCg();
		const a = block("a", -1, { course: "CG1", title: "Deep Work · CG1: Paper selection" });
		const before = chatStore.getChat(id)!;
		const r = bind(id, { topic: "paper selection" }, [mbBlock, a]);
		assert.ok("error" in r && /one short question/.test(r.error), JSON.stringify(r));
		const after = chatStore.getChat(id)!;
		assert.equal(after.title, before.title);
		assert.equal(after.folder, cgSlug);
		assert.equal(after.lesson, "g2");
	});

	it("the WRONG course arg loses to the learner's words: CG + 'MB1 paper selection' files to MB, binds the block, then 'already on this'", () => {
		const id = inCg();
		const r = bind(id, { course: "CG1", topic: "MB1 paper selection" }, [cgBlock, mbBlock]);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(id)!;
		assert.equal(rec.folder, mbSlug);
		assert.equal(rec.studyflow?.blockId, "mb-sel");
		assert.equal(rec.title, "MB1 paper selection");
		const again = bind(id, { course: "CG1", topic: "MB1 paper selection" }, [cgBlock, mbBlock]);
		assert.ok("error" in again && /Already on this/.test(again.error), JSON.stringify(again));
	});

	it("an ambiguous topic (two courses, no course arg) moves nothing: folder, title, lesson, studyflow unchanged", () => {
		const id = inCg();
		const a = block("a", -1, { course: "CG1", title: "Deep Work · CG1: Paper selection" });
		const before = chatStore.getChat(id)!;
		const r = bind(id, { topic: "paper selection" }, [mbBlock, a]);
		assert.ok("error" in r && /one short question/.test(r.error), JSON.stringify(r));
		const after = chatStore.getChat(id)!;
		assert.equal(after.folder, before.folder);
		assert.equal(after.title, before.title);
		assert.equal(after.lesson, before.lesson);
		assert.deepEqual(after.studyflow, before.studyflow);
	});

	it("the companion agent's start_studying is wrapped too: other tools are refused after the move", async () => {
		const mk = (name: string) => ({ name, label: name, description: name, parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: null }) }) as never;
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const agent = createCompanionAgent({} as never, { engine, tools: { start_studying: mk("start_studying"), calendar_range: mk("calendar_range") } as never });
		const by = (n: string) => agent.state.tools.find((x: { name: string }) => x.name === n)!;
		await by("start_studying").execute("1", {} as never);
		const r = await by("calendar_range").execute("2", {} as never);
		assert.equal((r as { isError?: boolean }).isError, true);
	});

	it("a tool call after a successful start_studying in the same turn is refused", async () => {
		const { endTurnAfterMove } = await import("../src/agent/tool-execute.ts");
		let shown = 0;
		const mk = (name: string, fail = false) => ({ name, label: name, description: name, parameters: {}, execute: async () => { if (name !== "start_studying") shown++; return { content: [{ type: "text" as const, text: "ok" }], details: null, ...(fail ? { isError: true } : {}) }; } }) as never;
		const t = endTurnAfterMove([mk("start_studying"), mk("send_to_user"), mk("ask_user_question")]);
		const by = (n: string) => t.tools.find((x) => x.name === n)!;
		assert.equal(t.ended(), false);
		await by("send_to_user").execute("1", {} as never);
		assert.equal(shown, 1);
		await by("start_studying").execute("2", {} as never);
		assert.equal(t.ended(), true);
		const r = await by("send_to_user").execute("3", {} as never);
		assert.equal((r as { isError?: boolean }).isError, true);
		const q = await by("ask_user_question").execute("4", {} as never);
		assert.equal((q as { isError?: boolean }).isError, true);
		assert.equal(shown, 1);
		t.reset();
		assert.equal(t.ended(), false);
	});

	it("a failed start never retitles", () => {
		const id = inCg();
		const title = chatStore.getChat(id)!.title;
		assert.ok("error" in bind(id, { course: "Nonexistent", topic: "x" }));
		assert.equal(chatStore.getChat(id)!.title, title);
		assert.equal(chatStore.getChat(id)!.folder, cgSlug);
	});

	it("course_mark after the move does not file the chat back", async () => {
		const id = inCg();
		assert.ok("text" in bind(id, { topic: "something with no course at all xyz" }));
		const rec = chatStore.getChat(id)!;
		chatStore.saveMessages(id, [...rec.messages, { id: "m_x", role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "start_studying", arguments: {} }], timestamp: 1 } as never]);
		const { mindTools } = await import("../src/agent/tools/mind.ts");
		await (mindTools({ chatId: id, chatStore }).course_mark as any).execute("c", { title: "CG", lessonId: "g2", status: "doing" });
		assert.equal(chatStore.getChat(id)!.folder, undefined, "still where it moved to");
		assert.equal(chatStore.getChat(id)!.lesson, undefined);
	});

	it("a switch request typed into an open question card is not an answer: the teacher prompt says so", async () => {
		const { readFileSync } = await import("node:fs");
		const md = readFileSync(new URL("../src/agent/prompts/teacher/20-teaching.md", import.meta.url), "utf8");
		assert.match(md, /really a request for other work[^.]*is not an answer: no verdict[^.]*call `start_studying`/);
	});
});
