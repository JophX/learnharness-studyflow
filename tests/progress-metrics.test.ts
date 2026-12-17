/** B05: engaged time, earned value and readiness (DESIGN 3.1-3.5). Expected values computed by hand (see comments). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-metrics-"));
process.env.LH_DATA_DIR = DATA;
const { engagedMinutes, idleMinutes } = await import("../src/core/engaged-time.ts");
const { computeMetrics, readiness, sessionMessage, smoothedCpi, formatMinutes } = await import("../src/core/progress-metrics.ts");
const learner = await import("../src/store/learner.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const MIN = 60_000;
const near = (a: number, b: number, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const T0 = Date.parse("2026-11-05T08:00:00Z");

describe("engaged time", () => {
	it("sums the gaps between events and cuts any gap over 10 minutes to 10", () => {
		// 0, 5, 20, 22: 5 + min(15,10) + 2 = 17
		const at = [0, 5, 20, 22].map((m) => T0 + m * MIN);
		assert.equal(engagedMinutes(at), 17);
		assert.equal(idleMinutes(at), 5);
	});
	it("takes unsorted times and ISO strings; one event, or none, is no time", () => {
		assert.equal(engagedMinutes([new Date(T0 + 4 * MIN).toISOString(), T0, T0 + 9 * MIN]), 9);
		assert.equal(engagedMinutes([T0]), 0);
		assert.equal(engagedMinutes([]), 0);
	});
});

describe("earned value", () => {
	const skills = [
		{ id: "a", plannedMin: 30, mastered: true }, { id: "b", plannedMin: 25, mastered: true }, { id: "c", plannedMin: 17, mastered: true },
		{ id: "d", plannedMin: 60, mastered: false }, { id: "e", plannedMin: 40, mastered: false },
	];
	it("5 h engaged with 72 planned minutes earned is 24%", () => {
		const m = computeMetrics({ skills, actualMin: 300 });
		assert.deepEqual([m.bac, m.ev, m.ac], [172, 72, 300]);
		near(m.cpi!, 0.24);
		near(m.cpiSmoothed, 0.62); // (72 + 300) / (300 + 300)
		near(m.etcMin, 161.29, 0.01); // (172 - 72) / 0.62
	});
	it("skills the learner already knew leave the budget and are not earned", () => {
		const m = computeMetrics({ skills: [...skills, { id: "k", plannedMin: 50, mastered: true, known: true }], actualMin: 300 });
		assert.deepEqual([m.bac, m.ev], [172, 72]);
	});
	it("the smoothed efficiency starts at par and is clamped to 0.4-1.6", () => {
		near(smoothedCpi(0, 0), 1);
		near(smoothedCpi(0, 600), 0.4); // 300 / 900 = 0.333
		near(smoothedCpi(2000, 100), 1.6); // 2300 / 400 = 5.75
		assert.equal(computeMetrics({ skills, actualMin: 0 }).cpi, undefined);
	});
	it("the schedule index is earned over what the target dates expected by now", () => {
		const dated = [
			{ id: "a", plannedMin: 60, mastered: true, targetDate: "2026-11-01" },
			{ id: "b", plannedMin: 60, mastered: false, targetDate: "2026-11-04" },
			{ id: "c", plannedMin: 60, mastered: false, targetDate: "2026-12-01" },
		];
		const m = computeMetrics({ skills: dated, actualMin: 100, now: "2026-11-05T12:00:00Z" });
		assert.equal(m.pv, 120);
		near(m.spi!, 0.5);
		assert.equal(computeMetrics({ skills, actualMin: 100 }).spi, undefined);
	});
	it("only the last 21 days of evidence and time set the smoothed efficiency", () => {
		const old = "2026-09-01T00:00:00Z";
		const m = computeMetrics({
			skills: [{ id: "a", plannedMin: 100, mastered: true, masteredAt: old }, { id: "b", plannedMin: 60, mastered: true, masteredAt: "2026-11-01T00:00:00Z" }],
			sessions: [{ at: old, engagedMin: 500 }, { at: "2026-11-01T00:00:00Z", engagedMin: 60 }],
			now: "2026-11-05T00:00:00Z",
		});
		assert.deepEqual([m.ev, m.ac], [160, 560]);
		near(m.cpiSmoothed, (60 + 300) / (60 + 300)); // the window holds 60 earned in 60 engaged
	});
});

describe("what the learner is told", () => {
	const base = { engagedMin: 300, earnedMin: 72, misses: [{ skill: "m2.k1", statement: "can row-reduce a matrix", count: 4, prerequisiteOf: ["m4.k1"] }], idleMin: 0, answers: 12, correct: 6, remainingMin: 100, etcMin: 161, subject: "Linear Algebra" };
	it("after 5 h with 72 min earned: the numbers, the cause from the misses, and an action", () => {
		const text = sessionMessage(base)!;
		assert.match(text, /5 h 00 min/);
		assert.match(text, /^Finished 1 h 12 min of planned lesson time in 5 h 00 min studied \(24%\)/);
		assert.match(text, /\nLikely cause: 4 misses on can row-reduce a matrix, which m4\.k1 assumes\.\nNext: the next lesson starts there\./);
		assert.match(text, /m4\.k1/);
		assert.match(text, /next lesson starts there/i);
		assert.match(text, /needs 2 h 41 min more, not 1 h 40 min/);
	});
	it("with nothing finished there is no \"earned 0\" number, only the time studied", () => {
		const text = sessionMessage({ ...base, earnedMin: 0 })!;
		assert.match(text, /^5 h 00 min studied; no planned lesson was finished in it\n/);
		assert.doesNotMatch(text, /earned|0%/i);
	});
	it("under 20 engaged minutes there is no number, only that it is too early", () => {
		assert.equal(sessionMessage({ ...base, engagedMin: 19 }), "Too early to say: under 20 min studied.");
		assert.match(sessionMessage({ ...base, engagedMin: 20 }), /^Finished/);
	});
	it("a good day says the plan underestimated, with the number", () => {
		const text = sessionMessage({ ...base, engagedMin: 50, earnedMin: 70, misses: [], etcMin: 100 })!;
		assert.match(text, /^Finished 1 h 10 min of planned lesson time in 50 min studied \(140%\)/);
		assert.match(text, /underestimated you/);
	});
	it("long idle gaps are named as distraction, and reading without answers as too passive", () => {
		assert.match(sessionMessage({ ...base, misses: [], idleMin: 120, answers: 40 })!, /long breaks|idle/i);
		assert.match(sessionMessage({ ...base, misses: [], idleMin: 0, answers: 1, correct: 1 })!, /answer more|too passive/i);
	});
	it("always carries a cause and an action, never only a number", () => {
		const text = sessionMessage({ ...base, misses: [], idleMin: 0, answers: 30, correct: 20, earnedMin: 100 })!;
		assert.ok(text.split("\n").length >= 2);
	});
	it("says the same thing as StudyFlow: the S05 line, readiness with its grades, the pace", () => {
		const text = sessionMessage({ ...base, engagedMin: 420, earnedMin: 310, readiness: { now: 0.48, predictedGrade: "3", targetGrade: "5" } });
		assert.match(text, /^Finished 5 h 10 min of planned lesson time in 7 h 00 min studied \(74%\)\nreadiness 48%, predicted 3, target 5\n/);
		assert.match(text, /\nLikely cause: .*\.\nNext: .*\./);
		assert.match(sessionMessage({ ...base, readiness: { now: 0.48 } }), /\nreadiness 48%\n/);
		assert.doesNotMatch(sessionMessage(base), /readiness/);
	});
	it("formats minutes the way the design writes them", () => {
		assert.deepEqual([formatMinutes(125), formatMinutes(50), formatMinutes(60), formatMinutes(5)], ["2 h 05 min", "50 min", "1 h 00 min", "5 min"]);
	});
});

describe("exam readiness", () => {
	const exam = "2026-01-14T00:00:00Z";
	const ten = new Date(Date.parse(exam) - 10 * 86_400_000).toISOString();
	const two = [
		{ id: "s1", weight: 0.6, p: 0.9, stability: 5, lastAt: ten },
		{ id: "s2", weight: 0.4, p: 0.5 },
	];
	it("matches a hand computation: sum of weight x P(known) x recall at the exam date", () => {
		// recall s1 = (1 + 10/(9*5))^-1 = 0.81818; s2 has no review data, recall 1
		// without reviews: .6*.9*.81818 + .4*.5 = .44182 + .2 = .64182; with planned reviews recall is held at 0.9: .486 + .2
		const r = readiness(two, exam)!;
		near(r.pessimistic, 0.64182, 1e-4);
		near(r.optimistic, 0.686, 1e-4);
		assert.equal(r.largestGain!.skill, "s2"); // .4*(1-.5) = .2 beats .6*(1-.9*.81818) = .158
		near(r.largestGain!.share, 0.4);
	});
	it("is not shown without exam weights (a converted v1 plan)", () => {
		assert.equal(readiness([{ id: "a", weight: 0, p: 0.9 }, { id: "b", weight: 0, p: 0.2 }], exam), undefined);
	});
});

describe("the metrics log", () => {
	it("appends one line per session to learner/metrics.jsonl and reads them back for a course", () => {
		learner.appendMetric({ folder: "c1", at: "2026-11-05T10:00:00Z", chat: "x", engagedMin: 30, ev: 20, ac: 30, bac: 100 });
		learner.appendMetric({ folder: "c2", at: "2026-11-05T11:00:00Z", chat: "y", engagedMin: 10, ev: 0, ac: 10, bac: 50 });
		learner.appendMetric({ folder: "c1", at: "2026-11-06T10:00:00Z", chat: "z", engagedMin: 40, ev: 45, ac: 70, bac: 100 });
		assert.equal(fs.readFileSync(path.join(DATA, "learner", "metrics.jsonl"), "utf8").trim().split("\n").length, 3);
		assert.deepEqual(learner.readMetrics("c1").map((m) => m.chat), ["x", "z"]);
	});
});
