/**
 * 11 Nov, verification replay: a prepared lesson was already at step s2 in one chat; "okay, let's pick a paper" in a NEW chat
 * started it again from s1. One continuous person: a lesson already started in another chat is continued there, never restarted.
 * 11 Nov (restructure): the companion names the plan by key (`plan`), code never guesses one from words.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-continue-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const rbs = await import("../src/store/runbooks.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { startStudying } = await import("../src/server/start-studying.ts");
const { getLessonTree } = await import("../src/server/lesson-tree.ts");
const { appendStepRecord } = await import("../src/store/step-records.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

type Runbook = import("../src/core/contracts/runbook.ts").Runbook;
const now = new Date(2026, 10, 11, 9, 0);
const slug = folders.writeCourse({ title: "Mobile robotics", goal: "pass", hoursPerDay: 2, why: "x", plan: "" });
folders.updateFolderMeta(slug, { studyflowCourse: "MB" });
const fixture = (lesson: string, title: string): Runbook => {
	const rb = JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook;
	return { ...rb, key: `${slug}/${lesson}`, course: slug, lesson: { ...rb.lesson, id: lesson, title } };
};
const input = { now, connected: true, stale: false, blocks: [], studied: [], courses: [], recent: [], work: [] };
const texts = (q: { content?: unknown }[]) => JSON.stringify(q.map((s) => s.content));

describe("a lesson already started in another chat is continued", () => {
	it("the new chat opens at the step reached, with the closed steps and a where-you-stopped line; the tree shows it", () => {
		T.setPlannerForTests(async () => { throw new Error("must not plan"); });
		const rb = fixture("t-paper-selection", "Paper selection");
		rbs.writeRunbook(rb);
		const [s1, s2] = [rb.steps[0]!, rb.steps[1]!];
		const old = chatStore.createChat("Picking your MB paper");
		chatStore.setFolder(old.id, slug);
		chatStore.patchChat(old.id, { runbook: { key: rb.key, version: rb.version, at: s2.id, levels: {}, done: ["opening", s1.id], skipped: [], branches: [], detours: [], stepStartedAt: now.toISOString() } });
		appendStepRecord({ at: now.toISOString(), chat: old.id, folder: slug, node: s1.id, title: s1.title, concepts: [], uses: [], kind: "decide", help: "alone", stalls: 0, minutes: 5 }, `k-${s1.id}`);

		// 11 Nov (P1): what they chose in the earlier chat travels with the line ("Localization and map making", not the plan's default case).
		chatStore.saveMessages(old.id, [
			{ id: "m1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "quiz", arguments: { question: "Which kind of robot task do you want to work on?", options: ["Obstacle avoidance", "Localization and map making"] } }] },
			{ id: "m2", role: "toolResult", toolCallId: "c1", toolName: "quiz", content: [{ type: "text", text: "ok" }], details: { answers: [{ label: "Localization and map making" }] } },
		] as never);
		const chat = chatStore.createChat("What now?", "companion");
		const queued: { id: string; content?: unknown }[] = [];
		const r = startStudying(chat.id, { course: "MB", plan: `${slug}/t-paper-selection`, topic: "paper selection for the assignment", title: "Picking your MB paper" }, input as never, ((s: { id: string }) => void queued.push(s)) as never);
		assert.ok("text" in r, JSON.stringify(r));
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.runbook?.at, s2.id, "opens at the step they reached");
		assert.ok(rec.runbook?.done.includes(s1.id));
		const tree = getLessonTree(chat.id)!;
		assert.equal(tree.at, s2.id);
		assert.ok(tree.progress.done >= 1, "the task tree shows the inherited progress");
		assert.equal(queued.length, 1);
		const t = texts(queued);
		assert.ok(t.includes("already started in an earlier conversation"), t);
		assert.ok(t.includes(s2.title) && t.includes(s1.title), "names the step they stopped at and the one they closed");
		assert.ok(t.includes("Localization and map making") && t.includes("What they chose and said there"), "carries their choice from the earlier chat");
	});

	it("a different lesson never inherits, and a lesson with no progress elsewhere starts from the first step", () => {
		T.setPlannerForTests(async () => { throw new Error("must not plan"); });
		const other = fixture("t-other-lesson", "Other lesson");
		rbs.writeRunbook(other);
		const chat = chatStore.createChat("What now?", "companion");
		const queued: { id: string; content?: unknown }[] = [];
		startStudying(chat.id, { course: "MB", plan: `${slug}/t-other-lesson`, topic: "other lesson on kalman", title: "Other lesson" }, input as never, ((s: { id: string }) => void queued.push(s)) as never);
		const rec = chatStore.getChat(chat.id)!;
		assert.equal(rec.runbook?.key, `${slug}/t-other-lesson`);
		assert.equal(rec.runbook?.at, other.steps[0]!.id);
		assert.ok(!texts(queued).includes("already started in an earlier conversation"));
	});
});
