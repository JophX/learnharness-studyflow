/** One write when a step closes (review 2, part 0): help comes from the state log, the ledger and the step log get one record, closing twice writes once, the last step finishes the lesson. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-step-close-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { closeStep, lessonFinished } = await import("../src/server/step-close.ts");
const { initialRunbookState } = await import("../src/server/runbook-context.ts");
const { appendStateLog, stepRecords } = await import("../src/store/step-records.ts");
const { observationLog } = await import("../src/store/observe.ts");
const { applyRunbookPatch } = await import("../src/core/runbook-state.ts");
const { bktStep } = await import("../src/core/bkt.ts");
const { lessonAnswers } = await import("../src/store/lesson-answers.ts");
const { retentionInputs } = await import("../src/server/retention.ts");
const { enters, hasAnswer } = await import("../src/core/retention.ts");
const { stepConcepts } = await import("../src/server/state-inputs.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const rb = () => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const START = "2026-11-10T10:00:00.000Z";

function chat(id: string) {
	const rec: any = { id, title: "T", createdAt: START, folder: "cg", lesson: "t-gl-pipeline", messages: [], concepts: [] };
	return { rec, getChat: () => rec, patchChat: (_: string, p: object) => { Object.assign(rec, p); } } as any;
}
const log = (chat: string, step: string, help: 0 | 1 | 2 | 3 | 4, stallRun = 0) => appendStateLog({ at: "2026-11-10T10:05:00.000Z", chat, step, help, stallRun } as never);

function closeFirst(id: string, advance: (c: string) => void) {
	const r = rb();
	const store = chat(id);
	const before = { ...initialRunbookState(r), stepStartedAt: START };
	advance(id);
	const res = applyRunbookPatch(r, before, { action: "done", step: "s1" });
	assert.ok(res.ok);
	const rec = closeStep({ chatStore: store, now: new Date("2026-11-10T10:12:00.000Z") }, id, r, "s1", before, res.state);
	return { rec, store, r, before, state: res.state };
}

describe("closing a step", () => {
	it("no state-log entry means they drove: help alone, minutes from the clock, one ledger observation, concepts tagged", () => {
		const { rec, store } = closeFirst("a1", () => {});
		assert.equal(rec!.help, "alone");
		assert.equal(rec!.minutes, 12);
		assert.deepEqual(stepRecords({ chat: "a1" }).map((x) => x.node), ["s1"]);
		const obs = observationLog().filter((o) => o.ref === "a1");
		assert.equal(obs.length, 1);
		assert.equal(obs[0]!.help, "alone");
		assert.ok(store.rec.concepts.length >= 1, "the chat's concepts gain the step's");
	});
	it("a hand-in or admin lesson (a StudyFlow task) records no concept at all, the step itself is still logged", () => {
		const r = rb();
		const store = chat("t1");
		store.rec.studyflow = { taskId: "task-1" };
		const before = { ...initialRunbookState(r), stepStartedAt: START };
		const res = applyRunbookPatch(r, before, { action: "done", step: "s1" });
		assert.ok(res.ok);
		const rec = closeStep({ chatStore: store, now: new Date("2026-11-10T10:12:00.000Z") }, "t1", r, "s1", before, res.state);
		assert.ok(rec);
		assert.deepEqual(store.rec.concepts, [], "no concept is tagged onto the chat");
		assert.equal(stepRecords({ chat: "t1" }).length, 1);
	});
	it("a concept taught in a lesson with no uploaded material is scheduled for review and has an answer from the lesson", () => {
		const { r, store } = closeFirst("m1", () => {});
		const names = stepConcepts(store.rec, r, "s1");
		assert.ok(names.length >= 1);
		const answers = lessonAnswers();
		const name = names.find((n) => answers[n])!;
		assert.ok(name, "the step's worked answer is kept for the idea");
		const index = new Map([[name, { name, folders: ["cg"], docs: [], state: "learning", lessons: [], sessions: [], notes: [], links: [] }]]) as never;
		const input = retentionInputs(index, new Date("2026-11-10T11:00:00.000Z")).find((i) => i.name === name);
		assert.ok(input && enters(input), "no documents needed: taught and answered alone is enough");
		assert.equal(hasAnswer({ definitions: [{ definition: answers[name]! }], snippets: [], spoken: [] }), true);
	});
	it("the help level is the highest the State block called for while the step was open", () => {
		assert.equal(closeFirst("a2", (c) => { log(c, "s1", 1); })!.rec!.help, "hint");
		assert.equal(closeFirst("a3", (c) => { log(c, "s1", 1); log(c, "s1", 3); })!.rec!.help, "together");
		assert.equal(closeFirst("a4", (c) => { log(c, "s1", 4); })!.rec!.help, "shown");
		assert.equal(closeFirst("a5", (c) => { log(c, "s1", 2, 2); })!.rec!.help, "together", "two stalled turns put help one rung higher");
	});
	it("the ledger carries the help: shown records a gap and counts nothing as knowing, together is the small weight", () => {
		closeFirst("b1", (c) => { log(c, "s1", 4); });
		const shown = observationLog().find((o) => o.ref === "b1")!;
		assert.equal(shown.correct, false);
		assert.equal(shown.issue?.kind, "gap");
		closeFirst("b2", (c) => { log(c, "s1", 3); });
		const together = observationLog().find((o) => o.ref === "b2")!;
		assert.equal(together.targets[0]!.weight, 0.3);
		assert.equal(together.hinted, true);
	});
	it("closing the same step again from the same moment writes nothing new", () => {
		const { store, r, before, state } = closeFirst("c1", () => {});
		const again = closeStep({ chatStore: store }, "c1", r, "s1", before, state);
		assert.equal(again, undefined);
		assert.equal(stepRecords({ chat: "c1" }).length, 1);
		assert.equal(observationLog().filter((o) => o.ref === "c1").length, 1);
	});
	it("the lesson is finished when every core step is closed, and only then", () => {
		const r = rb();
		const s0 = initialRunbookState(r);
		assert.equal(lessonFinished(r, s0), false);
		const all = r.steps.map((s: { id: string }) => s.id);
		assert.equal(lessonFinished(r, { done: all, skipped: [] }), true);
		assert.equal(lessonFinished({ ...r, outline: [{ id: "s9", title: "x", for: "h1", minutes: 5 }] }, { done: all, skipped: [] }), false, "a named step not yet prepared is still to do");
	});
});

describe("what a help level does to knowing (bkt)", () => {
	const e = (help: "alone" | "hint" | "together" | "shown", weight = 1) => ({ correct: help !== "shown", hinted: help !== "alone", kind: "free" as const, weight, help });
	it("hint and shown leave the estimate where it was; alone raises it; together raises it by the small weight only", () => {
		assert.equal(bktStep(0.4, e("hint")), 0.4);
		assert.equal(bktStep(0.4, e("shown")), 0.4);
		const alone = bktStep(0.4, e("alone"));
		const together = bktStep(0.4, e("together", 0.3));
		assert.ok(alone > 0.4);
		assert.ok(together > 0.4 && together < alone);
	});
});

describe("how they work, from closed steps", async () => {
	const { workHabits } = await import("../src/core/step-record.ts");
	const r = (help: "alone" | "hint" | "together" | "shown", kind: string, minutes = 8, stalls = 0) => ({ help, kind, minutes, stalls });
	it("says nothing from fewer than three steps", () => assert.deepEqual(workHabits([r("alone", "decide"), r("hint", "decide")]), []));
	it("states alone-share, step time, the kind they do best and worst, and stalls", () => {
		const lines = workHabits([r("alone", "decide"), r("alone", "decide"), r("shown", "derive", 12, 2), r("together", "derive", 12, 2), r("alone", "decide")]);
		assert.match(lines[0]!, /60% were done alone, 20% needed a worked step/);
		assert.ok(lines.some((l) => /about 8 minutes|about 12 minutes/.test(l)));
		assert.ok(lines.some((l) => /most often on "decide".*least on "derive"/.test(l)));
		assert.ok(lines.some((l) => /stalled .* on 2 of those steps/.test(l)));
	});
});
