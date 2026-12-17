/**
 * Stage 2 of the two-stage plan: the stage-1 runbook validates, its outline steps show as a card, the lesson can move onto one,
 * and the next step is prepared by a cheaper run while the current one is taught (one attempt, a failure costs a line in the log).
 * A fake submit agent stands in for the model; no network.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ns-"));
process.env.LH_DATA_DIR = DATA;
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const rbs = await import("../src/store/runbooks.ts");
const N = await import("../src/server/lesson-plan/next-step.ts");
const T = await import("../src/server/lesson-plan/triggers.ts");
const { completeRunbook, runbookShapeProblems } = await import("../src/core/runbook-shape.ts");
const { validateRunbook } = await import("../src/core/runbook-validate.ts");
const { applyRunbookPatch } = await import("../src/core/runbook-state.ts");
const { stepCard } = await import("../src/server/runbook-context.ts");
after(() => { T.setPlannerForTests(); fs.rmSync(DATA, { recursive: true, force: true }); });

type Runbook = import("../src/core/contracts/runbook.ts").Runbook;
type Step = import("../src/core/contracts/runbook.ts").Step;
const whole = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
/** The fixture as a stage-1 plan: the first step in full, the rest as an outline. */
const stage1 = (lesson: string): Runbook => {
	const rb = whole();
	const outline = rb.steps.slice(1).map((s) => ({ id: s.id, title: s.title, for: s.for, minutes: s.minutes, ...(s.owner ? { owner: s.owner } : {}) }));
	return { ...rb, key: `cg/${lesson}`, course: "cg", lesson: { ...rb.lesson, id: lesson }, stage: "opening", steps: rb.steps.slice(0, 1), outline, endCheck: [] };
};
const stepOf = (id: string): Step => whole().steps.find((s) => s.id === id)!;
const problems = (rb: Runbook) => {
	const c = completeRunbook(rb) as unknown as Runbook;
	return [...runbookShapeProblems(c), ...validateRunbook(c, { choiceAllowed: true } as never)];
};
const save = (lesson: string) => { const rb = stage1(lesson); rbs.writeRunbook(rb, "opening-ready"); return rb; };

/** A model that submits each of `subs` as a step until the checks accept one or the run is over. */
function faux(subs: unknown[]) {
	const stats = { runs: 0, submits: 0, prompt: "" };
	const agent = (async (opts: { fill: (i: unknown) => unknown; validate: (v: unknown) => string | null; done: () => boolean; neverSubmitted: string; prompt: string }) => {
		stats.runs++; stats.prompt = opts.prompt;
		for (const s of subs) {
			stats.submits++;
			const v = opts.fill({ step: s });
			if (!opts.validate(v)) return v;
			if (opts.done()) break;
		}
		throw new Error(opts.neverSubmitted);
	}) as never;
	return { agent, stats };
}
const engine = { model: { provider: "test", id: "faux-sonnet" }, streamFn: (() => { throw new Error("never called"); }) as never } as never;
const run = (lesson: string, stepId: string, agent: never, extra: object = {}) => N.prepareNextStep({ course: "cg", lesson, stepId, engine, submitAgent: agent, buildLabs: false, ...extra });

beforeEach(() => N.resetNextStepState());

describe("a stage-1 plan", () => {
	it("passes the checks with the opening, the first step and an outline", () => {
		assert.deepEqual(problems(stage1("t-ok")), []);
	});
	it("an outline step must serve a hard part, have minutes and an id of its own", () => {
		const bad = stage1("t-bad");
		bad.outline![0] = { ...bad.outline![0]!, for: "h9" };
		assert.match(problems(bad).join(" "), /h9/);
		const dup = stage1("t-dup");
		dup.outline![0] = { ...dup.outline![0]!, id: "s1" };
		assert.ok(problems(dup).length > 0);
		const none = stage1("t-none");
		none.outline![0] = { ...none.outline![0]!, minutes: 0 };
		assert.ok(problems(none).length > 0);
	});
	it("an outline on a full plan is refused", () => {
		const rb = { ...stage1("t-full"), stage: "full" as const };
		assert.ok(runbookShapeProblems(completeRunbook(rb)).length > 0);
	});
});

describe("an outline step in the lesson", () => {
	it("done on the prepared step moves on to the outline step, which has a card of its own", () => {
		const rb = stage1("t-card");
		const moved = applyRunbookPatch(rb, { key: rb.key, version: 1, at: "s1", levels: {}, done: ["opening"], skipped: [], branches: [], detours: [], stepStartedAt: new Date().toISOString() }, { action: "done", step: "s1" });
		assert.ok(moved.ok, JSON.stringify(moved));
		assert.equal((moved as { state: { at: string } }).state.at, "s2");
		const card = stepCard(rb, (moved as unknown as { state: never }).state);
		assert.match(card, /Now: s2 "/);
		assert.match(card, /still being prepared and its full card arrives with your next turn/);
		assert.match(card, /Plan left/);
	});
});

describe("prepareNextStep", () => {
	it("writes the step into the plan: the outline shrinks, the stage stays opening, the last one makes it full", async () => {
		save("t-two");
		const { agent, stats } = faux([stepOf("s2")]);
		const out = await run("t-two", "s2", agent, { soFar: "Learner: i think shaders run once per frame" });
		assert.equal(out.status, "prepared", JSON.stringify(out));
		assert.match(stats.prompt, /ONE STEP/);
		assert.match(stats.prompt, /s2/);
		assert.match(stats.prompt, /once per frame/);
		const a = rbs.readRunbook("cg", "t-two")!;
		assert.deepEqual(a.steps.map((s) => s.id), ["s1", "s2"]);
		assert.deepEqual(a.outline!.map((o) => o.id), ["s3"]);
		assert.equal(a.stage, "opening");
		assert.equal(rbs.readRunbookIndex("cg")["t-two"]!.status, "opening-ready");
		const b = await run("t-two", "s3", faux([stepOf("s3")]).agent);
		assert.equal(b.status, "prepared");
		const c = rbs.readRunbook("cg", "t-two")!;
		assert.equal(c.stage, "full");
		assert.equal(c.outline, undefined);
		assert.deepEqual(c.steps.map((s) => s.id), ["s1", "s2", "s3"]);
		assert.equal(rbs.readRunbookIndex("cg")["t-two"]!.status, "ready");
		assert.match(fs.readFileSync(path.join(DATA, "runbooks", "cg", "t-two.log.jsonl"), "utf8"), /step-ready/);
	});

	it("the outline's id, title, hard part and minutes are kept by code, whatever the model sends", async () => {
		save("t-keep");
		const odd = { ...stepOf("s2"), id: "zzz", title: "Something else", for: "h1", minutes: 99 };
		const out = await run("t-keep", "s2", faux([odd]).agent);
		assert.equal(out.status, "prepared", JSON.stringify(out));
		const s = rbs.readRunbook("cg", "t-keep")!.steps.at(-1)!;
		assert.equal(s.id, "s2");
		assert.equal(s.title, stage1("t-keep").outline![0]!.title);
		assert.equal(s.minutes, stage1("t-keep").outline![0]!.minutes);
	});

	it("a step that fails the checks twice is given up on: the plan is unchanged, one line in the log, no second run for a while", async () => {
		save("t-fail");
		const bad = { ...stepOf("s2"), activity: undefined } as unknown;
		const { agent, stats } = faux([bad, bad]);
		const out = await run("t-fail", "s2", agent);
		assert.equal(out.status, "failed");
		assert.equal(stats.runs, 1);
		assert.deepEqual(rbs.readRunbook("cg", "t-fail")!.steps.map((s) => s.id), ["s1"]);
		assert.match(fs.readFileSync(path.join(DATA, "runbooks", "cg", "t-fail.log.jsonl"), "utf8"), /step-failed/);
		const again = await run("t-fail", "s2", faux([stepOf("s2")]).agent);
		assert.equal(again.status, "skipped");
	});

	it("a step that is already prepared, or a plan with no outline, is skipped without a model run", async () => {
		save("t-skip");
		const { agent, stats } = faux([stepOf("s2")]);
		assert.equal((await run("t-skip", "s1", agent)).status, "skipped");
		assert.equal((await run("t-nope", "s2", agent)).status, "skipped");
		assert.equal(stats.runs, 0);
	});

	it("two asks for one step share one run", async () => {
		save("t-once");
		const { agent, stats } = faux([stepOf("s2")]);
		const [a, b] = await Promise.all([run("t-once", "s2", agent), run("t-once", "s2", agent)]);
		assert.equal(a.status, "prepared");
		assert.equal(b.status, "prepared");
		assert.equal(stats.runs, 1);
	});
});

describe("reachStep: the trigger on each turn", () => {
	const asked: string[] = [];
	const step = (async (a: { stepId: string }) => { asked.push(a.stepId); return { status: "skipped", why: "test" }; }) as never;
	const record = (lesson: string, at: string) => ({ folder: "cg", runbook: { key: `cg/${lesson}`, at }, messages: [{ role: "user", content: "hello", timestamp: 1 }] });
	beforeEach(() => { asked.length = 0; T.setPlannerForTests(async () => ({ status: "backoff", retryInMs: 1 }) as never, step); });

	it("on a prepared step it asks for the first step of the outline; on an outline step it asks for that one", async () => {
		save("t-reach");
		await T.reachStep(record("t-reach", "s1"));
		await T.reachStep(record("t-reach", "s3"));
		assert.deepEqual(asked, ["s2", "s3"]);
	});

	it("a full plan, or a chat with no plan, asks for nothing", async () => {
		rbs.writeRunbook({ ...whole(), key: "cg/t-whole", course: "cg", lesson: { ...whole().lesson, id: "t-whole" } }, "ready");
		assert.equal(T.reachStep(record("t-whole", "s1")), undefined);
		assert.equal(T.reachStep({ folder: "cg", messages: [] }), undefined);
		assert.deepEqual(asked, []);
	});
});
