import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// The stores read LH_DATA_DIR at import (config.ts). scripts/test-safe.mjs sets it; if the file is run
// some other way, still never touch the real data folder.
if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-studyflow-"));

const sf = await import("../src/server/studyflow.ts");
const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");
const { PATHS } = await import("../config.ts");
const { startMock, TASK_ID, BLOCK_IDS } = await import("../scripts/mock-studyflow.mjs");

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mock-sf-"));
const logFile = path.join(logDir, "received.jsonl");
const logged = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, string>) : []);

/** The writes among what the mock received (the Finish card reads the day first to find its block again). */
/** Make every waiting item due now (its backoff has run out). */
const makeDue = () => {
	const file = path.join(PATHS.data, "studyflow", "outbox.json");
	if (fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify((JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>[]).map(({ nextAt: _n, ...x }) => x)));
};
const wr = (a: Record<string, string>[]) => a.filter((q) => !/^(get_|describe_actions|course_renames_get|inspect_)/.test(q.action as string));

describe("the StudyFlow bridge against the mock", () => {
	let mock: Awaited<ReturnType<typeof startMock>>;
	let slug: string;

	before(async () => {
		mock = await startMock(0, { log: logFile });
	});
	after(async () => {
		await mock.close();
		fs.rmSync(logDir, { recursive: true, force: true });
	});

	it("validExecUrl accepts Apps Script and local test addresses only", () => {
		assert.equal(sf.validExecUrl("https://script.google.com/macros/s/ABC_def-1/exec"), true);
		assert.equal(sf.validExecUrl(`http://127.0.0.1:${mock.port}/exec`), true);
		assert.equal(sf.validExecUrl(`http://localhost:${mock.port}/exec`), true);
		for (const bad of [
			"https://evil.example.com/macros/s/ABC/exec",
			"https://script.google.com.evil.example.com/macros/s/ABC/exec",
			"http://script.google.com/macros/s/ABC/exec",
			"https://script.google.com/macros/s/ABC/dev",
			"https://script.google.com/macros/s//exec",
			"http://example.com/exec",
			"ftp://127.0.0.1/exec",
			"not a url",
			"",
		]) assert.equal(sf.validExecUrl(bad), false, bad);
	});

	it("saveStudyflowSettings refuses a bad address and keeps nothing", () => {
		assert.throws(() => sf.saveStudyflowSettings({ execUrl: "https://evil.example.com/exec" }), /not a StudyFlow web-app address/);
		assert.deepEqual(sf.studyflowSettings(), {});
	});

	it("is not connected before an address is saved", async () => {
		const t = await sf.studyflowToday(true);
		assert.equal(t.connected, false);
		assert.equal(t.ok, false);
		assert.equal(mock.received.length, 0);
	});

	it("saves the mock address", () => {
		assert.deepEqual(sf.saveStudyflowSettings({ execUrl: `  ${mock.url}  ` }), { execUrl: mock.url });
		assert.equal(sf.studyflowSettings().execUrl, mock.url);
	});

	it("matches course codes to folders by name, and by the folder's own tie first", () => {
		ensureFolder("MVE123 Calculus");
		slug = ensureFolder("Linear Algebra");
		assert.deepEqual(sf.courseFolderMap(["MVE123", "LINALG", "XYZ"]), { MVE123: "mve123-calculus" });
		assert.equal(updateFolderMeta(slug, { studyflowCourse: "linalg" }), true);
		assert.deepEqual(sf.courseFolderMap(["LINALG"]), { LINALG: slug });
	});

	it("studyflowToday maps blocks and work to the folder and lists the exam", async () => {
		const t = await sf.studyflowToday(true);
		assert.equal(t.connected, true);
		assert.equal(t.ok, true, t.error);
		assert.deepEqual(t.courses, ["LINALG"], "General is not a course");
		assert.equal(t.courseFolders.LINALG, slug);
		assert.equal(t.blocks.length, 2, "the exam is not a block of today");
		assert.deepEqual(t.blocks.map((b) => b.id), [BLOCK_IDS[0], BLOCK_IDS[1]], "sorted by start");
		for (const b of t.blocks) {
			assert.equal(b.kind, "study");
			assert.equal(b.folder, slug);
			assert.equal(b.course, "LINALG");
		}
		assert.equal(t.blocks[0]!.title, "Assignment 1", "leading emoji is stripped");
		assert.equal(t.blocks[0]!.durationMin, 90);
		assert.equal(t.blocks[0]!.taskId, TASK_ID);
		assert.equal(t.blocks[1]!.taskId, TASK_ID, "a block with no task takes the course's open work of the same title");

		assert.equal(t.work.length, 1);
		assert.equal(t.work[0]!.taskId, TASK_ID);
		assert.equal(t.work[0]!.folder, slug);
		assert.equal(t.work[0]!.remainingHours, 6);
		assert.equal(t.work[0]!.daysLeft, 4);
		assert.deepEqual(t.work[0]!.passport, { courseId: "LINALG", nodeId: "assignment_1", label: "Assignment 1" });

		assert.equal(t.exams.length, 1);
		assert.equal(t.exams[0]!.kind, "exam");
		assert.equal(t.exams[0]!.folder, slug);
		const days = (t.exams[0]!.startMs - Date.now()) / 86_400_000;
		assert.ok(days > 8.5 && days < 10.5, `exam in ${days.toFixed(2)} days`);
		assert.equal(t.outbox, 0);
	});

	it("takes the exam date from StudyFlow only: a hand-typed date is ignored and replaced", async () => {
		const { getFolder } = await import("../src/store/folders.ts");
		const t = await sf.studyflowToday(true);
		const d = new Date(t.exams[0]!.startMs);
		const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
		assert.equal(getFolder(slug)?.examDate, date);
		assert.equal(getFolder(slug)?.examSource, "studyflow");
		// StudyFlow moves the exam: the folder follows.
		assert.deepEqual(sf.syncExamDates([{ course: "LINALG", startMs: t.exams[0]!.startMs + 86_400_000, folder: slug }]), [slug]);
		assert.notEqual(getFolder(slug)?.examDate, date);
		// A date typed by hand is not accepted (rule 45: StudyFlow owns dates).
		const before = getFolder(slug)?.examDate;
		updateFolderMeta(slug, { examDate: "2030-01-15" });
		assert.equal(getFolder(slug)?.examDate, before);
		// Cleared: StudyFlow fills it in again.
		updateFolderMeta(slug, { examDate: null });
		assert.equal(getFolder(slug)?.examDate, undefined);
		assert.deepEqual(sf.syncExamDates(t.exams), [slug]);
		assert.equal(getFolder(slug)?.examDate, date);
	});

	it("serves the next call from the cache", async () => {
		const before = mock.received.length;
		const t = await sf.studyflowToday(false);
		assert.equal(t.ok, true);
		assert.equal(mock.received.length, before);
		await sf.studyflowToday(true);
		assert.equal(mock.received.length, before + 3, "force asks again (cockpit, courses and course renames)");
	});

	it("finishStudySession sends the focus minutes, then the passport step, and empties the outbox", async () => {
		const first = mock.received.length;
		const out = await sf.finishStudySession({ minutes: 45, label: "x", folder: slug, studyflow: { taskId: TASK_ID, blockId: BLOCK_IDS[0], course: "LINALG", stepDone: { courseId: "LINALG", nodeId: "assignment_1" } } });
		assert.equal(out.session.minutes, 45);
		assert.deepEqual(out.sent.map((s) => [s.action, s.ok]), [["log_focus_session", true], ["passport_record_step", true]]);
		assert.equal(out.queued, 0);
		assert.deepEqual(sf.outboxItems(), []);
		const writes = wr(mock.received.slice(first));
		assert.deepEqual(writes.map((q: Record<string, string>) => q.action), ["log_focus_session", "passport_record_step"]);
		assert.equal(writes[0]!.minutes, "45");
		assert.equal(writes[0]!.taskId, TASK_ID);
		assert.equal(writes[0]!.blockId, BLOCK_IDS[0]);
		assert.equal(writes[0]!.course, "LINALG");
		assert.equal(writes[1]!.courseId, "LINALG");
		assert.equal(writes[1]!.nodeId, "assignment_1");
		assert.equal(writes[1]!.step, "done");
		assert.deepEqual(logged().map((q) => q.action), ["log_focus_session", "passport_record_step"], "MOCK_SF_LOG file");
		assert.match(out.sent[0]!.message, /Logged 45 min/);
		// What StudyFlow accepted is kept.
		const sent = fs.readFileSync(path.join(PATHS.data, "studyflow", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
		assert.deepEqual(sent.map((s) => s.action), ["log_focus_session", "passport_record_step"]);
		assert.equal(sent[0].reply.status, "success");
		// And the session itself is on record.
		assert.ok(sf.studySessions().some((s) => s.id === out.session.id && s.folder === slug));
	});

	it("refuses 0 and 601 minutes, and records nothing", async () => {
		const sessions = sf.studySessions().length;
		const first = mock.received.length;
		for (const minutes of [0, 601, -5, 0.4, Number.NaN]) {
			await assert.rejects(sf.finishStudySession({ minutes, label: "x", studyflow: { taskId: TASK_ID } }), /between 1 and 600/, String(minutes));
		}
		assert.equal(sf.studySessions().length, sessions);
		assert.equal(mock.received.length, first);
		assert.deepEqual(sf.outboxItems(), []);
	});

	describe("when StudyFlow fails", () => {
		it("keeps the calls in the outbox with the error, in order", async () => {
			mock.setFail(true);
			const first = mock.received.length;
			const out = await sf.finishStudySession({ minutes: 30, label: "offline work", studyflow: { taskId: TASK_ID, blockId: BLOCK_IDS[1], course: "LINALG", stepDone: { courseId: "LINALG", nodeId: "assignment_1" } } });
			assert.equal(out.queued, 2);
			assert.deepEqual(out.sent.map((s) => [s.action, s.ok]), [["log_focus_session", false]], "stops at the first failure so order is kept");
			const box = sf.outboxItems();
			assert.deepEqual(box.map((b) => b.action), ["log_focus_session", "passport_record_step"]);
			assert.equal(box[0]!.tries, 1);
			assert.match(box[0]!.lastError ?? "", /HTTP 500/);
			assert.equal(box[1]!.tries, 0);
			assert.equal(wr(mock.received.slice(first)).length, 1, "the second call is not tried after the first failed");
			// A second flush while down tries the head again and still keeps both.
			await sf.flushOutbox({ force: true });
			assert.equal(sf.outboxItems().length, 2);
			assert.equal(sf.outboxItems()[0]!.tries, 2);
			const t = await sf.studyflowToday(true);
			assert.equal(t.outbox, 2);
			const session = sf.studySessions().find((x) => x.id === out.session.id);
			assert.equal(session?.waiting, true, "a session whose writes wait is marked, so Today does not show it as sent");
		});

		it("flushOutbox sends them in order once StudyFlow recovers", async () => {
			mock.setFail(false);
			const first = mock.received.length;
			const results = await sf.flushOutbox({ force: true });
			assert.deepEqual(results.map((r) => [r.action, r.ok]), [["log_focus_session", true], ["passport_record_step", true]]);
			assert.deepEqual(sf.outboxItems(), []);
			const writes = wr(mock.received.slice(first));
			assert.deepEqual(writes.map((q: Record<string, string>) => q.action), ["log_focus_session", "passport_record_step"]);
			assert.equal(writes[0]!.minutes, "30");
			assert.equal(writes[0]!.blockId, BLOCK_IDS[1]);
			assert.equal(writes[1]!.step, "done");
			assert.equal(sf.studySessions().some((x) => x.waiting), false);
		});

		it("reading StudyFlow again retries the outbox (the banner's promise)", async () => {
			mock.setFail(true);
			const out = await sf.finishStudySession({ minutes: 20, label: "retry on refresh", studyflow: { taskId: TASK_ID, course: "LINALG" } });
			assert.equal(out.queued, 1);
			mock.setFail(false);
			const first = mock.received.length;
			const cached = await sf.studyflowToday(false);
			assert.equal(cached.outbox, 1, "a cached read does not retry");
			const early = await sf.studyflowToday(true);
			assert.equal(early.outbox, 1, "a read before the item's backoff has run out does not retry it either");
			makeDue();
			const t = await sf.studyflowToday(true);
			assert.equal(t.outbox, 0);
			const writes = wr(mock.received.slice(first)).filter((q: Record<string, string>) => q.action === "log_focus_session");
			assert.equal(writes.length, 1);
			assert.equal(writes[0]!.minutes, "20");
			assert.equal(sf.studySessions().find((x) => x.id === out.session.id)?.waiting, undefined);
		});

		it("concurrent flushes share one run (no double sends)", async () => {
			mock.setFail(true);
			await sf.finishStudySession({ minutes: 5, label: "concurrent", studyflow: { taskId: TASK_ID } });
			mock.setFail(false);
			const first = mock.received.length;
			const [a, b] = await Promise.all([sf.flushOutbox({ force: true }), sf.flushOutbox({ force: true })]);
			assert.deepEqual(a, b);
			assert.equal(wr(mock.received.slice(first)).length, 1);
			assert.deepEqual(sf.outboxItems(), []);
		});

		it("a failed read keeps the last good plan marked stale, never a false empty (F-A-04)", async () => {
			mock.setFail(false);
			sf.saveStudyflowSettings({ execUrl: mock.url });
			const good = await sf.studyflowToday(true);
			assert.equal(good.ok, true);
			assert.equal(good.stale, undefined);
			const dead = await startMock(0);
			const deadUrl = dead.url;
			await dead.close();
			sf.saveStudyflowSettings({ execUrl: deadUrl });
			const down = await sf.studyflowToday(true);
			sf.saveStudyflowSettings({ execUrl: mock.url });
			assert.equal(down.ok, true);
			assert.equal(down.blocks.length, good.blocks.length);
			assert.equal(down.work.length, good.work.length);
			assert.ok(down.stale?.error && down.stale.lastOkAt);
			assert.equal((await sf.studyflowToday(true)).stale, undefined, "an answer clears it");
		});

		it("studyflowToday reports an error, not a throw, when the cockpit read fails", async () => {
			sf.dropStudyflowCaches();
			fs.rmSync(path.join(PATHS.data, "studyflow", "last-today.json"), { force: true });
			const dead = await startMock(0);
			const port = dead.port;
			await dead.close();
			sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${port}/exec` });
			const t = await sf.studyflowToday(true);
			assert.equal(t.connected, true);
			assert.equal(t.ok, false);
			assert.ok(t.error);
			sf.saveStudyflowSettings({ execUrl: mock.url });
		});

		it("clearing the address disconnects", () => {
			assert.deepEqual(sf.saveStudyflowSettings({ execUrl: "" }), {});
			assert.equal(sf.studyflowSettings().execUrl, undefined);
		});
	});

	// These come last on purpose: every flushOutbox() that finishes without waiting on the network (no
	// address saved, or an empty outbox) leaves the module in the state the todo test below shows.
	describe("nothing to send", () => {
		it("a session with no StudyFlow tie is kept locally and sends nothing", async () => {
			sf.saveStudyflowSettings({ execUrl: mock.url });
			const first = mock.received.length;
			const out = await sf.finishStudySession({ minutes: 20, label: "reading" });
			assert.deepEqual(out.sent, []);
			assert.equal(out.queued, 0);
			assert.equal(mock.received.length, first);
			assert.ok(sf.studySessions().some((s) => s.id === out.session.id));
		});

		it("accepts the edges of 1 and 600 minutes", async () => {
			assert.equal((await sf.finishStudySession({ minutes: 1, label: "edge" })).session.minutes, 1);
			assert.equal((await sf.finishStudySession({ minutes: 600, label: "edge" })).session.minutes, 600);
			assert.equal((await sf.finishStudySession({ minutes: 44.6, label: "edge" })).session.minutes, 45, "rounded");
		});

		it("flushOutbox with an empty outbox returns nothing", async () => {
			assert.deepEqual(await sf.flushOutbox({ force: true }), []);
		});

		// BUG: src/server/studyflow.ts flushOutbox (the `flushing ??= (async () => { ... finally { flushing = null } })()`
		// block): when the body finishes without an await (no address, or an empty outbox) the finally
		// clears `flushing` BEFORE the assignment stores the already-resolved promise, so `flushing` is stuck
		// on a stale promise and every later flushOutbox() returns [] without sending. In the app, finishing
		// any session without a StudyFlow tie (empty outbox) stops all later StudyFlow sends until restart.
		it("still sends after an earlier flush found nothing to do", async () => {
			await sf.flushOutbox({ force: true }); // nothing waits
			const out = await sf.finishStudySession({ minutes: 10, label: "after idle flush", studyflow: { taskId: TASK_ID, course: "LINALG" } });
			assert.deepEqual(out.sent.map((s) => [s.action, s.ok]), [["log_focus_session", true]]);
			assert.equal(out.queued, 0);
		});
	});
});

describe("nothing to set up, and studying now is shared", () => {
	let mock: Awaited<ReturnType<typeof startMock>>;
	before(async () => {
		mock = await startMock(0, {});
		sf.saveStudyflowSettings({ execUrl: `http://127.0.0.1:${mock.port}/exec` });
	});
	after(async () => {
		await mock.close();
	});

	it("a StudyFlow course with no folder gets one, tied to it, and a matching folder is not doubled", () => {
		ensureFolder("Reglerteknik RT1101");
		assert.equal(sf.ensureCourseFolders(["RT1101", "NEWCOURSE"]), true);
		const map = sf.courseFolderMap(["RT1101", "NEWCOURSE"]);
		assert.equal(map.RT1101, "reglerteknik-rt1101");
		assert.ok(map.NEWCOURSE);
		assert.equal(sf.ensureCourseFolders(["RT1101", "NEWCOURSE"]), false, "the second read makes nothing");
	});

	it("the timer here is announced, read back, and only this side's stop clears it", async () => {
		assert.equal(await sf.announceStudyNow({ label: "Övning 1", course: "LINALG", startedMs: 1000 }), true);
		const now = await sf.readStudyNow();
		assert.equal(now?.source, "harness");
		assert.equal(now?.label, "Övning 1");
		assert.equal(await sf.announceStudyNow(null), true);
		assert.equal(await sf.readStudyNow(), null);
	});

	it("a StudyFlow without these actions just shows nothing", async () => {
		const old = await startMock(0, { noStudyNow: true });
		sf.saveStudyflowSettings({ execUrl: old.url });
		assert.equal(await sf.announceStudyNow({ label: "x", startedMs: 1 }), false);
		assert.equal(await sf.readStudyNow(), null);
		await old.close();
	});
});
