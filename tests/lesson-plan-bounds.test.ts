/**
 * Planner reliability (10 Nov: a submit hit the turn cap, the lesson was taught with no plan and nobody was told):
 * every run ends in ready or failed-with-a-reason within a bound, a stopped run frees the queue, a restart's leftovers are
 * swept, and the failure is where a person can read it (index.json, the log, the status the dock shows). Faux model, no network.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import type { runSubmitAgent } from "../src/agent/subagents/submit-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { prepareRunbook, resetLessonPlanState, PLAN_STALL_MS, PLAN_RUN_MAX_MS, LESSON_TURN_MAX_MS, type PrepareArgs } from "../src/server/lesson-plan/index.ts";
import { INTERRUPTED_ERROR, plannerRuns, recentPlanFailures, runLive, sweepInterruptedPlans } from "../src/server/lesson-plan/status.ts";
import { readRunbook, readRunbookIndex, setRunbookStatus } from "../src/store/runbooks.ts";
import { activityFeed } from "../src/server/observability.ts";
import { writeStoredZip } from "./helpers/make-zip.ts";

const good = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const engine = { model: { provider: "test", id: "faux-opus" }, streamFn: (() => { throw new Error("never called"); }) as never } as unknown as PiEngine;
const probe = async () => ({ ok: false, out: "" });
const vs = Buffer.from("// once per vertex\nvoid main() {}\n");
let root = "";
beforeEach(() => {
	resetLessonPlanState();
	root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lpb-"));
	writeStoredZip(path.join(root, "ws1.zip"), [{ name: "workshops/ws1/shaders/vshader.glsl", size: vs.length, fill: () => vs }]);
});

const submitting = (rb: unknown): typeof runSubmitAgent => (async (opts: { fill: (i: unknown) => unknown; validate: (v: unknown) => string | null }) => {
	const v = opts.fill({ runbook: rb });
	if (!opts.validate(v)) return v;
	throw new Error("rejected");
}) as unknown as typeof runSubmitAgent;
/** A model call that never answers, and never ends on abort either (the worst case the watchdog exists for). */
const hanging: typeof runSubmitAgent = (() => new Promise(() => undefined)) as unknown as typeof runSubmitAgent;
const args = (lesson: string, agent: typeof runSubmitAgent, extra: Partial<PrepareArgs> = {}): PrepareArgs => ({
	course: "cg", lesson, title: "OpenGL pipeline and GLFW", topic: "OpenGL pipeline and GLFW", searchRoots: [], extraRoots: [path.join(root, "ws1.zip")], probe: probe as never, engine, submitAgent: agent, ...extra,
});
const logOf = (lesson: string) => fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "runbooks", "cg", `${lesson}.log.jsonl`), "utf8");

describe("the bounds", () => {
	it("the turn cap sits above the longest healthy submit, the stall bound above the turn cap, the total above both", () => {
		assert.ok(LESSON_TURN_MAX_MS > 4 * 60_000, "the 240 s cap that failed on 10 Nov is gone");
		assert.ok(PLAN_STALL_MS > LESSON_TURN_MAX_MS);
		assert.ok(PLAN_RUN_MAX_MS > PLAN_STALL_MS);
	});

	it("a hanging submit ends as failed within the stall bound, with its reason stored and shown", async () => {
		const t0 = Date.now();
		const out = await prepareRunbook(args("t-hang", hanging, { stallMs: 60, runMaxMs: 5000 }));
		assert.ok(Date.now() - t0 < 2000, "ended by the stall bound, not by the total");
		assert.equal(out.status, "failed");
		assert.match(out.status === "failed" ? out.error : "", /No step of the planner finished/);
		const entry = readRunbookIndex("cg")["t-hang"]!;
		assert.equal(entry.status, "failed");
		assert.match(entry.error ?? "", /stopped/);
		assert.equal(entry.run, undefined, "no run is left on the entry");
		assert.match(logOf("t-hang"), /"event":"failed"/);
		assert.equal(plannerRuns().length, 0, "the run is not listed as going");
		assert.equal(recentPlanFailures()[0]?.lesson, "t-hang");
		const feed = activityFeed();
		assert.equal(feed.plans.length, 0);
		assert.match(feed.planFailures.find((f) => f.id === "cg/t-hang")?.error ?? "", /No step/);
	});

	it("the total bound stops a run that keeps beating but never finishes", async () => {
		const chatty = (async (opts: { onStep: (...a: unknown[]) => void }) => {
			await new Promise((r) => { const i = setInterval(() => opts.onStep({ output: 1 }, undefined, 1, "toolUse", []), 10); setTimeout(() => { clearInterval(i); r(undefined); }, 1500); });
			throw new Error("late");
		}) as unknown as typeof runSubmitAgent;
		const out = await prepareRunbook(args("t-total", chatty, { stallMs: 1000, runMaxMs: 150 }));
		assert.equal(out.status, "failed");
		assert.match(out.status === "failed" ? out.error : "", /was not done after/);
		assert.match(readRunbookIndex("cg")["t-total"]!.error ?? "", /not done after/);
	});

	it("a stopped run frees the queue: the next lesson is planned right after", async () => {
		const [a, b] = await Promise.all([
			prepareRunbook(args("t-stuck", hanging, { stallMs: 60, runMaxMs: 5000 })),
			prepareRunbook(args("t-next", submitting(good()), { stallMs: 5000, runMaxMs: 5000 })),
		]);
		assert.equal(a.status, "failed");
		assert.equal(b.status, "generated");
		assert.equal(readRunbookIndex("cg")["t-next"]!.status, "ready");
	});

	it("a run stopped from outside (abort signal) is ended within a bound too", async () => {
		const ctrl = new AbortController();
		const p = prepareRunbook(args("t-abort", hanging, { signal: ctrl.signal, stallMs: 3000, runMaxMs: 5000 }));
		setTimeout(() => ctrl.abort(), 30);
		const out = await Promise.race([p, new Promise<"slow">((r) => setTimeout(() => r("slow"), 1500))]);
		assert.notEqual(out, "slow", "ended by the stop itself, not by the stall bound");
		assert.equal((out as { status: string }).status, "failed");
	});
});

describe("every failure keeps its reason", () => {
	it("two failed checks: the index entry says so, in words", async () => {
		const broken = good(); broken.steps = broken.steps.slice(0, 2);
		const sub = (async (opts: { fill: (i: unknown) => unknown; validate: (v: unknown) => string | null; done: () => boolean }) => {
			for (let i = 0; i < 2; i++) { opts.validate(opts.fill({ runbook: broken })); if (opts.done()) break; }
			throw new Error("The planner did not submit a runbook.");
		}) as unknown as typeof runSubmitAgent;
		const out = await prepareRunbook(args("t-checks", sub));
		assert.equal(out.status, "failed");
		assert.ok((readRunbookIndex("cg")["t-checks"]!.error ?? "").length > 10);
		assert.equal(readRunbook("cg", "t-checks"), null);
	});

	it("a model that throws: the thrown reason is stored", async () => {
		const sub = (async () => { throw new Error("provider said 529 overloaded"); }) as unknown as typeof runSubmitAgent;
		await prepareRunbook(args("t-throw", sub));
		const entry = readRunbookIndex("cg")["t-throw"]!;
		assert.equal(entry.status, "failed");
		assert.match(entry.error ?? "", /529 overloaded/);
	});

	it("a saved runbook clears an earlier failure's reason and run", async () => {
		await prepareRunbook(args("t-retry", (async () => { throw new Error("first try broke"); }) as unknown as typeof runSubmitAgent));
		assert.match(readRunbookIndex("cg")["t-retry"]!.error ?? "", /first try broke/);
		resetLessonPlanState(); // the 10-minute backoff is the planner's own; a fresh process here
		const out = await prepareRunbook(args("t-retry", submitting(good())));
		assert.equal(out.status, "generated");
		const entry = readRunbookIndex("cg")["t-retry"]!;
		assert.equal(entry.status, "ready");
		assert.equal(entry.error, undefined);
		assert.equal(entry.run, undefined);
		assert.equal(recentPlanFailures().length, 0);
	});

	it("a run is on the entry while it is going, and a plan being written is not ready", async () => {
		let during: ReturnType<typeof readRunbookIndex>[string] | undefined;
		let going = 0;
		const sub = (async (opts: { fill: (i: unknown) => unknown; validate: (v: unknown) => string | null }) => {
			during = readRunbookIndex("cg")["t-going"]; going = plannerRuns().length;
			opts.validate(opts.fill({ runbook: good() }));
			return {};
		}) as unknown as typeof runSubmitAgent;
		await prepareRunbook(args("t-going", sub));
		assert.equal(during?.status, "preparing");
		assert.equal(during?.run?.pid, process.pid);
		assert.equal(going, 1);
		assert.equal(runLive(during, "cg", "t-going"), false, "after the run it is not live");
	});
});

describe("the restart sweep", () => {
	it("an entry whose server died is ended as failed with the reason; a live one and a finished one are left alone", () => {
		const run = (pid: number) => ({ startedAt: new Date().toISOString(), pid, mode: "normal" as const });
		setRunbookStatus("cg", "t-dead", { status: "preparing", run: run(2_000_000_000) });
		setRunbookStatus("cg", "t-dead-old", { status: "stale", run: run(2_000_000_000) });
		fs.mkdirSync(path.join(process.env.LH_DATA_DIR!, "runbooks", "cg"), { recursive: true });
		fs.writeFileSync(path.join(process.env.LH_DATA_DIR!, "runbooks", "cg", "t-dead-old.json"), JSON.stringify(good()));
		setRunbookStatus("cg", "t-other-live", { status: "preparing", run: run(2_000_000_001) });
		setRunbookStatus("cg", "t-mine-gone", { status: "preparing", run: run(process.pid) }); // this process, no run going: a reused pid
		setRunbookStatus("cg", "t-done", { status: "ready" });
		const alive = (pid: number) => pid === 2_000_000_001;
		assert.equal(sweepInterruptedPlans(alive), 3);
		const idx = readRunbookIndex("cg");
		assert.equal(idx["t-dead"]!.status, "failed");
		assert.equal(idx["t-dead"]!.error, INTERRUPTED_ERROR);
		assert.equal(idx["t-dead"]!.run, undefined);
		assert.equal(idx["t-dead-old"]!.status, "stale", "a plan on disk is kept, only marked");
		assert.equal(idx["t-other-live"]!.status, "preparing");
		assert.equal(idx["t-mine-gone"]!.status, "failed");
		assert.equal(idx["t-done"]!.status, "ready");
		assert.match(logOf("t-dead"), /"event":"failed"/);
		assert.equal(sweepInterruptedPlans(alive), 0, "idempotent");
	});

	it("a preparing entry from a dead server does not count as a plan ahead", async () => {
		const { planAhead } = await import("../src/server/lesson-plan/triggers.ts");
		setRunbookStatus("zz", "t-ghost", { status: "preparing", run: { startedAt: new Date().toISOString(), pid: 2_000_000_000, mode: "normal" } });
		assert.equal(planAhead("zz", "t-else"), false);
	});
});
