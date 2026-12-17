/**
 * M03: Study opens a running session. The POST /study sends (folder + purpose lesson + StudyFlow target) yields a
 * lesson chat; its first turn starts by itself (a queued steer, no learner message); a second Study on the same
 * block resumes that chat; work with no course plan is refused so the client keeps today's folder/document path.
 * StudyFlow is the mock's "semester" scenario. Run through scripts/test-safe.mjs (throwaway LH_DATA_DIR).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";

// Own data dir: test-safe.mjs shares one among the files it runs together, and this one saves a StudyFlow address and a course.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-start-"));
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const sf = await import("../src/server/studyflow.ts");
const { writeCourse, updateFolderMeta, getFolder, ensureFolder } = await import("../src/store/folders.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { setTurnRunner } = await import("../src/server/jobs.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { startMock } = await import("../scripts/mock-studyflow.mjs");
const { PATHS } = await import("../config.ts");

const PLAN = [
	"L1 | Stability basics | none | 1 | stability | why feedback can go unstable",
	"L2 | Step responses | L1 | 1 | step response | reading overshoot and settling",
].join("\n");

const seen: string[] = [];
const created: string[] = [];
async function post(body: object): Promise<Response> {
	return POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}
const waitFor = (cond: () => boolean, ms = 8000) => new Promise<void>((resolve, reject) => {
	const t0 = Date.now();
	const tick = () => (cond() ? resolve() : Date.now() - t0 > ms ? reject(new Error("timeout")) : void setTimeout(tick, 25));
	tick();
});

describe("Study opens a running session (semester mock)", () => {
	let mock: Awaited<ReturnType<typeof startMock>>;
	let block: { id: string; taskId?: string; course: string; title: string };
	let slug: string;

	before(async () => {
		// A configured strong model, as the app has: the route stamps it on the new session.
		const { settingsStore } = await import("../src/store/settings.ts");
		settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } } });
		mock = await startMock(0, { scenario: "semester" });
		sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
		slug = writeCourse({ title: "Reglerteknik", goal: "pass", hoursPerDay: 1, why: "exam", plan: PLAN });
		updateFolderMeta(slug, { studyflowCourse: "RT1101" });
		const today = await sf.studyflowToday(true);
		block = today.blocks.find((b) => b.id === "blk_rt_am")!;
		assert.ok(block, "the semester mock has the RT1101 block today");
		// The turn runner stands in for the real one with a scripted engine, and records what the model was sent.
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxText("Let's begin.")]), fauxAssistantMessage([fauxText("Next lesson.")])]);
		const streamFn: typeof faux.streamSimple = (model, context, options) => { seen.push(JSON.stringify(context.messages)); return faux.streamSimple(model, context, options); };
		const engine = { model: faux.getModel(), streamFn };
		setTurnRunner(async (chatId, input) => {
			const res = await handleChatInput(chatId, input, (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages, sessionContext: opts.sessionContext }));
			await res.arrayBuffer().catch(() => undefined);
			return res.status;
		});
	});
	after(async () => {
		await mock.close();
		fs.rmSync(process.env.LH_DATA_DIR!, { recursive: true, force: true });
		for (const id of created) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
	});

	const studyBody = () => ({
		title: block.title, folder: slug, purpose: "lesson", studyStart: true,
		studyflow: { taskId: block.taskId, blockId: block.id, course: block.course },
	});

	it("creates a lesson chat with folder, lesson, purpose and target", async () => {
		const res = await post(studyBody());
		assert.equal(res.status, 200);
		const { id, resumed } = (await res.json()) as { id: string; resumed?: boolean };
		created.push(id);
		assert.notEqual(resumed, true);
		const rec = chatStore.getChat(id)!;
		assert.equal(rec.folder, slug);
		assert.equal(rec.lesson, "L1", "the folder's next lesson");
		assert.equal(rec.purpose, "lesson");
		assert.deepEqual(rec.studyflow, { taskId: block.taskId, blockId: block.id, course: "RT1101" });
		assert.equal(getFolder(slug)!.lessons.find((l) => l.id === "L1")!.chatId, id);
	});

	it("the first turn runs by itself, with no learner message", async () => {
		const id = created[0]!;
		await waitFor(() => (chatStore.getChat(id)?.messages ?? []).some((m) => m.role === "assistant" && (m as { provider?: string }).provider !== "synthetic"));
		const rec = chatStore.getChat(id)!;
		assert.equal(rec.messages.filter((m) => m.role === "user").length, 0, "nothing the learner typed");
		assert.ok(rec.messages.some((m) => m.role === "custom"), "the queued start steer is in the record");
		assert.equal(seen.length, 1);
		assert.match(seen[0]!, /Begin now\. Teach the lesson/);
	});

	it("a second Study on the same block resumes that chat, refreshing its target", async () => {
		const res = await post({ ...studyBody(), studyflow: { taskId: block.taskId, blockId: "blk_other", course: "RT1101" } });
		const { id, resumed } = (await res.json()) as { id: string; resumed?: boolean };
		assert.equal(id, created[0]);
		assert.equal(resumed, true);
		assert.equal(chatStore.getChat(id)!.studyflow?.blockId, "blk_other");
		await new Promise((r) => setTimeout(r, 300));
		assert.equal(seen.length, 1, "no second start turn");
	});

	it("a finished lesson moves on: the next Study starts a new chat for the next lesson", async () => {
		const { markLesson } = await import("../src/store/folders.ts");
		markLesson(slug, "L1", "done");
		const res = await post(studyBody());
		const { id, resumed } = (await res.json()) as { id: string; resumed?: boolean };
		created.push(id);
		assert.notEqual(resumed, true);
		assert.notEqual(id, created[0]);
		assert.equal(chatStore.getChat(id)!.lesson, "L2");
		await waitFor(() => (chatStore.getChat(id)?.messages ?? []).some((m) => m.role === "assistant" && (m as { provider?: string }).provider !== "synthetic"));
	});

	it("a folder with no course plan is refused, creating nothing", async () => {
		const bare = ensureFolder("Loose topic");
		const before = chatStore.listChats().length;
		const res = await post({ ...studyBody(), folder: bare });
		assert.equal(res.status, 422);
		assert.equal(chatStore.listChats().length, before);
	});
});
