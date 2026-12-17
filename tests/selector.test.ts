/**
 * U04: the selector's candidates and priority (UNIFIED_MODEL 3.2-3.3, test cases 1, 2, 7, 9). Every number is computed
 * by hand in the test from the formulas, not read back from the code.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eigOf, methodFitFactor, rankWithHysteresis, selectCandidates, type Candidate, type SelCourse, type SelUnit } from "../src/core/selector.ts";

const NOW = new Date(Date.UTC(2026, 9, 1, 12));
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();
const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);
/** FSRS power forgetting curve, written out here on purpose. */
const R = (S: number, days: number) => 1 / (1 + days / (9 * S));

function unit(key: string, o: Partial<SelUnit> = {}): SelUnit {
	return {
		key, course: "c", requires: [], plannedMin: 20, horizons: [], sGood: 20, sAgain: 1, links: [], hasWayIn: true,
		p: 0.15, R: 1, can: 0.15, issues: [], uncertainty: 0.6, interest: 0, lastAt: at(-30), mastered: false, evidenceCount: 0, ...o,
	};
}
const course = (o: Partial<SelCourse> = {}): SelCourse => ({ slug: "c", examDate: at(12), cpi: 1, anchors: [], lastSession: [], ...o });
const run = (units: SelUnit[], o: Partial<Parameters<typeof selectCandidates>[0]> = {}) =>
	selectCandidates({ now: NOW, units, courses: [course()], person: { methodFit: {} }, ...o });
const exam = (w: number) => [{ at: at(12), w, kind: "exam" as const }];

describe("case 1: retain beats learn per minute", () => {
	// A: p 0.97, stability 2 days, last held 10 days ago: R now = 1/(1 + 10/18) = 0.642857. Exam in 12 days, W 0.1.
	const A = unit("A", { p: 0.97, S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.97 * R(2, 10), mastered: true, evidenceCount: 3, horizons: exam(0.1) });
	const B = unit("B", { horizons: exam(0.1) });
	it("retain(A) = p W [R(T|S') - R(T|S)] over 1.5 minutes", () => {
		const S2 = R(2, 10) * 20 + (1 - R(2, 10)) * 1; // 13.2142857
		const gain = 0.97 * 0.1 * (R(S2, 12) - R(2, 22));
		near(gain, 0.97 * 0.1 * (0.9083439 - 0.45), 1e-6); // R(T|S') = 1/(1 + 12/118.9286) = 0.9083439; R(T|S) = 1/(1 + 22/18) = 0.45
		const c = run([A, B]).candidates.find((x) => x.id === "retain:A")!;
		near(c.gain, gain);
		near(c.priority, gain / 1.5);
	});
	it("learn(B) = (p+ - p) W K over plannedMin / CPI plus upkeep: 0.255 x 0.1 x 0.9 over 20 + 1.5 x 2", () => {
		const c = run([A, B]).candidates.find((x) => x.id === "learn:B")!;
		near(c.gain, 0.02295);
		near(c.minutes, 23); // ceil(ln(12/3)/ln 2.5) = ceil(1.513) = 2 reviews
		near(c.priority, 0.02295 / 23);
		assert.equal(c.why, "no evidence yet");
	});
	it("so the faded unit goes first, per minute", () => {
		assert.deepEqual(run([A, B]).candidates.map((c) => c.id), ["retain:A", "learn:B"]);
		assert.equal(run([A, B]).candidates[0]!.why, "your A is fading (64%)");
	});
	it("a unit nothing rides on has no gain and no candidate", () => {
		assert.deepEqual(run([unit("Z")]).candidates, []);
	});
});

describe("case 2: the prerequisite pull", () => {
	const anchor = { at: at(2), w: 0.5, kind: "anchor" as const };
	const V = unit("V", { p: 0.3, can: 0.3, evidenceCount: 2 });
	const G = unit("G", { requires: ["V"], horizons: [anchor] });
	it("G is not offered while V's can is 0.3; V is, and carries G's need", () => {
		const res = run([G, V]);
		assert.ok(!res.candidates.some((c) => c.id === "learn:G"));
		const c = res.candidates[0]!;
		assert.equal(c.id, "learn:V");
		assert.deepEqual(c.inherited, ["G"]);
		// anchor in 2 days is nearer than 3: K = R(T | first-Good stability 3.9221) = 1/(1 + 2/(9 x 3.9221)) = 0.946372
		near(c.gain, (0.3 + 0.7 * 0.3 - 0.3) * 0.5 * R(3.9221, 2), 1e-9);
		assert.equal(c.minutes, 20 + 1.5 * Math.max(0, Math.ceil(Math.log(12 / 3) / Math.log(2.5))));
	});
	it("down a chain the need goes to the weakest blocking prerequisite and names everyone it carries", () => {
		const X = unit("X", { p: 0.2, can: 0.2 });
		const V2 = unit("V", { requires: ["X"], p: 0.5, can: 0.5, evidenceCount: 1 });
		const res = run([G, V2, X]);
		const top = res.candidates.find((c) => c.id === "learn:X")!;
		assert.deepEqual(top.inherited, ["G", "V"]);
		assert.ok(!res.candidates.some((c) => c.id === "learn:V" || c.id === "learn:G"));
		near(top.gain, (0.2 + 0.8 * 0.3 - 0.2) * 0.5 * R(3.9221, 2), 1e-9);
	});
	it("once V is at 0.6, G is offered on its own", () => {
		const res = run([G, { ...V, can: 0.6, p: 0.6 }]);
		assert.ok(res.candidates.some((c) => c.id === "learn:G"));
	});
});

describe("case 7: story continuity", () => {
	const L = unit("L", { p: 0.9, can: 0.9, mastered: false, evidenceCount: 4 });
	const eq = { horizons: exam(0.1) };
	it("two equal learn moves: the one linked to last session's unit goes first, by sigma 1.3", () => {
		const X = unit("X", { ...eq, links: ["L"] });
		const Y = unit("Y", { ...eq });
		const res = run([X, Y, L], { courses: [course({ lastSession: ["L"] })] });
		const [x, y] = ["learn:X", "learn:Y"].map((id) => res.candidates.find((c) => c.id === id)!);
		assert.deepEqual(res.candidates.filter((c) => c.kind === "learn").map((c) => c.id).slice(0, 2), ["learn:X", "learn:Y"]);
		near(x!.terms.sigma!, 1.3);
		near(y!.terms.sigma!, 1);
		near(x!.priority / y!.priority, 1.3);
	});
	it("an orphan (no held neighbour, no way in) loses 0.4 and carries an embedded bond", () => {
		const X = unit("X", { ...eq, links: ["L"] });
		const Y = unit("Y", { ...eq, hasWayIn: false });
		const res = run([X, Y, L], { courses: [course({ lastSession: ["L"] })] });
		const y = res.candidates.find((c) => c.id === "learn:Y")!;
		near(y.terms.sigma!, 0.6);
		assert.deepEqual(y.embedded, [{ kind: "bond", units: ["Y"] }]);
		assert.equal(res.candidates.find((c) => c.id === "learn:X")!.embedded, undefined);
	});
	it("a unit under the next anchor within 7 days adds 0.3 (fore); two links to last session count 0.5 (cont)", () => {
		const L2 = unit("L2", { p: 0.9, can: 0.9, evidenceCount: 4 });
		const X = unit("X", { ...eq, links: ["L", "L2"] });
		const res = run([X, L, L2], { courses: [course({ lastSession: ["L", "L2"], anchors: [{ date: at(5), units: ["X"] }] })] });
		near(res.candidates.find((c) => c.id === "learn:X")!.terms.sigma!, 1 + 0.3 * 0.5 + 0.3);
	});
	it("interest lifts within target depth only: 1 + 0.3 x interest", () => {
		const X = unit("X", { ...eq, interest: 0.5 });
		near(run([X]).candidates[0]!.terms.iota!, 1.15);
		const deep = unit("X", { ...eq, interest: 0.5, level: "explain", targetDepth: "explain" });
		near(run([deep]).candidates[0]!.terms.iota!, 1);
	});
	it("method fit multiplies the priority by this person's factor", () => {
		const X = unit("X", { ...eq });
		const plain = run([X]).candidates[0]!.priority;
		near(run([X], { person: { methodFit: { learn: 1.25 } } }).candidates[0]!.priority / plain, 1.25);
		near(methodFitFactor(5, 1.5, 1), 1.25); // (5 x 1.5 + 5 x 1) / (10 x 1)
		assert.equal(methodFitFactor(0, 9, 1), 1);
		assert.equal(methodFitFactor(100, 3, 1), 1.4);
		assert.equal(methodFitFactor(100, 0.1, 1), 0.7);
	});
});

describe("case 9: determinism and hysteresis", () => {
	const make = () => [
		unit("A", { p: 0.97, S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.97 * R(2, 10), mastered: true, evidenceCount: 3, horizons: exam(0.1) }),
		unit("B", { horizons: exam(0.1) }), unit("C", { horizons: exam(0.3), requires: ["B"] }), unit("D", { horizons: exam(0.2) }),
	];
	it("the same input gives the same output, in any order of the units", () => {
		const one = run(make());
		assert.deepEqual(run(make()), one);
		assert.deepEqual(run(make().reverse()), one);
		assert.ok(one.trace.length <= 20);
	});
	const cand = (id: string, priority: number): Candidate => ({ id, kind: "learn", units: [id], gain: 1, minutes: 1, priority, terms: {}, why: "" });
	it("a candidate 30% better does not displace the current move; one 60% better does", () => {
		const current = { move: "cur", priority: 1 };
		assert.equal(rankWithHysteresis([cand("cur", 1), cand("new", 1.3)], current)[0]!.id, "cur");
		assert.equal(rankWithHysteresis([cand("cur", 1), cand("new", 1.6)], current)[0]!.id, "new");
		assert.equal(rankWithHysteresis([cand("cur", 1), cand("new", 1.3)])[0]!.id, "new", "no current move: plain order");
	});
	it("through the selector: the current move is the one in the input, rescored", () => {
		const base = run(make()).candidates;
		const second = base[1]!;
		const res = run(make(), { current: { move: second.id, priority: second.priority } });
		const wins = base[0]!.priority >= second.priority * 1.5;
		assert.equal(res.candidates[0]!.id, wins ? base[0]!.id : second.id);
	});
});

describe("the other gains, by hand", () => {
	it("repair = 0.5 [0.5 W(u) p(u) + 0.25 sum W(v)] over unmastered dependents within two steps, 8 minutes", () => {
		const u = unit("u", { p: 0.8, can: 0.8, mastered: false, evidenceCount: 3, horizons: exam(0.1), issues: [{ kind: "misconception", text: "rows commute", status: "confirmed", item: "q1", at: at(-1) }] });
		const v1 = unit("v1", { requires: ["u"], p: 0.7, can: 0.7, evidenceCount: 2, horizons: exam(0.2) });
		const v2 = unit("v2", { requires: ["v1"], p: 0.7, can: 0.7, evidenceCount: 2, horizons: exam(0.1) });
		const v3 = unit("v3", { requires: ["u"], p: 0.97, can: 0.97, mastered: true, evidenceCount: 2, horizons: exam(0.5) });
		const c = run([u, v1, v2, v3]).candidates.find((x) => x.id === "repair:u")!;
		near(c.gain, 0.5 * (0.5 * 0.1 * 0.8 + 0.25 * (0.2 + 0.1)));
		near(c.gain, 0.0575);
		assert.equal(c.minutes, 8);
		assert.equal(c.why, 'open: "rows commute"');
	});
	it("a suspected issue is not repaired yet (it is probed)", () => {
		const u = unit("u", { p: 0.8, can: 0.8, evidenceCount: 3, horizons: exam(0.1), issues: [{ kind: "gap", text: "x", status: "suspected", item: "q", at: at(-1) }] });
		assert.ok(!run([u]).candidates.some((c) => c.kind === "repair"));
	});
	it("bond needs both ends at can >= 0.6: link learn at p 0.15 on the ends' mean W, plus half of each end's retain; 2.5 minutes", () => {
		const end = (k: string) => unit(k, { p: 0.9, S: 10, holdFrom: at(-10), R: 0.9, can: 0.81, mastered: true, evidenceCount: 3, sGood: 30, sAgain: 5, horizons: exam(0.1) });
		const ra = 0.9 * 0.1 * (R(0.9 * 30 + 0.1 * 5, 12) - R(10, 22));
		const gain = 0.255 * 0.1 * 0.9 + ra; // 0.5 ra + 0.5 rb = ra
		const res = run([end("a"), end("b")], { bonds: [{ a: "a", b: "b" }] });
		const c = res.candidates.find((x) => x.id === "bond:a|b")!;
		near(c.gain, gain);
		near(c.priority, gain / 2.5);
		assert.ok(!run([{ ...end("a"), can: 0.5 }, end("b")], { bonds: [{ a: "a", b: "b" }] }).candidates.some((x) => x.kind === "bond"));
	});
	it("tie(module) sums the module's bonds, 6.5 minutes, and gets close +0.2 when 70% of its units are begun", () => {
		const end = (k: string, module: string, idx: number) => unit(k, { module, moduleIndex: idx, p: 0.9, S: 10, holdFrom: at(-10), R: 0.9, can: 0.81, mastered: true, evidenceCount: 3, sGood: 30, sAgain: 5, horizons: exam(0.1) });
		const units = [end("a", "m2", 2), end("b", "m1", 1)];
		const res = run(units, { bonds: [{ a: "a", b: "b" }] });
		const tie = res.candidates.find((c) => c.kind === "tie")!;
		const bond = res.candidates.find((c) => c.kind === "bond")!;
		near(tie.gain, bond.gain);
		assert.equal(tie.minutes, 6.5);
		near(tie.terms.sigma!, 1.2);
	});
	it("practice = sum retain + 0.5 x W of units below transfer; expedition only when every unit is ready", () => {
		const a = unit("a", { p: 0.97, S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.97 * R(2, 10), mastered: true, evidenceCount: 3, horizons: exam(0.1), level: "apply" });
		const ret = 0.97 * 0.1 * (R(R(2, 10) * 20 + (1 - R(2, 10)), 12) - R(2, 22));
		const res = run([a], { practice: [{ id: "set1", units: ["a"], minutes: 9 }], expeditions: [{ id: "lab", units: ["a"], minutes: 30 }] });
		const p = res.candidates.find((c) => c.id === "practice:set1")!;
		near(p.gain, ret + 0.5 * 0.1);
		near(p.priority, (ret + 0.05) / 9);
		assert.ok(res.candidates.some((c) => c.id === "expedition:lab"), "can 0.624 >= 0.6: ready");
		const weak = { ...a, can: 0.5 };
		assert.ok(!run([weak], { expeditions: [{ id: "lab", units: ["a"], minutes: 30 }] }).candidates.some((c) => c.kind === "expedition"));
	});
});

describe("information gain", () => {
	it("a steady-state unit (can 0.95) is worth 0.115 bits: H(0.86) - H(0.9)", () => {
		const u = unit("s", { p: 0.95, can: 0.95 });
		const H = (x: number) => -(x * Math.log2(x) + (1 - x) * Math.log2(1 - x));
		near(eigOf("s", [u]), H(0.95 * 0.9 + 0.05 * 0.1) - H(0.9), 1e-9);
		near(eigOf("s", [u]), 0.1152, 5e-4);
	});
});
