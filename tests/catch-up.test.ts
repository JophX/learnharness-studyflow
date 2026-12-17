/**
 * Catch-up (D02 for tonight's scenario): StudyFlow's Focus opens /study?purpose=catch-up&course=..&lecture=..&minutes=..
 * With the real course folders EMPTY (no documents, no lessons) the path must still work: the folder is found or
 * created, a catch-up session is created or resumed, its first turn asks for the material in one short message, the
 * brief carries "Catch-up: <title> (<date>), <n> min", and the "still to do" list is stored for a later sync.
 * Faux models only. Run through scripts/test-safe.mjs.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-catch-up-"));
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const core = await import("../src/core/catch-up.ts");
const { sessionBrief } = await import("../src/core/session-brief.ts");
const { writeCourse, updateFolderMeta, getFolder, ensureFolder, listFolders } = await import("../src/store/folders.ts");
const { saveNote, listDocs } = await import("../src/store/library.ts");
const { nudgeCatchUpWrapUp } = await import("../src/server/catch-up.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { lessonReports } = await import("../src/store/learner.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { lessonReportTools } = await import("../src/agent/tools/lesson-report.ts");
const { purposeDoctrine } = await import("../src/agent/prompt-segments.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { setTurnRunner } = await import("../src/server/jobs.ts");
const { setStudyflowReader } = await import("../src/server/session-brief.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { settingsStore } = await import("../src/store/settings.ts");

const LECTURE = { id: "evt_cg_tue", kind: "lecture" as const, title: "Lecture 5: Shading and illumination", date: "2026-11-03" };
const post = (body: object) => POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const waitFor = (cond: () => boolean, ms = 8000) => new Promise<void>((resolve, reject) => {
	const t0 = Date.now();
	const tick = () => (cond() ? resolve() : Date.now() - t0 > ms ? reject(new Error("timeout")) : void setTimeout(tick, 25));
	tick();
});
const text = (r: unknown) => (r as { content: { text: string }[] }).content.map((c) => c.text).join("\n");

describe("lecture matching (pure)", () => {
	const docs = [
		{ id: "a", title: "Lecture 4 - Rasterization" },
		{ id: "b", title: "L5 slides.pdf" },
		{ id: "c", title: "Notes 2026-11-03" },
		{ id: "d", title: "Shading and illumination, handout" },
		{ id: "e", title: "Exam 2024" },
	];
	it("matches by lecture number, by date and by title words", () => {
		assert.deepEqual(core.matchItemDocs(docs, LECTURE).map((d) => d.id).sort(), ["b", "c", "d"]);
	});
	it("a number match does not take a different lecture; nothing matching is an empty list", () => {
		assert.deepEqual(core.matchItemDocs([docs[0]!, docs[4]!], LECTURE), []);
		assert.deepEqual(core.matchItemDocs([], LECTURE), []);
	});
	it("matches on the document's own text when the name says nothing", () => {
		const hit = core.matchItemDocs([{ id: "z", title: "Slides", text: "Shading and illumination\nPhong model ..." }], LECTURE);
		assert.deepEqual(hit.map((d) => d.id), ["z"]);
	});
});

describe("the link's parameters and the brief (pure)", () => {
	it("parses the contract and rejects what is not one", () => {
		const ok = core.parseCatchUp({ course: "Computer Graphics", item: LECTURE, minutes: 20 });
		assert.deepEqual(ok, { course: "Computer Graphics", item: LECTURE, minutes: 20 });
		assert.equal(core.parseCatchUp({ course: "", item: LECTURE, minutes: 20 }), null);
		assert.equal(core.parseCatchUp({ course: "CG", item: { id: "", title: "", date: "" }, minutes: 20 }), null);
		assert.equal(core.parseCatchUp({ course: "CG", item: LECTURE, minutes: 0 }), null);
		assert.equal(core.parseCatchUp({ course: "CG", item: { ...LECTURE, date: "tuesday" }, minutes: 20 })?.item.date, "");
	});
	it("the first message and the brief give the date in words, never as ISO", () => {
		for (const hasMaterial of [true, false]) {
			const text = core.catchUpStartText({ item: LECTURE, minutes: 20 }, hasMaterial);
			assert.match(text, /of Tuesday 3 November[,.]/);
			assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}/);
		}
		assert.doesNotMatch(sessionBrief({ catchUp: { item: LECTURE, minutes: 20, material: [] } }, new Date(2026, 10, 5)), /\d{4}-\d{2}-\d{2}/);
	});
	it("the brief says Catch-up: title (date), n min, and what material there is", () => {
		const out = sessionBrief({ catchUp: { item: LECTURE, minutes: 20, material: [] } }, new Date(2026, 10, 5, 20, 0));
		assert.match(out, /Catch-up [(]lecture[)]: Lecture 5: Shading and illumination \(Tuesday 3 November\), 20 min\./);
		assert.match(out, /no material for this lecture/i);
		const have = sessionBrief({ catchUp: { item: LECTURE, minutes: 20, material: ["L5 slides.pdf"] } }, new Date(2026, 10, 5, 20, 0));
		assert.match(have, /Material for this lecture: "L5 slides\.pdf"/);
	});
	it("the timer target is labelled with the lecture, carries the minutes and is owned by that chat", () => {
		assert.deepEqual(core.catchUpTimerTarget({ id: "abc", folder: "cg" }, { course: "CG", item: LECTURE, minutes: 20 }), {
			label: LECTURE.title, folder: "cg", chat: "abc", minutes: 20, studyflow: { course: "CG" },
		});
		assert.deepEqual(core.catchUpTimerTarget({ id: "abc", folder: "cg" }, { course: "CG", item: LECTURE, minutes: 20, block: "blk-7" }).studyflow, { course: "CG", blockId: "blk-7" });
	});
});

describe("next lecture (pure)", () => {
	it("is parsed when given, left out when not, and told in the brief", () => {
		const ok = core.parseCatchUp({ course: "CG", item: LECTURE, minutes: 20, next: { title: "Lecture 6: Textures", date: "2026-11-06" } })!;
		assert.deepEqual(ok.next, { title: "Lecture 6: Textures", date: "2026-11-06" });
		assert.equal(core.parseCatchUp({ course: "CG", item: LECTURE, minutes: 20 })!.next, undefined);
		assert.match(sessionBrief({ catchUp: { item: LECTURE, minutes: 20, next: ok.next } }, new Date(2026, 10, 5)), /Next: Lecture 6: Textures \(Friday 6 November\)\./);
	});
	it("the block id of a Focus link is parsed and kept", () => {
		assert.equal(core.parseCatchUp({ course: "CG", item: LECTURE, minutes: 20, block: "blk-7" })!.block, "blk-7");
		assert.equal(core.parseCatchUp({ course: "CG", item: LECTURE, minutes: 20 })!.block, undefined);
	});
});

describe("the catch-up session (empty course folders)", () => {
	const seen: string[] = [];
	const engineRef = { engine: undefined as never as PiEngine };
	const made: string[] = [];
	let cgSlug = "";
	before(() => {
		settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } } });
		setStudyflowReader(async () => ({ connected: false, ok: false, outbox: 0, courses: [], courseFolders: {}, exams: [], blocks: [], work: [] }));
		// The real shape: a folder with only a title and studyflowCourse.
		cgSlug = ensureFolder("CG");
		updateFolderMeta(cgSlug, { studyflowCourse: "CG" });
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxText("Please send the slides.")]), fauxAssistantMessage([fauxText("Second.")]), fauxAssistantMessage([fauxText("Third.")]), fauxAssistantMessage([fauxText("Fourth.")]), fauxAssistantMessage([fauxText("Fifth.")]), fauxAssistantMessage([fauxText("Sixth.")])]);
		const streamFn: typeof faux.streamSimple = (model, context, options) => {
			seen.push(JSON.stringify({ system: (context as { systemPrompt?: string }).systemPrompt, messages: context.messages }));
			return faux.streamSimple(model, context, options);
		};
		const engine = { model: faux.getModel(), streamFn };
		engineRef.engine = engine as never;
		setTurnRunner(async (chatId, input) => {
			const res = await handleChatInput(chatId, input, (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages, sessionContext: opts.sessionContext }));
			await res.arrayBuffer().catch(() => undefined);
			return res.status;
		});
	});
	after(() => {
		setStudyflowReader(null);
		setTurnRunner(null as never);
		fs.rmSync(process.env.LH_DATA_DIR!, { recursive: true, force: true });
	});

	const body = (course: string, extra: object = {}) => ({ purpose: "catch-up", catchUp: { course, item: LECTURE, minutes: 20 }, ...extra });

	it("finds the folder by studyflowCourse (any case) and stores purpose, lecture and minutes", async () => {
		const res = await post(body("cg"));
		assert.equal(res.status, 200);
		const j = (await res.json()) as { id: string; folder: string; resumed?: boolean };
		made.push(j.id);
		assert.equal(j.folder, cgSlug);
		assert.notEqual(j.resumed, true);
		const rec = chatStore.getChat(j.id)!;
		assert.equal(rec.folder, cgSlug);
		assert.equal(rec.purpose, "catch-up");
		assert.deepEqual(rec.catchUp?.item, LECTURE);
		assert.equal(rec.catchUp?.minutes, 20);
		assert.equal(rec.studyflow?.course, "cg");
		assert.equal(listFolders().length, 1, "no second folder");
	});

	it("the first turn runs by itself and asks for the material, in one short message with three ways out", async () => {
		const id = made[0]!;
		await waitFor(() => (chatStore.getChat(id)?.messages ?? []).some((m) => m.role === "assistant" && (m as { provider?: string }).provider !== "synthetic"));
		assert.equal(chatStore.getChat(id)!.messages.filter((m) => m.role === "user").length, 0);
		assert.equal(seen.length, 1);
		assert.match(seen[0]!, /drop the slides or PDF here/i);
		assert.match(seen[0]!, /paste the page or text/i);
		assert.match(seen[0]!, /teach from the course topic without material/i);
		assert.match(seen[0]!, /Catch-up [(]lecture[)]: Lecture 5: Shading and illumination \(Tuesday 3 November\), 20 min/);
		assert.match(seen[0]!, /no material for this lecture/i);
		assert.match(seen[0]!, /Still to do/i, "the catch-up doctrine is in the system prompt");
	});

	it("a second press of the link resumes that chat, with the new minutes, and starts no second turn", async () => {
		const res = await post({ purpose: "catch-up", catchUp: { course: "CG", item: LECTURE, minutes: 30 } });
		const j = (await res.json()) as { id: string; resumed?: boolean };
		assert.equal(j.id, made[0]);
		assert.equal(j.resumed, true);
		assert.equal(chatStore.getChat(j.id)!.catchUp?.minutes, 30);
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(seen.length, 1);
	});

	it("a course with no folder gets one, named after the course, tied to StudyFlow's name", async () => {
		const res = await post(body("Mobile Robotics"));
		const j = (await res.json()) as { id: string; folder: string };
		made.push(j.id);
		const f = getFolder(j.folder)!;
		assert.equal(f.title, "Mobile Robotics");
		assert.equal(f.studyflowCourse?.toLowerCase(), "mobile robotics");
		const again = (await (await post(body("mobile robotics"))).json()) as { folder: string };
		assert.equal(again.folder, j.folder, "found the second time, not created again");
	});

	it("material in the folder is matched: the brief names it and the start message teaches from it", async () => {
		saveNote({ folder: cgSlug, title: "L5 slides", text: "# Shading\nPhong model: ambient, diffuse, specular." });
		const res = await post(body("CG", { catchUp: { course: "CG", item: { ...LECTURE, id: "evt_cg_tue2" }, minutes: 15 } }));
		const j = (await res.json()) as { id: string };
		made.push(j.id);
		await waitFor(() => seen.some((s) => /Material for this lecture: \\"L5 slides\\"/.test(s)));
		const mine = seen.find((s) => /Material for this lecture/.test(s))!;
		assert.doesNotMatch(mine, /Teach nothing yet and ask nothing else/);
		assert.match(mine, /from the lecture material named in the session brief/);
	});

	it("the catch-up doctrine plans the minutes, teaches the core first and ends with a still-to-do list", () => {
		const d = purposeDoctrine("catch-up", {})!;
		assert.match(d, /minutes/i);
		assert.match(d, /exam/i);
		assert.match(d, /still to do/i);
		assert.match(d, /without material/i);
		assert.match(d, /not following (their|your) slides/i);
	});

	it("lesson_report stores the still-to-do list on the session and in the report", async () => {
		const id = made[0]!;
		const tools = lessonReportTools({ chatId: id, chatStore });
		const out = text(await tools.lesson_report!.execute("c1", {
			skills: [{ skill: "Phong model", evidence: "named the three terms", held: "solid" }],
			misconceptions: [], pace: "steady", words: [],
			stillToDo: [
				{ topic: "Gouraud vs Phong shading", minutes: 15, importance: 1 },
				{ topic: "Texture mapping", minutes: 10, importance: 2 },
			],
		} as never));
		assert.match(out, /saved/i);
		const stored = chatStore.getChat(id)!.catchUp!;
		assert.deepEqual(stored.stillToDo?.map((s) => s.topic), ["Gouraud vs Phong shading", "Texture mapping"]);
		assert.equal(stored.stillToDo![0]!.minutes, 15);
		assert.equal(typeof stored.stillToDoAt, "string");
		const r = lessonReports().find((x) => x.chatId === id)!;
		assert.equal(r.stillToDo?.length, 2);
		assert.equal(r.item?.id, LECTURE.id);
	});

	it("a PDF dropped in the chat (its path in the message) becomes a folder document, read in the same turn", async () => {
		const pdf = path.resolve("tests/fixtures/semester/Machine Learning/ML2301 Lecture 5 - Neural networks.pdf");
		assert.ok(fs.existsSync(pdf), "fixture exists");
		const lecture = { id: "evt_nn", title: "Lecture 5: Neural networks", date: "2026-11-04" };
		const j = (await (await post({ purpose: "catch-up", catchUp: { course: "ML", lecture, minutes: 20 } })).json()) as { id: string; folder: string };
		made.push(j.id);
		await waitFor(() => seen.length >= 4 && chatStore.getChat(j.id)!.messages.some((m) => m.role === "assistant" && (m as { provider?: string }).provider !== "synthetic"));
		assert.equal(listDocs(j.folder).length, 0);
		const before = seen.length;
		const { quoteFilePath } = await import("../src/core/file-paths.ts");
		const res = await handleChatInput(j.id, { type: "text", text: `here ${quoteFilePath(pdf)}` } as never, (opts) => createTeacherAgent(undefined, { engine: engineRef.engine, messages: opts.messages, sessionContext: opts.sessionContext }));
		await res.arrayBuffer().catch(() => undefined);
		await waitFor(() => seen.length > before);
		const docs = listDocs(j.folder);
		assert.equal(docs.length, 1, "now a document of that course folder");
		assert.equal(docs[0]!.fileName, path.basename(pdf));
		const sent = seen.slice(before).join(" ");
		assert.match(sent, /Neural networks/, "the same turn's context lists it");
		assert.match(sent, /Material for this lecture/);
		// dropping the same file again adds nothing
		const again = await handleChatInput(j.id, { type: "text", text: `again ${quoteFilePath(pdf)}` } as never, (opts) => createTeacherAgent(undefined, { engine: engineRef.engine, messages: opts.messages, sessionContext: opts.sessionContext }));
		await again.arrayBuffer().catch(() => undefined);
		await new Promise((r) => setTimeout(r, 400));
		assert.equal(listDocs(j.folder).length, 1);
	});

	it("when the minutes run out or Finish is pressed with no list, the teacher is nudged once; with a list, never", async () => {
		const wake: string[] = [];
		const id = made[1]!; // Mobile Robotics: no list yet
		assert.equal(await nudgeCatchUpWrapUp(id, (steer) => { wake.push(steer.id); }), "queued");
		assert.equal(await nudgeCatchUpWrapUp(id, (steer) => { wake.push(steer.id); }), "already");
		assert.equal(wake.length, 1);
		assert.equal(await nudgeCatchUpWrapUp(made[0]!, (steer) => { wake.push(steer.id); }), "has-list");
		assert.equal(wake.length, 1);
		assert.equal(await nudgeCatchUpWrapUp(chatStore.createChat("plain").id, () => { wake.push("x"); }), "not-catch-up");
		assert.match(core.CATCH_UP_WRAPUP_TEXT, /still to do/i);
		assert.match(core.CATCH_UP_WRAPUP_TEXT, /lesson_report/);
	});

	it("the story: the doctrine ties the lecture to what they did and to earlier and next lectures, with the source; exam importance is not the frame; a closed step gets one sentence of thread", () => {
		const d = purposeDoctrine("catch-up", {})!;
		assert.match(d, /story/i);
		assert.match(d, /earlier lectures?/i);
		assert.match(d, /next lecture/i);
		assert.match(d, /bridges?/i);
		assert.match(d, /not the frame|decides what gets the time/i);
		const t = fs.readFileSync(path.resolve("src/agent/prompts/teacher/20-teaching.md"), "utf8");
		assert.match(t, /one sentence of thread/i);
		assert.doesNotMatch(t, /What we have now/, "no recap blocks (review A5)");
	});

	it("minutes are always sent: with the Focus block id when the link had one, without it otherwise", async () => {
		const sf = await import("../src/server/studyflow.ts");
		const { startMock } = await import("../scripts/mock-studyflow.mjs");
		const mock = await startMock(0, { scenario: "semester" });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			const withBlock = await sf.finishStudySession({ minutes: 20, label: "Lecture 5", chat: made[0]!, studyflow: { course: "CG", blockId: "blk-7" } });
			const log = withBlock.sent.find((x) => x.action === "log_focus_session");
			assert.ok(log, "minutes are sent");
			assert.ok(mock.received.some((q: Record<string, string>) => q.action === "log_focus_session" && q.blockId === "blk-7" && q.minutes === "20"));
			const without = await sf.finishStudySession({ minutes: 15, label: "Other", studyflow: { course: "CG" } });
			assert.equal(without.sent.some((x) => x.action === "log_focus_session"), true);
			assert.ok(mock.received.some((q: Record<string, string>) => q.action === "log_focus_session" && q.minutes === "15" && q.blockId === undefined));
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
	it("the session stores the block id from the link", async () => {
		const res = await post({ purpose: "catch-up", catchUp: { course: "BLK", lecture: { id: "ev-blk", title: "Lecture 9: Blocks", date: "2026-11-04" }, minutes: 30, block: "blk-9" } });
		const j = await res.json();
		assert.equal(chatStore.getChat(j.id)?.studyflow?.blockId, "blk-9");
	});
	it("a catch-up link with a course StudyFlow has just renamed opens the same folder (MB becomes MR)", async () => {
		const sf = await import("../src/server/studyflow.ts");
		const { startMock } = await import("../scripts/mock-studyflow.mjs");
		const slug = ensureFolder("MB");
		updateFolderMeta(slug, { studyflowCourse: "MB" });
		const mock = await startMock(0, { scenario: "semester", renames: [{ courseCode: "MOBROB", from: "MB", to: "MR", atMs: 5 }] });
		try {
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
			const res = await post({ purpose: "catch-up", catchUp: { course: "MR", lecture: { id: "ev-mr", title: "Lecture 2: Kinematics", date: "2026-11-04" }, minutes: 25 } });
			const j = await res.json();
			assert.equal(j.folder, slug);
			assert.equal(getFolder(slug)?.title, "MR");
			assert.equal(getFolder(slug)?.studyflowCode, "MOBROB");
		} finally { await mock.close(); sf.saveStudyflowSettings({ execUrl: "" }); }
	});
});
