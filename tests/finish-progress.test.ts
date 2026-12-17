import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-finish-"));

const sf = await import("../src/server/studyflow.ts");
const { writeCourse, markLesson } = await import("../src/store/folders.ts");
const { startMock, TASK_ID, BLOCK_IDS } = await import("../scripts/mock-studyflow.mjs");

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mock-fin-"));
const logFile = path.join(logDir, "received.jsonl");

describe("Finish says what you got done", () => {
	let mock: Awaited<ReturnType<typeof startMock>>;
	let slug: string;
	before(async () => {
		mock = await startMock(0, { log: logFile });
		sf.saveStudyflowSettings({ execUrl: mock.url });
		slug = writeCourse({
			title: "Linear Algebra", goal: "pass", hoursPerDay: 2, why: "exam",
			plan: ["L1 | Vectors | none | 1 | vector | v", "L2 | Matrices | L1 | 1.5 | matrix | m", "L3 | Determinants | L2 | 2 | det | d"].join("\n"),
		});
	});
	after(async () => {
		await mock.close();
		fs.rmSync(logDir, { recursive: true, force: true });
	});

	it("sums the planned hours of the lessons done in this chat, against the minutes given", () => {
		markLesson(slug, "L1", "done", { chatId: "other" });
		markLesson(slug, "L2", "done", { chatId: "c1" });
		markLesson(slug, "L3", "doing", { chatId: "c1" });
		const s = sf.sessionProgress(slug, "c1", 60);
		assert.deepEqual(s.lessons.map((l) => [l.id, l.status]), [["L2", "done"], ["L3", "doing"]]);
		assert.equal(s.earnedHours, 1.5);
		assert.equal(s.minutes, 60);
		assert.equal(s.ratio, 1.5);
		assert.equal(s.stepSuggested, false, "a lesson still in progress does not suggest the step");
	});

	it("suggests the step when everything advanced is done", () => {
		markLesson(slug, "L3", "done", { chatId: "c1" });
		assert.equal(sf.sessionProgress(slug, "c1", 90).stepSuggested, true);
		assert.equal(sf.sessionProgress(slug, "nobody", 90).lessons.length, 0);
	});

	it("Save sends the log and the step, and returns the summary", async () => {
		markLesson(slug, "L3", "doing", { chatId: "c2" });
		markLesson(slug, "L2", "done", { chatId: "c2" });
		const first = mock.received.length;
		const out = await sf.finishStudySession({ minutes: 60, label: "Linear Algebra", folder: slug, chat: "c2", studyflow: { taskId: TASK_ID, blockId: BLOCK_IDS[0]!, course: "LINALG", stepDone: { courseId: "LINALG", nodeId: "assignment_1" } } });
		assert.equal(out.summary?.earnedHours, 1.5);
		assert.deepEqual(mock.received.slice(first).map((q: Record<string, string>) => q.action).filter((a: string) => !/^(get_|describe_actions|course_renames_get)/.test(a)), ["log_focus_session", "passport_record_step"]);
		assert.deepEqual(sf.outboxItems(), []);
	});
	it("Finish without done still marks the block: one log_focus_session with its blockId and the minutes, no step", async () => {
		const first = mock.received.length;
		await sf.finishStudySession({ minutes: 25, label: "Linear Algebra", folder: slug, chat: "c9", studyflow: { blockId: BLOCK_IDS[0]!, course: "LINALG" } });
		const sent = (mock.received.slice(first) as Record<string, string>[]).filter((q) => !/^(get_|describe_actions|course_renames_get)/.test(q.action as string));
		assert.deepEqual(sent.map((q) => q.action), ["log_focus_session"]);
		assert.equal(sent[0]!.blockId, BLOCK_IDS[0]);
		assert.equal(sent[0]!.minutes, "25");
	});
});
