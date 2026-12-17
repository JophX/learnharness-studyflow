/** Retention follows evidence: concepts enter by what the learner showed, are due before they fade or are needed, and nothing is added by hand. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-retention-"));
process.env.LH_DATA_DIR = DATA;
const { retentionPlan, enters, RETAIN_MIN_P } = await import("../src/core/retention.ts");
const { observe } = await import("../src/store/observe.ts");
const { CLAIM_SOURCE } = await import("../src/core/bkt.ts");
const { retentionInputs } = await import("../src/server/retention.ts");
const { setRetentionChoice } = await import("../src/store/retention-choice.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const DAY = 86_400_000;
const now = new Date(2026, 10, 6, 12, 0, 0);
const ago = (d: number) => new Date(now.getTime() - d * DAY).toISOString();
const base = (name: string, over: Record<string, unknown> = {}) => ({
	name, folders: ["cg"], p: 0.8, hold: { stability: 4, from: ago(1) }, hasHistory: false, evidenced: true, needs: [], courseOver: false, dependents: 0, ...over,
});
const planOf = (...i: ReturnType<typeof base>[]) => retentionPlan(i as never, now);

describe("what enters retention", () => {
	it("evidence enters; a self-report alone does not; neither does a weak p", () => {
		assert.equal(enters(base("a") as never), true);
		assert.equal(enters(base("b", { evidenced: false }) as never), false, "a claim is a prior, not an answer");
		assert.equal(enters(base("c", { p: RETAIN_MIN_P - 0.1 }) as never), false);
		assert.equal(enters(base("d", { evidenced: false, p: 0.3, hasHistory: true }) as never), true, "past reviews are kept");
		assert.equal(enters(base("e", { folders: [] }) as never), false, "background notes are no course concepts");
	});

	it("from the ledger: a right answer enters, a claim does not, a background concept never does", () => {
		const ask = (unit: string, source: string, correct = true) =>
			observe({ at: ago(1), item: `${unit}-${source}`, source, correct, targets: [{ folder: "@concept", unit, role: "primary", weight: 1 }] });
		ask("shown", "probe"); ask("shown", "probe2"); ask("claimed", CLAIM_SOURCE); ask("bg", "probe"); ask("bg", "probe2");
		const entry = (name: string, folders: string[], docs: string[] = ["d1"]) => [name, { name, folders, docs, state: "learning", lessons: [], sessions: [], notes: [], links: [] }] as const;
		const index = new Map([entry("shown", ["cg"]), entry("claimed", ["cg"]), entry("bg", [])]) as never;
		const inputs = retentionInputs(index, now);
		const names = inputs.filter((i) => enters(i)).map((i) => i.name);
		assert.deepEqual(names, ["shown"]);
		assert.equal(inputs.some((i) => i.name === "bg"), false);
		assert.equal(retentionPlan(inputs, now).due.length + retentionPlan(inputs, now).upcoming.length + retentionPlan(inputs, now).later, 1);
	});
});

describe("due, in order", () => {
	it("due when recall has fallen to the target; not before", () => {
		const p = planOf(base("fresh", { hold: { stability: 4, from: ago(0.1) } }), base("old", { hold: { stability: 4, from: ago(9) } }));
		assert.deepEqual(p.due.map((d) => d.name), ["old"]);
		assert.match(p.due[0]!.why, /Fading \(\d+% recalled\)/);
	});
	it("risk times importance: exam closeness and what builds on it come first", () => {
		const p = planOf(
			base("plain", { hold: { stability: 2, from: ago(10) } }),
			base("exam", { hold: { stability: 2, from: ago(10) }, examInDays: 3 }),
			base("base", { hold: { stability: 2, from: ago(10) }, dependents: 6 }),
		);
		assert.equal(p.due[2]!.name, "plain");
		assert.deepEqual(new Set(p.due.slice(0, 2).map((d) => d.name)), new Set(["exam", "base"]));
	});
	it("fades before it is needed: due now, with the work and date as the reason", () => {
		const need = { date: "2026-11-10", what: "Lab 2" };
		const p = planOf(base("lab", { hold: { stability: 4, from: ago(0.5) }, needs: [need] }), base("far", { hold: { stability: 4, from: ago(0.5) }, needs: [{ date: "2026-12-30", what: "Final" }] }));
		assert.deepEqual(p.due.map((d) => d.name), ["lab"]);
		assert.match(p.due[0]!.why, /you need it for Lab 2 on 10 November/);
	});
	it("coming up: fades within a week", () => {
		const p = planOf(base("soon", { hold: { stability: 4, from: ago(2) } }), base("later", { hold: { stability: 40, from: ago(1) } }));
		assert.deepEqual(p.upcoming.map((d) => d.name), ["soon"]);
		assert.equal(p.later, 1);
		assert.ok(p.nextDue);
	});
});

describe("forgetting and still relevant (rule 41)", () => {
	const old = { hold: { stability: 4, from: ago(20) } };
	it("fading after the course is over is a warning, not a due item", () => {
		const p = planOf(base("done", { ...old, courseOver: true }), base("live", old));
		assert.deepEqual(p.fading.map((d) => d.name), ["done"]);
		assert.deepEqual(p.due.map((d) => d.name), ["live"]);
	});
	it("keep it puts it back in due; let it fade removes it from everything", () => {
		assert.deepEqual(planOf(base("done", { ...old, courseOver: true, decision: "keep" })).due.map((d) => d.name), ["done"]);
		const p = planOf(base("done", { ...old, courseOver: true, decision: "fade" }));
		assert.equal(p.due.length + p.fading.length + p.upcoming.length, 0);
	});
	it("the choice is stored", async () => {
		const { retentionChoices } = await import("../src/store/retention-choice.ts");
		setRetentionChoice("x", "keep");
		assert.equal(retentionChoices().x, "keep");
	});
});

describe("empty state", () => {
	it("no evidence: nothing due, upcoming or fading", () => {
		const p = planOf();
		assert.deepEqual([p.due, p.upcoming, p.fading, p.later, p.nextDue], [[], [], [], 0, undefined]);
	});
});

describe("review cards", () => {
	it("the date is plain", async () => {
		const { plainDate } = await import("../src/core/retention.ts");
		assert.equal(plainDate("2027-01-11"), "11 January");
	});
	it("a card with no answer is never shown, one with any answer is", async () => {
		const { hasAnswer } = await import("../src/core/retention.ts");
		assert.equal(hasAnswer({ definitions: [], snippets: [], spoken: [] }), false);
		assert.equal(hasAnswer({ definitions: [], snippets: [], spoken: [], partner: { how: " " } }), false);
		assert.equal(hasAnswer({ definitions: [], snippets: [{}], spoken: [] }), true);
		assert.equal(hasAnswer({ definitions: [{}], snippets: [], spoken: [] }), true);
	});
});
