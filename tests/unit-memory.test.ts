/**
 * U02b: memory is a fold of the same evidence. FSRS per unit, Can = p x R.
 * A spaced retrieval is the unit's first observation of the local day; right and unhinted is Good, hinted Hard, wrong Again;
 * a weight below 1 moves the card that share of the way (E11). Readiness reads the unit's own stability.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-unitmem-"));
process.env.LH_DATA_DIR = DATA;
const { observe } = await import("../src/store/observe.ts");
const { skillRecord, unitCan } = await import("../src/store/learner.ts");
const review = await import("../src/store/review.ts");
const { migrateCards, readinessSkill } = await import("../src/store/unit-memory.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { readiness } = await import("../src/core/progress-metrics.ts");

const DAY = 86_400_000;
const t0 = new Date(2026, 9, 1, 12, 0, 0);
const day = (n: number, hour = 12) => new Date(2026, 9, 1 + n, hour, 0, 0);
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const ask = (unit: string, at: Date, correct = true, extra: Record<string, unknown> = {}) =>
	observe({ at: at.toISOString(), item: `${unit}-${at.getTime()}`, source: "probe", correct, targets: [{ folder: "@concept", unit, role: "primary", weight: 1 }], ...extra });

describe("unit memory", () => {
	it("two right answers on one day make one FSRS review", () => {
		ask("alpha", day(0, 9));
		ask("alpha", day(0, 15));
		const mem = skillRecord("@concept", "alpha")!.mem!;
		assert.equal(mem.card.reps, 1);
		assert.equal(mem.log.length, 1);
		assert.equal(skillRecord("@concept", "alpha")!.evidence.length, 2, "both answers are still evidence");
	});

	it("a Good first review has FSRS's first stability; a hint is Hard; a wrong answer is Again", () => {
		ask("good", day(0));
		ask("hard", day(0), true, { hinted: true });
		ask("again", day(0), false);
		const s = (u: string) => skillRecord("@concept", u)!.mem!.card.stability;
		assert.ok(Math.abs(s("good") - 3.9221) < 1e-3, `good ${s("good")}`);
		assert.ok(s("hard") < s("good") && s("again") < s("hard"), `${s("again")} < ${s("hard")} < ${s("good")}`);
		assert.deepEqual(skillRecord("@concept", "again")!.mem!.log.map((l) => l.grade), [1]);
	});

	it("a bridge success moves stability halfway to what a full review gives", () => {
		ask("beta", day(0));
		const old = skillRecord("@concept", "beta")!.mem!.card.stability;
		ask("full", day(0));
		ask("full", day(10));
		const full = skillRecord("@concept", "full")!.mem!.card.stability;
		observe({ at: day(10).toISOString(), item: "beta-bridge", source: "bridge", correct: true, targets: [{ folder: "@concept", unit: "beta", role: "primary", weight: 0.5 }] });
		const half = skillRecord("@concept", "beta")!.mem!.card.stability;
		assert.ok(Math.abs(half - (old + 0.5 * (full - old))) < 1e-6, `${half} vs ${(old + full) / 2}`);
	});

	it("solid still needs 21 days of stability: spaced Goods get there, a fresh Good does not", async () => {
		let at = day(-40);
		const states: string[] = [];
		for (let i = 0; i < 4; i++) {
			const r = await review.gradeConcept("spaced", 3, at);
			states.push(review.reviewHeld("spaced")!.held);
			at = new Date(r.due);
		}
		assert.equal(states[0], "learning");
		assert.equal(states.at(-1), "solid", states.join(" > "));
		assert.ok(states.indexOf("solid") >= 2);
	});

	it("review.ts is a view: a graded concept is a unit with an observation behind it", async () => {
		await review.gradeConcept("viewed", 4, day(0));
		const rec = skillRecord("@concept", "viewed")!;
		assert.equal(rec.evidence[0]!.source, "card");
		assert.deepEqual(rec.mem!.log.map((l) => l.grade), [4]);
		assert.equal(review.reviewOf("viewed", day(0))!.lastGrade, 4);
		assert.ok(review.allReviews(day(0)).has("viewed"));
	});

	it("Can is p x R: p within a percent on the day, lower ten days later", () => {
		ask("gamma", day(0));
		ask("gamma", day(0, 18));
		const p = skillRecord("@concept", "gamma")!.p;
		assert.ok(unitCan("@concept", "gamma", day(0, 12))! === p, "R is 1 at the moment of the review");
		assert.ok(unitCan("@concept", "gamma", day(0, 19))! > 0.99 * p);
		const later = unitCan("@concept", "gamma", day(10))!;
		assert.ok(later < p && later > 0, `${later} < ${p}`);
	});

	it("readiness for a skill last answered right 10 days ago is below 1", () => {
		ask("delta", day(0));
		ask("delta", day(1));
		ask("delta", day(2));
		const rec = skillRecord("@concept", "delta")!;
		const sk = readinessSkill(rec)!;
		assert.ok(sk.stability > 0 && sk.lastAt);
		const r = readiness([{ id: "delta", weight: 1, p: 1, ...sk }], day(12).getTime())!;
		assert.ok(r.pessimistic < 1 && r.pessimistic > 0.5, String(r.pessimistic));
		const noMem = readiness([{ id: "delta", weight: 1, p: 1 }], day(12).getTime())!;
		assert.equal(noMem.pessimistic, 1);
	});

	it("before the first spaced retrieval a taught-and-answered skill still forgets, from its last right answer", () => {
		observe({ at: day(0).toISOString(), item: "teach-1", source: "teacher", correct: true, targets: [{ folder: "@concept", unit: "epsilon", role: "primary", weight: 0.3 }] });
		const rec = skillRecord("@concept", "epsilon")!;
		assert.equal(rec.mem, undefined, "a weak teaching signal does not start a card");
		const sk = readinessSkill(rec)!;
		assert.ok(Math.abs(sk.stability - 3.9221) < 1e-3);
		assert.equal(sk.lastAt, day(0).toISOString());
	});
});

describe("migration of cards.json", () => {
	it("replays every logged grade and keeps the due dates within one day", async () => {
		const fixture: Record<string, unknown> = {};
		const logs: Record<string, [number, number][]> = { "old one": [[0, 3], [4, 3], [15, 2]], "old two": [[0, 1], [1, 3]], "old three": [[2, 4]] };
		// Build the "before" cards.json with the same scheduler the old store used, so the due dates are the real ones.
		const { DefaultScheduler, Rating } = await import("ts-fsrs");
		const sched = await DefaultScheduler({ enableFuzz: false, desiredRetention: 0.9 });
		const rate = { 1: Rating.Again, 2: Rating.Hard, 3: Rating.Good, 4: Rating.Easy } as const;
		const dues: Record<string, string> = {};
		for (const [name, steps] of Object.entries(logs)) {
			let card: any = sched.newCard({ now: day(steps[0]![0]) });
			for (const [d, g] of steps) card = sched.review({ card, grade: rate[g as 1 | 2 | 3 | 4], now: day(d) }).card;
			dues[name] = new Date(card.dueAt).toISOString();
			fixture[name] = { card: JSON.parse(JSON.stringify(card)), log: steps.map(([d, g]) => ({ at: day(d).toISOString(), grade: g })) };
		}
		fs.mkdirSync(path.join(DATA, "review"), { recursive: true });
		const file = path.join(DATA, "review", "cards.json");
		fs.writeFileSync(file, JSON.stringify(fixture));
		const before = fs.readFileSync(file, "utf8");

		const out = await migrateCards();
		assert.equal(out.migrated, 3);
		for (const [name, steps] of Object.entries(logs)) {
			const rec = skillRecord("@concept", name)!;
			assert.deepEqual(rec.mem!.log.map((l) => l.grade), steps.map(([, g]) => g), `${name}: every grade kept`);
			assert.ok(Math.abs(Date.parse(review.reviewOf(name)!.due) - Date.parse(dues[name]!)) <= DAY, `${name}: due ${review.reviewOf(name)!.due} vs ${dues[name]}`);
		}
		assert.equal(fs.readFileSync(file, "utf8"), before, "cards.json is kept untouched as a backup");
		assert.equal((await migrateCards()).migrated, 0, "running it twice adds nothing");
	});
});

describe("the other doors", () => {
	it("a practice conclude is an observation on the concept of each target; dismissed says nothing", async () => {
		const { concludeTool, createPracticeGate } = await import("../src/agent/tools/practice.ts");
		const messages: any[] = [
			{ id: "m1", role: "assistant", content: [{ type: "toolCall", id: "call_p1", name: "problem", arguments: { statement: "s", mode: "recall", target: ["n1"] } }], timestamp: 1 },
			{ id: "m2", role: "toolResult", toolCallId: "call_p1", toolName: "problem", content: [{ type: "text", text: "Problem posed" }], details: null, isError: false, timestamp: 2 },
		];
		const nodes = () => [{ id: "n1", name: "Chain Rule" }];
		const ctx = { chatId: "c1", chatStore: { getChat: () => ({ messages }) } as any };
		const run = (outcome: string) => concludeTool(createPracticeGate(ctx), nodes).execute("call_c", { outcome, verdict: "v", rung: null, missClass: null, retest: false } as never);
		await run("dismissed");
		assert.equal(skillRecord("@concept", "chain rule"), undefined);
		await run("solvedWithHints");
		const rec = skillRecord("@concept", "chain rule")!;
		assert.equal(rec.evidence[0]!.source, "practice");
		assert.equal(rec.evidence[0]!.hinted, true);
		assert.deepEqual(rec.mem!.log.map((l) => l.grade), [2], "hinted is Hard");
	});

	it("a probe answer is an observation on the skill's unit (source probe)", async () => {
		const { probeNextTool } = await import("../src/agent/tools/probe.ts");
		const dir = path.join(DATA, "exams", "pf");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ skills: [{ id: "m1.k1", name: "A", prerequisites: [] }, { id: "m1.k2", name: "B", prerequisites: ["m1.k1"] }] }));
		const tool = probeNextTool({ folder: "pf" }).probe_next!;
		await tool.execute("c1", { selfReport: {} } as never);
		await tool.execute("c2", { answered: { skill: "m1.k1", correct: true } } as never);
		const rec = skillRecord("pf", "m1.k1")!;
		assert.equal(rec.evidence[0]!.source, "probe");
		assert.equal(rec.mem!.log[0]!.grade, 3);
	});
	it("mind_note held is a half-weight teacher observation on the concept unit (U03)", async () => {
		const { mindTools } = await import("../src/agent/tools/mind.ts");
		const messages = [{ role: "assistant", content: [{ type: "text", text: "How does a held probe work?" }], timestamp: 1 }, { role: "user", content: "a held probe waits", timestamp: 2 }];
		const tools = mindTools({ chatId: "c", chatStore: { getChat: () => ({ messages }), setFolder() {}, patchChat() {}, listChats: () => [] } as never });
		await tools.mind_note!.execute("n1", { kind: "known", said: "a held probe waits", means: "y", concepts: "held probe", topic: "t", held: "shaky" } as never);
		const rec = skillRecord("@concept", "held probe")!;
		// After a question the verdict on a concept they named is the one judged row (core/note-rows.ts); no claim beside it.
		const teacher = rec.evidence.filter((e) => e.source === "teacher");
		assert.equal(teacher.length, 1);
		assert.deepEqual([teacher[0]!.source, teacher[0]!.correct, teacher[0]!.weight], ["teacher", false, 0.5]);
	});
	it("nextStabilities (U06): a new unit gets first-Good stability, a held one grows on Good and falls on Again", async () => {
		const { nextStabilities } = await import("../src/store/unit-memory.ts");
		const fresh = nextStabilities(undefined, t0);
		assert.ok(Math.abs(fresh.sGood - 3.9221) < 1e-3, String(fresh.sGood));
		assert.ok(fresh.sAgain < fresh.sGood);
		ask("ns unit", t0);
		const mem = skillRecord("@concept", "ns unit")!.mem!;
		const later = nextStabilities(mem, day(4));
		assert.ok(later.sGood > mem.card.stability, "Good grows stability");
		assert.ok(later.sAgain < mem.card.stability, "Again lowers it");
	});
});
