/**
 * The relay outbox's contract (docs/STUDYFLOW_SEAMS.md 3.3 point 5, failure classes 2-4): a refused item is dead-lettered
 * after a few tries and never blocks the next one; order holds within a group only; a forbidden answer is waited out, not
 * counted; a damaged file is quarantined, never emptied; the same intent is sent once. Plus the session matcher, the minutes
 * dedupe and the relays a finished session and a marked lesson queue. Mocked StudyFlow only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-outbox-"));
const { createQueue, MAX_REFUSALS, backoffMs } = await import("../src/server/studyflow-outbox.ts");
const { matchSession } = await import("../src/core/session-match.ts");
const { studiedElsewhere } = await import("../src/core/studied-merge.ts");

class Refusal extends Error {}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-q-"));
let n = 0;
function queue(send: (item: { id: string; action: string }) => Promise<Record<string, unknown>>, extra: Partial<Parameters<typeof createQueue>[0]> = {}) {
	const d = path.join(dir, String(n++));
	return { d, q: createQueue({ file: path.join(d, "q.json"), deadFile: path.join(d, "dead.json"), sentFile: path.join(d, "sent.jsonl"), doneFile: path.join(d, "done.json"), send, isRefusal: (e) => e instanceof Refusal, ...extra }) };
}

describe("the relay outbox", () => {
	after(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("a refused item is dead-lettered after a few tries and never blocks the next item", async () => {
		const sent: string[] = [];
		const { q } = queue(async (item) => { if (item.id === "bad") throw new Refusal("No work with that id: nothing was logged."); sent.push(item.id); return { status: "success" }; });
		q.enqueue({ id: "bad", action: "log_focus_session", params: { taskId: "gone" }, label: "45 min" });
		q.enqueue({ id: "good", action: "log_focus_session", params: {}, label: "20 min" });
		const first = await q.flush();
		assert.deepEqual(first.map((r) => [r.id, r.ok]), [["bad", false], ["good", true]], "no head-of-line block");
		for (let i = 1; i < MAX_REFUSALS; i++) await q.flush({ force: true });
		assert.deepEqual(q.items(), []);
		assert.equal(q.dead().length, 1);
		assert.match(q.dead()[0]!.reason, /refused it 3 times: No work with that id/);
		assert.deepEqual(sent, ["good"]);
		assert.equal(q.retryDead("bad"), true);
		assert.equal(q.items()[0]!.tries, 0);
		assert.equal(q.dropDead("nothing"), false);
	});

	it("keeps order inside a group: a failing head holds its own group only", async () => {
		let down = true;
		const sent: string[] = [];
		const { q } = queue(async (item) => { if (down && item.id === "s1-log") throw new Error("fetch failed"); sent.push(item.id); return {}; });
		q.enqueue({ id: "s1-log", action: "log_focus_session", params: {}, label: "a", group: "s1" });
		q.enqueue({ id: "s1-tick", action: "reflect_session", params: {}, label: "a", group: "s1" });
		q.enqueue({ id: "s2-log", action: "log_focus_session", params: {}, label: "b", group: "s2" });
		await q.flush();
		assert.deepEqual(sent, ["s2-log"]);
		assert.deepEqual(q.items().map((x) => [x.id, x.tries]), [["s1-log", 1], ["s1-tick", 0]]);
		assert.ok(q.items()[0]!.nextAt! > Date.now(), "a network failure backs off");
		down = false;
		assert.deepEqual(await q.flush({ due: true }), [], "the timer respects the backoff");
		await q.flush({ force: true });
		assert.deepEqual(sent, ["s2-log", "s1-log", "s1-tick"]);
		assert.equal(backoffMs(1), 30_000);
		assert.equal(backoffMs(20), 30 * 60_000);
	});

	it("the same intent is queued and sent once, also after it was sent", async () => {
		let calls = 0;
		const { q } = queue(async () => { calls++; return {}; });
		assert.equal(q.enqueue({ id: "exam-X-2027-01-14", action: "create_event", params: {}, label: "x" }), true);
		assert.equal(q.enqueue({ id: "exam-X-2027-01-14", action: "create_event", params: {}, label: "x" }), false);
		await q.flush();
		assert.equal(q.wasSent("exam-X-2027-01-14"), true);
		assert.equal(q.enqueue({ id: "exam-X-2027-01-14", action: "create_event", params: {}, label: "x" }), false);
		await q.flush();
		assert.equal(calls, 1);
	});

	it("a forbidden answer (StudyFlow not deployed with the newer rules yet) is not a refusal: nothing counted, never dead, and it goes once StudyFlow takes it", async () => {
		class Forbidden extends Refusal {}
		let deployed = false;
		let calls = 0;
		const { q } = queue(async () => { calls++; if (!deployed) throw new Forbidden("Unauthorized: Action 'harness_sync' is an administrative endpoint"); return {}; }, { holdOff: (e) => e instanceof Forbidden });
		q.enqueue({ id: "hx-s1", action: "harness_sync", params: {}, label: "sync", method: "post" });
		for (let i = 0; i < MAX_REFUSALS + 3; i++) await q.flush({ force: true });
		assert.equal(calls, MAX_REFUSALS + 3);
		assert.deepEqual(q.items().map((x) => [x.id, x.tries, x.refusals ?? 0]), [["hx-s1", 0, 0]], "waits, nothing counted");
		assert.deepEqual(q.dead(), []);
		assert.ok((q.items()[0]!.nextAt ?? 0) > Date.now(), "and is not asked again at once");
		deployed = true;
		await q.flush({ force: true });
		assert.deepEqual(q.items(), []);
		assert.equal(q.wasSent("hx-s1"), true);
	});

	it("items parked as dead by the owner-key era (Unauthorized, waiting for the key) are put back once and sent", async () => {
		const { d, q } = queue(async () => ({}), { revive: (x) => /unauthori[sz]ed|owner key/i.test(`${x.reason} ${x.lastError ?? ""}`) });
		fs.mkdirSync(d, { recursive: true });
		const at = new Date().toISOString();
		fs.writeFileSync(path.join(d, "dead.json"), JSON.stringify([
			{ id: "old-unauth", action: "rename_course", params: {}, label: "r", at, tries: 3, refusals: 3, lastError: "Unauthorized", deadAt: at, reason: "StudyFlow refused it 3 times: Unauthorized" },
			{ id: "real-refusal", action: "log_focus_session", params: {}, label: "m", at, tries: 3, refusals: 3, deadAt: at, reason: "StudyFlow refused it 3 times: No work with that id" },
		]));
		fs.writeFileSync(path.join(d, "q.json"), JSON.stringify([{ id: "parked", action: "catch_up_seen", params: {}, label: "c", at, tries: 0, waiting: "key" }]));
		const r = await q.flush();
		assert.deepEqual(r.map((x) => [x.id, x.ok]).sort(), [["old-unauth", true], ["parked", true]]);
		assert.deepEqual(q.dead().map((x) => x.id), ["real-refusal"], "a real refusal stays for the learner");
		assert.deepEqual(q.items(), []);
	});

	it("a damaged queue file is quarantined and reported, never silently emptied", () => {
		const { d, q } = queue(async () => ({}));
		fs.mkdirSync(d, { recursive: true });
		fs.writeFileSync(path.join(d, "q.json"), "[{\"id\": \"half a wri");
		assert.deepEqual(q.items(), []);
		const kept = fs.readdirSync(d).filter((f) => f.startsWith("q.json.corrupt-"));
		assert.equal(kept.length, 1);
		assert.equal(fs.readFileSync(path.join(d, kept[0]!), "utf8"), "[{\"id\": \"half a wri");
		assert.match(q.dead()[0]!.label, /could not be read/);
		assert.match(q.dead()[0]!.reason, /nothing was thrown away/);
	});

	it("concurrent flushes share one run", async () => {
		let calls = 0;
		const { q } = queue(async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return {}; });
		q.enqueue({ id: "a", action: "x", params: {}, label: "a" });
		const [a, b] = await Promise.all([q.flush(), q.flush()]);
		assert.equal(a, b);
		assert.equal(calls, 1);
	});
});

describe("a session with no tie and the minutes from both sides", () => {
	it("matches the block of its course it ran in, else logs to the course (never guesses a task)", () => {
		const at = Date.parse("2026-11-09T10:00:00");
		const blocks = [
			{ id: "b1", course: "MATRIS", startMs: at, endMs: at + 3_600_000, taskId: "t1", kind: "study" },
			{ id: "b2", course: "OTHER", startMs: at, endMs: at + 3_600_000, kind: "study" },
			{ id: "l1", course: "MATRIS", startMs: at, endMs: at + 3_600_000, kind: "lecture" },
		];
		assert.deepEqual(matchSession({ code: "matris", startMs: at + 600_000, endMs: at + 3_000_000, blocks }), { course: "MATRIS", blockId: "b1", taskId: "t1" });
		assert.deepEqual(matchSession({ code: "MATRIS", startMs: at + 5 * 3_600_000, endMs: at + 6 * 3_600_000, blocks }), { course: "MATRIS" });
	});

	it("StudyFlow's minutes count once: its ledger minus what this app sent that day for that course", () => {
		const day = new Date("2026-11-09T00:00:00").getTime();
		const rows = studiedElsewhere(
			[{ dayMs: day, byCourse: { MATRIS: 70, LINALG: 25, General: 10 } }],
			[{ at: "2026-11-09T09:00:00", minutes: 45, course: "matris", sent: true }, { at: "2026-11-09T11:00:00", minutes: 25, course: "LINALG", sent: true }, { at: "2026-11-09T12:00:00", minutes: 30, course: "MATRIS", sent: false }],
		);
		assert.deepEqual(rows, [{ dayMs: day, course: "General", minutes: 10 }, { dayMs: day, course: "MATRIS", minutes: 25 }]);
	});
});

describe("what a finished session and a marked lesson send to StudyFlow", () => {
	const EXEC = "https://script.google.com/macros/s/AKfycbzOUTBOX/exec";
	const realFetch = globalThis.fetch;
	type Call = { action: string; params: Record<string, string>; body?: Record<string, unknown> };
	const calls: Call[] = [];
	let sf: typeof import("../src/server/studyflow.ts");
	let folders: typeof import("../src/store/folders.ts");
	before(async () => {
		sf = await import("../src/server/studyflow.ts");
		folders = await import("../src/store/folders.ts");
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const u = new URL(String(input));
			const b = init?.body ? (JSON.parse(String(init.body)) as { action?: string; params?: Record<string, unknown>; key?: string }) : undefined;
			const action = u.searchParams.get("action") ?? b?.action ?? "";
			if ((globalThis as { __sfDown?: boolean }).__sfDown) { if (action !== "describe_actions") calls.push({ action, params: { ...Object.fromEntries(u.searchParams), down: "1" } }); throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); }
			if (action !== "describe_actions") calls.push({ action, params: Object.fromEntries(u.searchParams), ...(b?.params ? { body: { ...b.params, ...(b.key ? { key: b.key } : {}) } } : {}) });
			// StudyFlow's one script lock held (a replan): a write answers "busy, nothing was changed" (passport_state.js _psBusy)
			const busy = (globalThis as { __sfBusy?: "top" | "nested" }).__sfBusy;
			if (busy && action !== "describe_actions" && !action.startsWith("get_") && action !== "course_renames_get" && action !== "data_epoch") {
				return new Response(JSON.stringify(busy === "top" ? { status: "busy", busy: true, message: "Another operation is running; nothing was changed." }
					: { status: "success", result: { status: "busy", message: "Another scheduling operation is in progress. Please retry." } }));
			}
			return new Response(JSON.stringify({ status: "success", message: `${action} ok`, dataEpoch: "e1" }));
		}) as typeof fetch;
		sf.saveStudyflowSettings({ execUrl: EXEC });
	});
	after(() => { globalThis.fetch = realFetch; sf.saveStudyflowSettings({}); });

	it("a block-tied session finished as done: minutes (with when), how it went, the tick and the finished task, in that order", async () => {
		calls.length = 0;
		const out = await sf.finishStudySession({ minutes: 40, label: "Matris block", studyflow: { blockId: "B1", taskId: "T1", course: "MATRIS", blockDone: true, taskDone: true, reflection: "flow" } });
		const w = calls.filter((c) => !c.action.startsWith("get_") && c.action !== "course_renames_get");
		assert.deepEqual(calls.map((c) => c.action).filter((a) => !a.startsWith("get_") && a !== "course_renames_get"), ["log_focus_session", "reflect_session", "reflect_session", "update_task"]);
		assert.equal(w[0]!.params.atMs, String(Date.parse(out.session.at)));
		assert.deepEqual([w[1]!.params.reflection, w[2]!.params.reflection, w[2]!.params.sessionId], ["flow", "done", "B1"]);
		assert.deepEqual([w[3]!.params.taskId, w[3]!.params.completed], ["T1", "true"]);
		calls.length = 0;
		assert.equal(await sf.undoSessionTicks(out.session.id), true);
		assert.deepEqual(calls.map((c) => [c.action, c.params.reflection ?? c.params.completed]), [["reflect_session", "undone"], ["update_task", "false"]]);
	});

	// StudyFlow's reflect_session("done") keeps an existing flow or stuck note (assignment_state.js: patch.reflection = priorNote || "done"), so the
	// note and the tick are two calls that both stand, as long as the note goes first: they share one group, which sends in order.
	it("how it went and the block tick are two writes of one group, the note first, so StudyFlow keeps both", async () => {
		await sf.finishStudySession({ minutes: 30, label: "Block", studyflow: { blockId: "B2", course: "MATRIS", blockDone: true, reflection: "stuck" } });
		const q = sf.studyflowOutbox();
		const items = [...q.items()];
		assert.deepEqual(items.filter((i) => i.action === "reflect_session").map((i) => i.params.reflection), []); // all sent already
		const note = calls.filter((c) => c.action === "reflect_session" && c.params.sessionId === "B2").map((c) => c.params.reflection);
		assert.deepEqual(note, ["stuck", "done"]);
	});

	it("a session in a linked course with no tie is still logged, to its course", async () => {
		const slug = folders.ensureFolder("Matris Course");
		folders.updateFolderMeta(slug, { studyflowCode: "MATRIS" });
		calls.length = 0;
		const out = await sf.finishStudySession({ minutes: 25, label: "reading", folder: slug });
		assert.deepEqual(out.session.studyflow, { course: "MATRIS", matched: true });
		assert.deepEqual(calls.map((c) => [c.action, c.params.course, c.params.minutes]), [["log_focus_session", "MATRIS", "25"]]);
	});

	it("a lesson that completes its module ticks the passport step, once", async () => {
		const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
		const skill = { id: "m1.k1", statement: "can do the thing", concepts: ["c"], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working" };
		const slug = folders.writeCourseV2({ title: "Passported", plan: { version: 2, course: "x", kind: "course", title: "Passported", goal: { statement: "g" }, modules: [{ id: "m1", title: "Module 1", why: "w", requires: [], skills: [skill], brief, supports: [], studyflow: { courseId: "PASS", nodeId: "node-1", ref: "r1" } }], examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [] } as never });
		folders.updateFolderMeta(slug, { studyflowCode: "PASS" });
		folders.markLesson(slug, "m1", "done");
		calls.length = 0;
		assert.deepEqual(sf.relayLessonDone(slug, "m1", { studyflow: { blockId: "B9" } }), ["passport_record_step", "reflect_session"]);
		await sf.flushOutbox();
		assert.deepEqual(calls.map((c) => [c.action, c.params.nodeId ?? c.params.sessionId]), [["passport_record_step", "node-1"], ["reflect_session", "B9"]]);
		assert.deepEqual(sf.relayLessonDone(slug, "m1", { studyflow: { blockId: "B9" } }), [], "a repeat sends nothing");
	});

	it("a linked course renamed here keeps StudyFlow's name, waits shown while StudyFlow does not answer, and is sent with no key once it does", async () => {
		const slug = folders.ensureFolder("Old Name");
		folders.updateFolderMeta(slug, { studyflowCode: "ON", studyflowCourse: "Old Name" });
		calls.length = 0;
		(globalThis as { __sfDown?: boolean }).__sfDown = true;
		const r = await sf.relayCourseRename(slug, "New Name");
		(globalThis as { __sfDown?: boolean }).__sfDown = false;
		assert.equal(r.status, "waiting");
		assert.doesNotMatch(r.message, /key/i);
		// StudyFlow owns the name: the title stays until StudyFlow confirms; the wait is shown instead (F-C-11).
		assert.equal(folders.getFolder(slug)?.title, "Old Name");
		assert.equal(folders.getFolder(slug)?.pendingRename?.to, "New Name");
		assert.equal(sf.outboxItems().find((x) => x.action === "rename_course")?.method, "post");
		await sf.flushOutbox({ force: true });
		const sent = calls.filter((c) => c.action === "rename_course").pop();
		assert.deepEqual([sent?.body?.courseCode, sent?.body?.name, sent?.body?.key], ["ON", "New Name", undefined]);
		assert.equal(sf.outboxItems().length, 0);
	});

	it("an exam date typed here goes into StudyFlow as an exam, once", async () => {
		const slug = folders.ensureFolder("Exam Course");
		folders.updateFolderMeta(slug, { studyflowCode: "EXC" });
		calls.length = 0;
		const r = await sf.relayExamDate(slug, "2027-01-14", "14:00");
		assert.equal(r.status, "sent");
		const c = calls.find((x) => x.action === "create_event")!;
		assert.deepEqual([c.params.category, c.params.course], ["exam", "EXC"]);
		assert.equal(new Date(c.params.startTime!).getHours(), 14);
		calls.length = 0;
		await sf.relayExamDate(slug, "2027-01-14", "14:00");
		assert.equal(calls.filter((x) => x.action === "create_event").length, 0, "the same date is not added twice");
		await assert.rejects(sf.relayExamDate(slug, "14 Jan"), /YYYY-MM-DD/);
	});

	it("a timer stop that StudyFlow did not take is queued and sent again until it does (F-B-03)", async () => {
		const g = globalThis as { __sfDown?: boolean };
		g.__sfDown = true;
		assert.equal(await sf.announceStudyNow(null), false);
		assert.equal(sf.outboxItems().filter((x) => x.action === "study_now_clear").length, 1, "queued, not dropped");
		g.__sfDown = false;
		calls.length = 0;
		await sf.flushOutbox({ force: true });
		assert.equal(calls.filter((x) => x.action === "study_now_clear").length, 1, "sent once StudyFlow answers");
		assert.equal(sf.outboxItems().filter((x) => x.action === "study_now_clear").length, 0);
		g.__sfDown = true;
		await sf.announceStudyNow(null);
		g.__sfDown = false;
		assert.equal(await sf.announceStudyNow({ label: "x", startedMs: Date.now() }), true);
		assert.equal(sf.outboxItems().filter((x) => x.action === "study_now_clear").length, 0, "a newer start replaces a queued stop");
	});

	it("a write StudyFlow answers busy is kept and sent again, never counted as sent (S11)", async () => {
		const g = globalThis as { __sfBusy?: "top" | "nested" };
		for (const kind of ["top", "nested"] as const) {
			const id = `s11-busy-${kind}`;
			const action = kind === "top" ? "passport_record_step" : "reflect_session";
			sf.enqueueOutbox({ id, action, params: kind === "top" ? { courseId: "PASS", nodeId: "n1", step: "passed", attempt: 1 } : { sessionId: "B7", reflection: "done" }, label: `busy ${kind}` });
			g.__sfBusy = kind;
			calls.length = 0;
			const r1 = (await sf.flushOutbox({ force: true })).find((x) => x.id === id);
			assert.equal(calls.filter((c) => c.action === action).length, 1, "it was tried");
			assert.equal(r1?.ok, false, `a busy answer (${kind}) is not a success`);
			assert.equal(sf.outboxItems().filter((x) => x.id === id).length, 1, "it still waits");
			assert.equal(sf.sentItems().some((x) => x.id === id), false, "not in the sent log");
			assert.equal(sf.studyflowNotAnswering(), null, "busy is an answer: StudyFlow is not reported as unreachable");
			assert.notEqual(sf.outboxItems().find((x) => x.id === id)?.uncertain, true, "busy changed nothing: no read-back needed before the resend");
			g.__sfBusy = undefined;
			calls.length = 0;
			const r2 = (await sf.flushOutbox({ force: true })).find((x) => x.id === id);
			assert.equal(r2?.ok, true, "sent once StudyFlow is free");
			assert.equal(calls.filter((c) => c.action === action).length, 1);
			assert.equal(sf.outboxItems().filter((x) => x.id === id).length, 0);
		}
	});

	it("the studying-now heartbeat does not count as a change made elsewhere", async () => {
		calls.length = 0;
		assert.equal(await sf.announceStudyNow({ label: "x", startedMs: Date.now() }), true);
		const gen = sf.studyflowGeneration();
		await sf.checkStudyflowEpoch().catch(() => false);
		assert.equal(sf.studyflowGeneration(), gen, "our own epoch: no cache drop");
	});
});

describe("Batch B classes: real per-item backoff, no blind resend (C3, F-B-02, F-B-11)", () => {
	it("an explicit flush never retries a failed item before its own backoff; force does", async () => {
		let calls = 0;
		let t = 1_000_000;
		const { q } = queue(async () => { calls++; throw new Refusal("No."); }, { now: () => t });
		q.enqueue({ id: "r1", action: "log_focus_session", params: {}, label: "x" });
		await q.flush();
		for (let i = 0; i < 5; i++) { t += 1000; await q.flush(); }
		assert.equal(calls, 1, "five flushes a second apart: still one attempt");
		t += 31_000;
		await q.flush();
		assert.equal(calls, 2, "after its backoff it goes again");
		await q.flush({ force: true });
		assert.equal(calls, 3, "a learner's send now skips the wait");
	});

	it("backoff is per item: one failing item does not delay an independent new one", async () => {
		const sent: string[] = [];
		const { q } = queue(async (item) => { if (item.id === "a") throw new Error("fetch failed"); sent.push(item.id); return {}; });
		q.enqueue({ id: "a", action: "x", params: {}, label: "a" });
		await q.flush();
		q.enqueue({ id: "b", action: "x", params: {}, label: "b" });
		await q.flush();
		assert.deepEqual(sent, ["b"]);
	});

	it("an unanswered attempt is checked before it is resent: landed is not sent again", async () => {
		let calls = 0, timeout = true, t = 5_000_000;
		const { q } = queue(async () => { calls++; if (timeout) { timeout = false; throw new Error("The operation was aborted due to timeout"); } return {}; }, { now: () => t, settleMs: 100_000, verify: async () => "landed" });
		q.enqueue({ id: "log1", action: "log_focus_session", params: { minutes: 20 }, label: "20 min" });
		await q.flush();
		assert.equal(q.items()[0]!.uncertain, true);
		assert.ok(q.items()[0]!.nextAt! - t >= 100_000, "waits for a slow write to land");
		t += 101_000;
		const r = await q.flush();
		assert.equal(calls, 1, "never sent a second time");
		assert.equal(r[0]!.ok, true);
		assert.equal(q.wasSent("log1"), true);
		assert.deepEqual(q.items(), []);
	});

	it("verified missing is sent; unknown is dead-lettered honestly; a read that fails keeps it waiting", async () => {
		for (const [verdict, expectCalls, expectDead] of [["missing", 2, 0], ["unknown", 1, 1]] as const) {
			let calls = 0, t = 9_000_000;
			const { q } = queue(async () => { calls++; if (calls === 1) throw new Error("timeout"); return {}; }, { now: () => t, settleMs: 10, verify: async () => verdict });
			q.enqueue({ id: "w", action: "log_focus_session", params: {}, label: "w" });
			await q.flush();
			t += 60_000;
			await q.flush();
			assert.equal(calls, expectCalls, verdict);
			assert.equal(q.dead().length, expectDead);
			if (expectDead) assert.match(q.dead()[0]!.reason, /not sent again/);
		}
		let calls = 0, t = 1;
		const { q } = queue(async () => { calls++; throw new Error("timeout"); }, { now: () => t, settleMs: 10, verify: async () => { throw new Error("down"); } });
		q.enqueue({ id: "k", action: "x", params: {}, label: "k" });
		await q.flush();
		t += 60_000;
		await q.flush();
		assert.equal(calls, 1, "StudyFlow cannot be asked: not resent");
		assert.equal(q.items()[0]!.uncertain, true);
	});

	it("a request that never left (connection refused) is not uncertain and is simply resent", async () => {
		let calls = 0, t = 3;
		const { q } = queue(async () => { calls++; if (calls === 1) throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); return {}; }, { now: () => t, verify: async () => { throw new Error("must not be asked"); }, notSent: (e) => (e as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED" });
		q.enqueue({ id: "n", action: "x", params: {}, label: "n" });
		await q.flush();
		assert.equal(q.items()[0]!.uncertain, undefined);
		t += 31_000;
		await q.flush();
		assert.equal(calls, 2);
	});

	it("discard takes queued items out by predicate", () => {
		const { q } = queue(async () => ({}));
		q.enqueue({ id: "c1", action: "study_now_clear", params: {}, label: "c" });
		q.enqueue({ id: "keep", action: "x", params: {}, label: "k" });
		assert.equal(q.discard((x) => x.action === "study_now_clear"), 1);
		assert.deepEqual(q.items().map((x) => x.id), ["keep"]);
	});
});

describe("ledger floor for a log_focus_session whose answer never came", () => {
	it("the floor is this item plus what the app already sent that day and course", async () => {
		const { ledgerFloor } = await import("../src/server/studyflow-landed.ts");
		const at = new Date(2026, 10, 9, 10, 0).getTime();
		const sent = [{ minutes: 20, atMs: at, course: "CG" }, { minutes: 15, atMs: at - 86_400_000, course: "CG" }, { minutes: 9, atMs: at, course: "ON" }];
		assert.equal(ledgerFloor(sent, { minutes: 30, atMs: at + 3_600_000, course: "cg" }), 50);
	});
});
