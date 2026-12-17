import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chatIdOfPath, dayKey, workOfLocation, finishProblem, restoreTimer, type GuardState } from "../components/study-timer-guard.ts";

const H = 3_600_000, M = 60_000;
const now = Date.UTC(2026, 10, 5, 12);
const saved = (s: Partial<GuardState> & { since: number | null }) => JSON.stringify({ target: { label: "Old lesson", chat: "old" }, banked: 0, ...s });

describe("study timer guard (item 131)", () => {
	it("a timer saved yesterday and still 'running' is not restored as running or counting the closed hours", () => {
		const r = restoreTimer<GuardState>(saved({ since: now - 20 * H, seen: now - 19 * H }), now)!;
		assert.equal(r.since, null);
		assert.equal(r.banked, H);
	});
	it("a legacy record without heartbeat counts nothing for the time away", () => {
		const r = restoreTimer<GuardState>(saved({ since: now - 5 * H }), now)!;
		assert.equal(r.since, null);
		assert.equal(r.banked, 0);
	});
	it("a reload within the grace period keeps the timer running", () => {
		const r = restoreTimer<GuardState>(saved({ since: now - 30 * M, seen: now - 1 * M }), now)!;
		assert.equal(r.since, now - 30 * M);
	});
	it("junk or an implausibly long timer is dropped", () => {
		assert.equal(restoreTimer("nope", now), null);
		assert.equal(restoreTimer(null, now), null);
		assert.equal(restoreTimer(saved({ since: null, banked: 13 * H }), now), null);
	});
	it("Finish refuses a timer that belongs to another session", () => {
		const s = restoreTimer<GuardState>(saved({ since: now - 5 * M, seen: now }), now)!;
		assert.match(finishProblem(s, { minutes: 5, now, chatId: "new-chat" })!, /another session/);
		assert.equal(finishProblem(s, { minutes: 5, now, chatId: "old" }), null);
	});
	it("Finish refuses more minutes than were timed", () => {
		const s = { target: { label: "x" }, since: now - 10 * M, banked: 0 };
		assert.match(finishProblem(s, { minutes: 300, now })!, /not studied/);
		assert.equal(finishProblem(s, { minutes: 10, now }), null);
	});
	it("chat id comes from the path", () => {
		assert.equal(chatIdOfPath("/chat/abc"), "abc");
		assert.equal(chatIdOfPath("/chat/new"), undefined);
		assert.equal(chatIdOfPath("/today"), undefined);
	});

	it("a StudyFlow block timer is owned by its block and its day", () => {
		const sf = { studyflow: { taskId: "t1", blockId: "b1" } };
		const mk = (over: Partial<GuardState>) => JSON.stringify({ target: { label: "Block A", ...sf }, banked: 5 * M, since: null, day: dayKey(now), ...over });
		assert.ok(restoreTimer(mk({}), now));
		assert.equal(restoreTimer(mk({ day: dayKey(now - 24 * H) }), now), null, "yesterday's block timer is not carried into today");
		assert.equal(restoreTimer(mk({ day: undefined }), now), null, "legacy block timer has no known day");
		const s = restoreTimer<GuardState>(mk({}), now)!;
		assert.match(finishProblem(s, { minutes: 5, now, work: { blockId: "b2" } })!, /other StudyFlow work/);
		assert.match(finishProblem(s, { minutes: 5, now, work: { taskId: "t2" } })!, /other StudyFlow work/);
		assert.equal(finishProblem(s, { minutes: 5, now, work: { blockId: "b1" } }), null);
		assert.match(finishProblem({ ...s, day: dayKey(now - 24 * H) }, { minutes: 5, now })!, /another day/);
	});
	it("the open work comes from /study links only", () => {
		assert.deepEqual(workOfLocation("/study", "?course=X&task=t1&block=b1"), { taskId: "t1", blockId: "b1" });
		assert.equal(workOfLocation("/today", "?task=t1"), undefined);
	});
});
