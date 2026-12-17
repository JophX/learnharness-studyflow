/** Study time is measured by the server from the conversation, credited once when it goes quiet. Mock StudyFlow only. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-studytime-"));
process.env.LH_DATA_DIR = DATA;
const { startMock } = await import("../scripts/mock-studyflow.mjs");
const { timeSegments, engagedMinutes } = await import("../src/core/engaged-time.ts");
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const sf = await import("../src/server/studyflow.ts");
const st = await import("../src/server/study-time.ts");

const MIN = 60_000;
let mock: Awaited<ReturnType<typeof startMock>>;
const slug = "cg-test";
before(async () => {
	mock = await startMock(0);
	sf.saveStudyflowSettings({ execUrl: mock.url });
	folders.ensureFolder(slug);
	folders.updateFolderMeta(slug, { studyflowCode: "LINALG" });
});
after(async () => {
	await mock.close();
	fs.rmSync(DATA, { recursive: true, force: true });
});

function chatAt(startMs: number, offsetsMin: number[]): string {
	const id = chatStore.createChat("lesson").id;
	chatStore.setFolder(id, slug);
	chatStore.saveMessages(id, offsetsMin.map((m, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: "x", timestamp: startMs + m * MIN })) as never);
	return id;
}
const logged = () => mock.received.filter((q: { action?: string }) => q.action === "log_focus_session");

describe("segments", () => {
	it("splits on 30 quiet minutes and counts at most 10 per gap", () => {
		const t0 = 1_000_000_000_000;
		const segs = timeSegments([0, 3, 6, 200, 203, 500].map((m) => t0 + m * MIN));
		assert.equal(segs.length, 3);
		assert.equal(segs[0]!.engagedMin, 6);
		assert.equal(segs[1]!.engagedMin, 3);
		assert.equal(segs[2]!.engagedMin, 0);
		// a 3-minute chat is never 398 minutes: a tab left open adds nothing
		assert.equal(engagedMinutes([t0, t0 + 3 * MIN, t0 + 398 * MIN]), 13);
	});
});

describe("quiet sessions are credited by the server, once", () => {
	it("credits a quiet stretch once, never twice, and never one still going or too old", async () => {
		const now = Date.now();
		const quiet = chatAt(now - 100 * MIN, [0, 4, 8, 12]);     // ended 88 min ago: quiet
		const going = chatAt(now - 10 * MIN, [0, 4]);            // ended 6 min ago: still going
		const old = chatAt(now - 20 * 3_600_000, [0, 4, 8]);     // ended yesterday: too old to date honestly
		const first = st.creditQuietSessions(now);
		assert.deepEqual(first.filter((x) => x.chat === quiet).map((x) => x.minutes), [12]);
		assert.equal(first.some((x) => x.chat === going || x.chat === old), false);
		assert.deepEqual(st.creditQuietSessions(now), [], "a second pass credits nothing");
		await sf.flushOutbox({ force: true });
		const sent = logged();
		assert.equal(sent.length, 1);
		assert.equal(Number(sent[0]!.minutes), 12);
		// the stretch that was going on is credited once it has gone quiet
		const later = st.creditQuietSessions(now + 60 * MIN);
		assert.deepEqual(later.map((x) => x.chat), [going]);
		assert.deepEqual(later.map((x) => x.minutes), [4]);
	});

	it("Finish counts the conversation, not the clock, and only what is not credited yet", async () => {
		const now = Date.now();
		const chat = chatAt(now - 20 * MIN, [0, 5, 10, 15]);
		const r = await sf.finishStudySession({ minutes: 400, label: "x", folder: slug, chat }, { waitMs: 0 });
		assert.equal(r.session.minutes, 15, "400 typed, 15 engaged");
		assert.equal(r.session.seg, st.measureOpenSession(chat)!.seg);
		assert.equal(st.measureOpenSession(chat)!.uncreditedMin, 0);
		// the sweep afterwards adds nothing for the same stretch
		assert.deepEqual(st.creditQuietSessions(now + 90 * MIN).filter((x) => x.chat === chat), []);
		// and a second Finish has nothing new to count
		await assert.rejects(() => sf.finishStudySession({ minutes: 5, label: "x", folder: slug, chat }, { waitMs: 0 }), /Nothing new/);
	});
});

describe("a course with no plan sends no invented zeros", () => {
	it("omits earned, efficiency and hours-left when nothing was planned, and cleans the old queued ones", async () => {
		const { buildHarnessSync, withoutEmptyPlanMetrics } = await import("../src/core/sync-payload.ts");
		const p = buildHarnessSync({ course: "CG", syncId: "hx-z", folder: "cg", skills: [], sessions: [{ at: new Date().toISOString(), engagedMin: 20 }], engagedMin: 20, sendHours: false });
		assert.deepEqual(p.metrics, { windowDays: 21, studiedMin: 20 });
		const old = { course: "CG", syncId: "hx-old", metrics: { windowDays: 21, earnedMin: 0, studiedMin: 41.2, cpi: 0, etcHours: 0 } };
		assert.deepEqual(withoutEmptyPlanMetrics(old).metrics, { windowDays: 21, studiedMin: 41.2 });
	});
});
