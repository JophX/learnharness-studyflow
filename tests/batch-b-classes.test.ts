/**
 * Batch B classes (docs/ui-findings/B.md): a session keeps its block across a re-id (C4), the learner's own timed events are
 * fixed items (C13), the outbox never resends blind (see studyflow-outbox.test.ts), layout and wording guards.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { resolveTie } from "../src/core/session-match.ts";
import { streamBlock } from "../src/server/studyflow.ts";

const blk = (o: Record<string, unknown>) => ({ id: "b", course: "CG", startMs: 1000, endMs: 2000, kind: "study", ...o }) as never;

describe("resolveTie: the block a session started on, by stable identity (F-B-01)", () => {
	it("keeps the id while the block still exists", () => {
		const t = { blockId: "a", taskId: "t1", course: "CG" };
		assert.equal(resolveTie(t, [blk({ id: "a", taskId: "t1" })], 0).blockId, "a");
	});
	it("follows the same task to the block StudyFlow re-created under a new id", () => {
		const t = { blockId: "old", taskId: "t1", course: "CG" };
		const r = resolveTie(t, [blk({ id: "x", taskId: "t2" }), blk({ id: "new", taskId: "t1" })], 0);
		assert.equal(r.blockId, "new");
	});
	it("never lands on a different task's block; with no block of the task the tie stays as it was", () => {
		const t = { blockId: "old", taskId: "t1", course: "CG" };
		const r = resolveTie(t, [blk({ id: "x", taskId: "t2" }), blk({ id: "d", taskId: "t1", done: true })], 0);
		assert.equal(r.blockId, "old");
		assert.equal(r.taskId, "t1");
	});
});

describe("streamBlock: the learner's own timed events are shown as fixed items (F-B-08)", () => {
	it("a timed personal event is kind event; an all-day one stays other", () => {
		assert.equal(streamBlock({ id: "e1", title: "Dentist", type: "personal", startMs: 1, endMs: 2 }).kind, "event");
		assert.equal(streamBlock({ id: "e2", title: "Holiday", type: "personal", isAllDay: true, startMs: 1, endMs: 2 }).kind, "other");
	});
});

describe("source guards for the Today and timer layout and wording", () => {
	const read = (f: string) => fs.readFileSync(f, "utf8");
	it("the Finish card is in the dock's flow, never absolutely positioned over the sidebar (F-B-10)", () => {
		const s = read("components/study-timer.tsx");
		const i = s.indexOf('data-testid="study-finish-wrap"');
		assert.ok(i > 0);
		const around = s.slice(Math.max(0, i - 300), i + 300);
		assert.ok(!/\babsolute\b/.test(around) && /overflow-y-auto/.test(around));
	});
	it("Today lists every block and says studied minutes plainly (F-B-04, F-B-06)", () => {
		const t = read("components/today-view.tsx");
		assert.ok(!t.includes("hideBlock="));
		assert.ok(t.includes('data-testid="today-studied-line"'));
	});
	it("a key-waiting teaching summary never reads as lost focus minutes (F-B-04)", () => {
		const p = read("components/studyflow-panel.tsx") + read("src/server/studyflow-pump.ts");
		assert.ok(p.includes("already in StudyFlow") && p.includes("Teaching summary for"));
		assert.ok(!/Progress: \$\{x\.label\}/.test(p));
	});
	it("an exam result has a visible Undo, not a confirm (F-B-12)", () => {
		const f = read("components/folder-view.tsx");
		assert.ok(f.includes('data-testid="folder-result-undo"') && !/window\.confirm/.test(f.slice(f.indexOf("function ResultChoice"))));
	});
});
