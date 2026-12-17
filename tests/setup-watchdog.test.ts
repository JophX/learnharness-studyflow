/** Setup must never sit "running" silently: the watchdog, a state a dead server left running, the progress words, and a plan that resumes. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-watch-"));
process.env.LH_DATA_DIR = DATA;
const { ensureFolder } = await import("../src/store/folders.ts");
const setup = await import("../src/server/course-setup/index.ts");
const watch = await import("../src/server/course-setup/watch.ts");
const { writeCoursePlan } = await import("../src/server/course-setup/plan.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type State = import("../src/server/course-setup/index.ts").SetupState;
const STAGES = setup.STAGES;
const stateWith = (over: Record<string, object>): State => ({ version: 1, folder: "x", startedAt: "t", updatedAt: "t", options: {}, stages: Object.fromEntries(STAGES.map((s) => [s, { status: "pending", ...over[s] }])) }) as State;
const skipped = async () => ({ skipped: "x" });
const noStudyflow = {} as never;

describe("the watchdog", () => {
	it("fires once when nothing happens, and not while beats keep coming", async () => {
		let fired = 0;
		const dog = watch.createWatchdog(60, () => fired++);
		for (let i = 0; i < 4; i++) { await sleep(30); dog.beat(); }
		assert.equal(fired, 0);
		await sleep(120);
		assert.equal(fired, 1);
		dog.beat();
		await sleep(100);
		assert.equal(fired, 1, "a stopped watchdog stays stopped");
	});
	it("stop() cancels it", async () => {
		let fired = 0;
		const dog = watch.createWatchdog(30, () => fired++);
		dog.stop();
		await sleep(80);
		assert.equal(fired, 0);
	});
	it("a silent stage fails with a plain reason and its signal is aborted; Resume runs it again", async () => {
		const f = ensureFolder("Silent Course");
		let signal: AbortSignal | undefined;
		let hang = true;
		const roles = async (ctx: { signal: AbortSignal }) => { if (hang) { signal = ctx.signal; await new Promise(() => {}); } };
		const deps = { studyflow: noStudyflow, stages: { roles, exams: skipped, skills: skipped, tags: skipped, blueprint: skipped, plan: async () => {}, preview: async () => {} }, stallMs: 80 } as never;
		const s = await setup.runSetup(f, deps, { skipProbe: true });
		assert.equal(s.stages.roles.status, "failed");
		assert.match(s.stages.roles.error!, /Stopped: nothing happened for/);
		assert.match(s.stages.roles.error!, /Resume/);
		assert.equal(signal?.aborted, true);
		hang = false;
		const again = await setup.runSetup(f, deps, { skipProbe: true });
		assert.equal(again.stages.roles.status, "done");
		assert.equal(again.stages.preview.status, "done");
	});
	it("a stage that reports progress is not stopped", async () => {
		const f = ensureFolder("Busy Course");
		const roles = async (ctx: { beat(): void }) => { for (let i = 0; i < 5; i++) { await sleep(40); ctx.beat(); } };
		const deps = { studyflow: noStudyflow, stages: { roles, exams: skipped, skills: skipped, tags: skipped, blueprint: skipped, plan: async () => {}, preview: async () => {} }, stallMs: 100 } as never;
		const s = await setup.runSetup(f, deps, { skipProbe: true });
		assert.equal(s.stages.roles.status, "done");
	});
});

describe("a state left running by a dead server", () => {
	it("shows as stopped, with the reason and no stale note", () => {
		const s = stateWith({ plan: { status: "running", at: "2026-11-07T11:04:44Z", note: "Writing module 3 of 11" } });
		const view = watch.markStale(s, false)!;
		assert.equal(view.stages.plan.status, "failed");
		assert.equal(view.stages.plan.error, watch.STALE_ERROR);
		assert.equal(view.stages.plan.note, undefined);
		assert.equal(view.stages.roles.status, "pending");
	});
	it("is left alone while a run is going in this process, or when nothing runs", () => {
		const s = stateWith({ plan: { status: "running" } });
		assert.equal(watch.markStale(s, true), s);
		const idle = stateWith({});
		assert.equal(watch.markStale(idle, false), idle);
		assert.equal(watch.markStale(null, false), null);
	});
	it("viewSetup saves the stopped state", () => {
		const f = ensureFolder("Dead Server");
		const s = stateWith({ plan: { status: "running", at: new Date().toISOString() } });
		s.folder = f;
		setup.writeSetup(s);
		assert.equal(setup.viewSetup(f)!.stages.plan.status, "failed");
		assert.equal(setup.readSetup(f)!.stages.plan.status, "failed");
	});
});

describe("the progress words", () => {
	it("a running stage reads as note and elapsed time", () => {
		const at = "2026-11-07T11:00:00.000Z";
		const now = Date.parse(at) + 3 * 60_000 + 10_000;
		assert.equal(watch.runningText({ status: "running", at, beatAt: at, note: "Writing module 7 of 11 (6 finished)" }, now), "Writing module 7 of 11 (6 finished) · 3 min · nothing new for 3 min");
		assert.equal(watch.runningText({ status: "running", at, beatAt: new Date(now - 5000).toISOString(), note: "Writing module 7 of 11 (6 finished)" }, now), "Writing module 7 of 11 (6 finished) · 3 min");
		assert.equal(watch.runningText({ status: "running", at }, Date.parse(at) + 20_000), "Working · 20 s");
		assert.equal(watch.runningText({ status: "done", at }, now), "");
	});
	it("durations", () => {
		assert.equal(watch.plainDuration(59_000), "59 s");
		assert.equal(watch.plainDuration(125_000), "2 min");
		assert.equal(watch.plainDuration(3_900_000), "1 h 5 min");
	});
	it("the plan's notes", () => {
		assert.match(watch.planProgressText({ phase: "reading" }), /Reading the material/);
		assert.equal(watch.planProgressText({ phase: "modules", writing: 1, total: 11, done: 6 }), "Writing module 7 of 11 (6 finished)");
		assert.match(watch.planProgressText({ phase: "modules", writing: 0, total: 11, done: 11 }), /All 11 modules written/);
		// 13 Nov: "All N modules written" showed while the last module was still being written (a correction round counted past the total).
		assert.doesNotMatch(watch.planProgressText({ phase: "modules", writing: 1, total: 11, done: 11 }), /All 11 modules written/);
		assert.equal(watch.planProgressText({ phase: "modules", writing: 1, total: 11, done: 10 }), "Writing module 11 of 11 (10 finished)");
		assert.equal(watch.planProgressText({ phase: "fixing", writing: 2, total: 2, done: 0 }), "Correcting 2 modules the whole-plan check sent back (0 finished)");
		assert.match(watch.planProgressText({ phase: "fixing", writing: 0, total: 2, done: 2 }), /checking the whole plan again/);
		assert.match(watch.planProgressText({ phase: "outline" }), /Revising the outline/);
	});
});

describe("the plan resumes from its last finished module", () => {
	it("a draft skips the skeleton agent and the modules already written", async () => {
		const mod = (id: string) => ({ id, title: `Module ${id}`, why: "w", requires: [], supports: [], skillCount: 2, budgetMin: 60, brief: {} });
		const skeleton = { modules: [mod("m1"), mod("m2"), mod("m3")] } as never;
		const asked: string[] = [];
		const notes: string[] = [];
		const submitAgent = (async (o: { prompt: string }) => { asked.push(/module id: "(m\d)"/.exec(o.prompt)![1]!); throw new Error("stop here"); }) as never;
		await assert.rejects(
			writeCoursePlan({ folder: "x", slug: "x", evidence: "e", context: {}, engine: {} as never, submitAgent, draft: { skeleton, parts: { m1: { id: "m1" } as never } }, onProgress: (t) => notes.push(t) }),
			/module m2 .* could not be written/,
		);
		assert.ok(!asked.includes("m1"), `m1 was already written: ${asked}`);
		assert.deepEqual([...new Set(asked)].sort(), ["m2", "m3"], "only the missing modules are asked for");
		assert.ok(notes.some((t) => /Writing module 2 of 3 \(1 finished\)/.test(t)), notes.join(" | "));
	});
	it("new files clear a half-written plan", async () => {
		const f = ensureFolder("Draft Course");
		const s = stateWith({ plan: { status: "failed" } });
		s.folder = f;
		s.planDraft = { skeleton: { modules: [] } as never, parts: {} };
		setup.writeSetup(s);
		const stages = { roles: async () => {}, exams: skipped, skills: skipped, tags: skipped, blueprint: skipped, plan: async () => {}, preview: async () => {} };
		await setup.addFilesToSetup(f, ["lecture_notes"], { studyflow: noStudyflow, stages } as never, { skipProbe: true });
		assert.equal(setup.readSetup(f)!.planDraft, undefined);
	});
});
