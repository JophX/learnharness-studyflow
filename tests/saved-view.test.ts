import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { courseReadLine, orderUpdates, savedSummary, savedWhat, sayMinutes, type SavedUpdate } from "../src/core/saved-view.ts";

const u = (state: SavedUpdate["state"], what: string, at: string): SavedUpdate => ({ id: `${state}-${at}`, queue: "outbox", state, what, at });

describe("the Saved page's words", () => {
	it("says minutes the way a person does, never with decimals", () => {
		assert.equal(sayMinutes(9), "9 min");
		assert.equal(sayMinutes(60), "1 h");
		assert.equal(sayMinutes(81), "1 h 21 min");
		assert.equal(sayMinutes(20.6), "21 min");
	});
	it("names a write in plain words and never shows an action name or an id", () => {
		assert.equal(savedWhat({ action: "log_focus_session", label: "398 min on i am so lost in this course", params: { minutes: 398, course: "CG" } }), "6 h 38 min studied");
		assert.equal(savedWhat({ action: "harness_sync", label: "21 min on CG" }), "Lesson summary");
		assert.equal(savedWhat({ action: "passport_record_step", label: "Written exam: done", params: { step: "failed" } }), "Written exam: not passed");
		assert.equal(savedWhat({ action: "update_task", label: 'update_task {"taskId":"TASK_x","completed":true}', params: { completed: true } }), "A task ticked done");
		assert.equal(savedWhat({ action: "edit_block", label: 'edit_block {"blockId":"abc"}' }), "A change to your plan");
		for (const s of [savedWhat({ action: "some_new_action", label: "some_new_action TASK_mvzvkiv4jbbb" }), savedWhat({ action: "add_task", label: "task_id 4" })]) assert.doesNotMatch(s, /_|\{|\}/);
	});
	it("puts what needs the learner first, then what is on its way, then what is saved (newest first)", () => {
		const got = orderUpdates([u("saved", "a", "2026-11-09T01:00:00Z"), u("waiting", "b", "2026-11-05T01:00:00Z"), u("saved", "c", "2026-11-10T01:00:00Z"), u("failed", "d", "2026-11-01T01:00:00Z")]);
		assert.deepEqual(got.map((x) => x.what), ["d", "b", "c", "a"]);
	});
	it("sums the StudyFlow side up in one calm sentence", () => {
		assert.deepEqual(savedSummary([u("saved", "9 min studied", "x")]), { tone: "ok", short: "", line: "Everything is saved in StudyFlow." });
		const waiting = savedSummary([u("waiting", "Lesson summary", "x"), u("waiting", "Lesson summary", "y")]);
		assert.equal(waiting.tone, "waiting");
		assert.equal(waiting.short, "2 waiting");
		assert.equal(waiting.line, "Your study time is in StudyFlow. 2 lesson summaries are waiting.");
		assert.equal(savedSummary([u("waiting", "9 min studied", "x")]).line, "1 update is on the way to StudyFlow.");
		const failed = savedSummary([u("failed", "Written exam: not passed", "x"), u("waiting", "9 min studied", "y")]);
		assert.equal(failed.tone, "failed");
		assert.equal(failed.line, "1 update was not saved in StudyFlow. 1 more is waiting.");
	});
	it("says what was read of a course", () => {
		const day = () => "15 Dec";
		assert.equal(courseReadLine({ aimMs: 1, resit: false, passed: 0, total: 11 }, day), "Exam 15 Dec. 0 of 11 parts passed.");
		assert.equal(courseReadLine({ aimMs: 1, resit: true, passed: 3, total: 4 }, day), "Re-exam 15 Dec. 3 of 4 parts passed.");
		assert.equal(courseReadLine({ passed: 1, total: 2 }, day), "No exam booked. 1 of 2 parts passed.");
		assert.equal(courseReadLine({ passed: 0, total: 0, link: "lost" }, day), "StudyFlow no longer has this course.");
	});
});
