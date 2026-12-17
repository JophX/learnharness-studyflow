/** What a finished part owes StudyFlow (one ordinary update_task, once, never for a hand-in), and the one-line resume. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { taskTreeView } from "../src/core/task-tree.ts";
import { resumeWords, RESUME_AFTER_MS } from "../components/resume-line.tsx";
import { partDoneItem } from "../src/server/task-tree.ts";
import { PAPER_LESSON, PAPER_WORK } from "./fixtures/task-tree-samples.ts";

const closed = (status: "done" | "now" = "done") => ({ stage: "full" as const, studyflow: { taskId: "t-sel" }, nodes: [{ status: "done" as const }, { status }, { status: "skipped" as const }] });

describe("a finished part", () => {
	it("queues one update_task for its own sub-task, with a stable id", () => {
		const a = partDoneItem(closed(), "chat1", PAPER_WORK);
		assert.deepEqual(a, { id: "part-t-sel", action: "update_task", group: "part-chat1", label: "Paper selection: finished", params: { taskId: "t-sel", completed: true } });
		assert.equal(partDoneItem(closed(), "chat2", PAPER_WORK)!.id, a!.id);
	});
	it("waits while any step is open, while the plan is only half prepared, or when the chat serves no task", () => {
		assert.equal(partDoneItem(closed("now"), "c", PAPER_WORK), null);
		assert.equal(partDoneItem({ ...closed(), stage: "opening" } as never, "c", PAPER_WORK), null);
		assert.equal(partDoneItem({ ...closed(), studyflow: undefined } as never, "c", PAPER_WORK), null);
	});
	it("leaves a part that ends in handing something in to the learner's word, and a task with no parts to the session relay", () => {
		assert.equal(partDoneItem({ ...closed(), studyflow: { taskId: "t-mail" } }, "c", PAPER_WORK), null);
		assert.equal(partDoneItem({ ...closed(), studyflow: { taskId: "t-pres" } }, "c", PAPER_WORK), null);
		assert.equal(partDoneItem({ ...closed(), studyflow: { taskId: "t-a2" } }, "c", PAPER_WORK), null);
	});
});

describe("the resume line", () => {
	const view = taskTreeView({ lesson: PAPER_LESSON, work: PAPER_WORK });
	it("says where the learner stopped, only after a break and only before anything new is said", () => {
		assert.equal(resumeWords(view, RESUME_AFTER_MS, 12, 12), "You stopped at: Robots mapping a room.");
		assert.equal(resumeWords(view, RESUME_AFTER_MS - 1, 12, 12), null);
		assert.equal(resumeWords(view, RESUME_AFTER_MS, 13, 12), null);
		assert.equal(resumeWords(view, RESUME_AFTER_MS, 0, 0), null);
		assert.equal(resumeWords(null, RESUME_AFTER_MS, 12, 12), null);
	});
});
