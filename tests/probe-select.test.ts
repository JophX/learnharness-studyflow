/**
 * C08: which skill the course entry probe asks about next (DESIGN 4.3), chosen by code. Gains are in bits, hand-computed
 * from the constants: slip 0.1, guess 0.1, a right answer lifts a prerequisite one hop away by half of its gap to 1
 * (a quarter at two hops), a wrong one cuts a dependent one hop away by half (a quarter at two hops).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	SELF_REPORT_PRIOR, applyAnswer, baselineScore, calibrate, entropy, expectedGain, preferItem, probeNext, seedBelief,
	type ProbeSkill,
} from "../src/core/probe-select.ts";

const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
const chain: ProbeSkill[] = [
	{ id: "a", prerequisites: [] },
	{ id: "b", prerequisites: ["a"] },
	{ id: "c", prerequisites: ["b"] },
];
const flat = { a: 0.5, b: 0.5, c: 0.5 };
const ones = { a: 1, b: 1, c: 1 };

describe("information gain", () => {
	it("entropy in bits", () => {
		near(entropy(0.5), 1);
		near(entropy(0.75), 0.81128);
		near(entropy(0), 0);
	});
	it("one skill at 0.5: gain is 1 - H(0.9) = 0.531 bits", () => {
		near(expectedGain("a", [{ id: "a", prerequisites: [] }], { a: 0.5 }, { a: 1 }), 0.531004);
	});
	it("on a chain at 0.5 the middle skill wins: 0.531 + 0.1887 = 0.7197, the ends 0.6481", () => {
		near(expectedGain("b", chain, flat, ones), 0.7197);
		near(expectedGain("a", chain, flat, ones), 0.6481);
		near(expectedGain("c", chain, flat, ones), 0.6481);
		const next = probeNext({ map: chain, belief: flat, weights: ones, asked: [] });
		assert.equal(next.stop, false);
		assert.equal(next.stop === false && next.skill, "b");
	});
	it("exam weight decides: a heavy skill is asked first, and a skill already asked is not", () => {
		const w = { a: 1, b: 1, c: 10 };
		assert.equal((probeNext({ map: chain, belief: flat, weights: w, asked: [] }) as { skill: string }).skill, "c");
		// After a right answer on c the belief is a .625, b .75, c .9. Hand: b = 0.4123 + 0.181 = 0.593, a = 0.502 (b's term clamps at 0).
		const after = applyAnswer(chain, flat, "c", true);
		assert.equal((probeNext({ map: chain, belief: after, weights: w, asked: ["c"] }) as { skill: string }).skill, "b");
		// On the flat belief with c asked, a and b tie at 0.625 (c is measured, so it adds nothing); the first in the map wins.
		near(expectedGain("a", chain, flat, w, ["c"]), expectedGain("b", chain, flat, w, ["c"]));
	});
	it("a skill already known for sure is not worth asking about", () => {
		const r = probeNext({ map: chain, belief: { a: 0.5, b: 0.999, c: 0.999 }, weights: ones, asked: [] });
		assert.equal(r.stop === false && r.skill, "a");
	});
});

describe("what an answer does", () => {
	it("right: the skill goes to 0.9, its prerequisites rise, dependents stay", () => {
		const b = applyAnswer(chain, flat, "b", true);
		near(b.b!, 0.9);
		near(b.a!, 0.75);
		near(b.c!, 0.5);
		near(applyAnswer(chain, flat, "c", true).a!, 0.625);
	});
	it("wrong: the skill goes to 0.1, its dependents fall, prerequisites stay", () => {
		const b = applyAnswer(chain, flat, "b", false);
		near(b.b!, 0.1);
		near(b.c!, 0.25);
		near(b.a!, 0.5);
		near(applyAnswer(chain, flat, "a", false).c!, 0.375);
	});
});

describe("tagged exam items", () => {
	const items = {
		a: [
			{ id: "2023:1a", points: 10, text: "long", seen: false },
			{ id: "2023:2a", points: 5, text: "short", seen: false },
			{ id: "2022:1a", points: 2, text: "seen before", seen: true },
		],
	};
	it("takes an item not seen before, the smaller one", () => {
		assert.equal(preferItem("a", items)?.id, "2023:2a");
		assert.equal(preferItem("zzz", items), undefined);
		assert.equal(preferItem("a", { a: [{ id: "x", points: 3, text: "t", seen: true }] }), undefined, "a seen item is not asked as a fresh one");
	});
	it("of two equal skills the one with an exam item is asked", () => {
		const two: ProbeSkill[] = [{ id: "x", prerequisites: [] }, { id: "y", prerequisites: [] }];
		const r = probeNext({ map: two, belief: { x: 0.5, y: 0.5 }, weights: { x: 1, y: 1 }, asked: [], items: { y: [{ id: "i", points: 5, text: "t", seen: false }] } });
		assert.equal(r.stop === false && r.skill, "y");
		assert.equal(r.stop === false && r.item?.id, "i");
	});
});

describe("self-report and its calibration", () => {
	it("seeds 0.1 / 0.35 / 0.65, and 0.15 for a skill not reported on in a new course", () => {
		assert.deepEqual(SELF_REPORT_PRIOR, { never: 0.1, seen: 0.35, can: 0.65 });
		const b = seedBelief(chain, { a: "can", b: "seen", c: "never" });
		assert.deepEqual([b.a, b.b, b.c], [0.65, 0.35, 0.1]);
		assert.equal(seedBelief(chain, {}).a, 0.15);
	});
	it("a failed or running course starts from what the last exam showed, not from zero", () => {
		near(seedBelief(chain, {}, { status: "failed", lastScore: 0.4 }).a!, 0.35);
		near(seedBelief(chain, {}, { status: "in-progress" }).a!, 0.3);
		assert.equal(seedBelief(chain, {}, { status: "new" }).a, 0.15);
		assert.equal(seedBelief(chain, { a: "can" }, { status: "failed", lastScore: 0.4 }).a, 0.65, "their own report still wins");
	});
	it("overrating is learned from the checked claims and discounts the rest; underrating changes nothing", () => {
		const claims = [true, false, false, false].map((correct) => ({ level: "can" as const, correct }));
		near(calibrate(claims).can!, (1 + 0.65 * 2) / 6);
		const b = seedBelief(chain, { a: "can", b: "can", c: "never" }, undefined, calibrate(claims));
		near(b.a!, 0.38333);
		assert.equal(b.c, 0.1);
		const modest = calibrate([true, true, true].map((correct) => ({ level: "can" as const, correct })));
		assert.equal(seedBelief(chain, { a: "can" }, undefined, modest).a, 0.65, "never raised above the stated prior");
	});
});

describe("the baseline", () => {
	it("is the exam-weighted mean belief, as the share of exam points you would get today", () => {
		near(baselineScore({ a: 0.5, b: 0.9, c: 0.1 }, { a: 1, b: 2, c: 1 }), (0.5 + 1.8 + 0.1) / 4);
		assert.equal(baselineScore({}, {}), 0);
	});
});
