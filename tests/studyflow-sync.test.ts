/** B06: the sync to StudyFlow (harness_sync, DESIGN 15.3). Against the mock only: never the real app. Faux data. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-"));
process.env.LH_DATA_DIR = DATA;
const { startMock } = await import("../scripts/mock-studyflow.mjs");
const { syncProblems } = await import("../src/core/contracts/studyflow-sync.ts");
const { buildHarnessSync } = await import("../src/core/sync-payload.ts");
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const learner = await import("../src/store/learner.ts");
const sf = await import("../src/server/studyflow.ts");
const sync = await import("../src/server/studyflow-sync.ts");

const skill = (id: string, requires: string[] = [], weight = 0.2) => ({ id, statement: `can do ${id}`, concepts: ["c"], requires, plannedMin: 20, examWeight: weight, depth: "working" });
const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
const slug = folders.writeCourseV2({ title: "Matris", plan: {
	version: 2, course: "x", kind: "course", title: "Matris", goal: { statement: "pass" },
	modules: [
		{ id: "m4", title: "Module 4", why: "w", requires: [], skills: [skill("m4.k1"), skill("m4.k2", ["m4.k1"]), skill("m4.k3", ["m4.k2"])], brief, supports: [] },
		{ id: "m5", title: "Module 5", why: "w", requires: ["m4"], skills: [skill("m5.k1")], brief, supports: [] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never });
folders.updateFolderMeta(slug, { studyflowCode: "MATRIS", examDate: "2027-01-14", examSource: "studyflow" });

let mock: Awaited<ReturnType<typeof startMock>>;
before(async () => {
	mock = await startMock(0);
	sf.saveStudyflowSettings({ execUrl: mock.url });
});
after(async () => {
	await mock.close();
	fs.rmSync(DATA, { recursive: true, force: true });
});

const MIN = 60_000;
const T0 = Date.parse("2026-11-05T08:00:00Z");
/** A finished lesson chat: messages every 5 minutes over 30 minutes, two of three skills of m4 mastered in it. */
function lessonChat(): string {
	const id = chatStore.createChat("lesson").id;
	chatStore.setFolder(id, slug);
	chatStore.patchChat(id, { lesson: "m4" } as never);
	chatStore.saveMessages(id, [0, 5, 10, 15, 20, 25, 30].map((m, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: "x", timestamp: T0 + m * MIN })) as never);
	for (const k of ["m4.k1", "m4.k2"]) {
		learner.recordEvidence(slug, k, { source: "teacher", item: `${k}-a`, correct: true, at: new Date(T0 + 12 * MIN).toISOString() });
		learner.recordEvidence(slug, k, { source: "teacher", item: `${k}-b`, correct: true, at: new Date(T0 + 14 * MIN).toISOString() });
	}
	return id;
}
const applies = () => mock.posts.filter((p: { params: { apply?: boolean } }) => p.params.apply === true);

describe("the payload", () => {
	const input = {
		course: "MATRIS", syncId: "hx-s0", folder: slug, engagedMin: 30, blockId: "SESS:abc",
		now: "2026-11-05T09:00:00Z",
		skills: [
			{ id: "m4.k1", module: "m4", plannedMin: 20, mastered: true, examWeight: 0.25, p: 0.96 }, { id: "m4.k2", module: "m4", plannedMin: 20, mastered: true, examWeight: 0.25, p: 0.96 }, { id: "m4.k3", module: "m4", plannedMin: 20, mastered: false, examWeight: 0.25, p: 0.3 },
			{ id: "m5.k1", module: "m5", plannedMin: 20, mastered: false, examWeight: 0.25, p: 0.15 },
		],
		sessions: [{ at: "2026-11-05T08:00:00Z", engagedMin: 30 }],
		sendHours: true,
	};
	it("one item per module that has begun: its fraction is the planned minutes mastered over all, its hours the plan over the smoothed efficiency", () => {
		const p = buildHarnessSync(input);
		assert.equal(p.items!.length, 1);
		const it = p.items![0]!;
		assert.deepEqual([it.ref, it.state, it.fraction], [`hx:${slug}:m4`.slice(0, 64), "in_progress", 0.67]);
		// ev 40 over ac 30: smoothed (40 + 300) / (30 + 300) = 1.0303; module plan 1 h / 1.0303 = 0.97 h, quarter hours: 1
		assert.equal(it.hours, 1);
		assert.match(it.hoursWhy!, /pace 1\.03/);
	});
	it("minutes are sent only with the block they were logged on, so StudyFlow counts them once", () => {
		assert.deepEqual(buildHarnessSync(input).minutes, [{ course: "MATRIS", blockId: "SESS:abc", minutes: 30 }]);
		assert.equal(buildHarnessSync({ ...input, blockId: undefined }).minutes, undefined);
	});
	it("hours wait until a module checkpoint or a move of the efficiency", () => {
		assert.equal(buildHarnessSync({ ...input, sendHours: false }).items![0]!.hours, undefined);
	});
	it("metrics are numbers; readiness is left out without exam weights", () => {
		const m = buildHarnessSync(input).metrics!;
		assert.deepEqual([m.earnedMin, m.studiedMin, m.windowDays], [40, 30, 21]);
		assert.ok(typeof m.cpi === "number" && typeof m.etcHours === "number");
		assert.ok(m.readiness && typeof m.readiness.now === "number");
		const none = buildHarnessSync({ ...input, skills: input.skills.map((k) => ({ ...k, examWeight: 0 })) });
		assert.equal(none.metrics!.readiness, undefined);
	});
	it("readiness forgets: a skill last answered right 10 days ago counts for less than the same skill answered today (U02b)", () => {
		const fresh = buildHarnessSync(input).metrics!.readiness!.now!;
		const old = buildHarnessSync({ ...input, skills: input.skills.map((k) => ({ ...k, stability: 4, lastAt: "2026-10-26T09:00:00Z" })) }).metrics!.readiness!.now!;
		// R = (1 + 10/(9*4))^-1 = 0.783: every skill's p is scaled by it
		assert.ok(old < fresh * 0.8 && old > fresh * 0.77, `${old} vs ${fresh}`);
	});
	it("passes the checks StudyFlow makes, and names what it would refuse", () => {
		assert.deepEqual(syncProblems(buildHarnessSync(input)), []);
		const bad = syncProblems({ course: "", syncId: "x".repeat(81), items: [{ ref: "r".repeat(65), fraction: 2, hours: -1, state: "half" }], minutes: [{ minutes: 0 }], create: [{ ref: "a" }] } as never);
		assert.equal(bad.length, 8, bad.join("\n"));
	});
});

describe("finishing a session", () => {
	it("queues one sync, sends a dry run and then the apply, and says what was earned", async () => {
		const chat = lessonChat();
		const r = await sync.finishSessionSync({ folder: slug, chat, minutes: 30, sessionId: "s1", blockId: "SESS:abc" });
		assert.equal(r.syncId, "hx-s1");
		assert.match(r.message, /^Finished 40 min of planned lesson time in 30 min studied \(133%\)\nreadiness \d+%\nLikely cause: .*\nNext: /);
		assert.equal(r.notSynced, undefined);
		assert.equal(r.queued, false);
		assert.deepEqual(mock.posts.map((p: { params: { apply?: boolean } }) => p.params.apply === true), [false, true]);
		const sent = applies()[0].params;
		assert.deepEqual([sent.course, sent.syncId], ["MATRIS", "hx-s1"]);
		assert.deepEqual([sent.items[0].fraction, sent.minutes[0].minutes, sent.minutes[0].blockId], [0.67, 30, "SESS:abc"]);
		assert.equal(mock.harness.items.get(`MATRIS:hx:${slug}:m4`.slice(0, 70)).fraction, 0.67);
		assert.equal(learner.readMetrics(slug).at(-1)!.engagedMin, 30);
		assert.equal(sync.syncQueue().length, 0);
	});
	it("the same session finished twice changes nothing: the syncId is stable", async () => {
		const before = mock.posts.length;
		const chat = lessonChat();
		await sync.finishSessionSync({ folder: slug, chat, minutes: 30, sessionId: "s1", blockId: "SESS:abc" });
		assert.equal(applies().length, 1);
		assert.ok(mock.posts.length >= before);
	});
	it("offline it waits in the queue with its error, and is sent once when StudyFlow is back", async () => {
		mock.setFail(true);
		const chat = lessonChat();
		const r = await sync.finishSessionSync({ folder: slug, chat, minutes: 30, sessionId: "s2", blockId: "SESS:def" });
		assert.equal(r.queued, true);
		const waiting = sync.syncQueue();
		assert.equal(waiting.length, 1);
		assert.ok(waiting[0]!.tries >= 1 && waiting[0]!.lastError);
		const applied = applies().length;
		mock.setFail(false);
		const sent = await sync.flushSyncs({ force: true });
		assert.deepEqual(sent.map((s: { ok: boolean }) => s.ok), [true]);
		assert.equal(applies().length, applied + 1);
		assert.equal(sync.syncQueue().length, 0);
		assert.deepEqual(await sync.flushSyncs(), []);
		assert.equal(applies().length, applied + 1);
	});
	it("the pause switch holds it until it is released", async () => {
		sync.setSyncPaused(true);
		assert.equal(sync.syncPaused(), true);
		const applied = applies().length;
		const posts = mock.posts.length;
		const r = await sync.finishSessionSync({ folder: slug, chat: lessonChat(), minutes: 30, sessionId: "s3", blockId: "SESS:ghi" });
		assert.equal(r.queued, true);
		assert.equal(mock.posts.length, posts);
		assert.deepEqual(await sync.flushSyncs(), []);
		sync.setSyncPaused(false);
		assert.equal((await sync.flushSyncs()).length, 1);
		assert.equal(applies().length, applied + 1);
	});
	it("a session shorter than 20 engaged minutes gets no message, but still counts", async () => {
		const id = chatStore.createChat("lesson").id;
		chatStore.setFolder(id, slug);
		chatStore.patchChat(id, { lesson: "m5" } as never);
		chatStore.saveMessages(id, [0, 3, 6].map((m, i) => ({ id: `s${i}`, role: "user", content: "x", timestamp: T0 + m * MIN })) as never);
		const r = await sync.finishSessionSync({ folder: slug, chat: id, minutes: 6, sessionId: "s4" });
		assert.equal(r.message, "Too early to say: under 20 min studied.");
		assert.equal(learner.readMetrics(slug).at(-1)!.engagedMin, 6);
	});
	it("a course StudyFlow has no plan for says so in the report, plainly", async () => {
		mock.setNoPlan(true);
		const r = await sync.finishSessionSync({ folder: slug, chat: lessonChat(), minutes: 30, sessionId: "s6", blockId: "SESS:jkl" });
		mock.setNoPlan(false);
		assert.equal(r.notSynced, "not synced: this course has no plan in StudyFlow yet; set it up from its folder.");
	});
	it("a course with no StudyFlow code is not synced, and says so", async () => {
		const other = folders.writeCourseV2({ title: "Loose", plan: { version: 2, course: "x", kind: "course", title: "Loose", goal: { statement: "g" }, modules: [{ id: "a1", title: "A", why: "w", requires: [], skills: [skill("a1.k1")], brief, supports: [] }], examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [] } as never });
		const posts = mock.posts.length;
		const r = await sync.finishSessionSync({ folder: other, minutes: 30, sessionId: "s5" });
		assert.equal(r.syncId, undefined);
		assert.match(r.notSynced!, /^not synced: this course is not linked to a StudyFlow course/);
		assert.equal(mock.posts.length, posts);
	});
});

