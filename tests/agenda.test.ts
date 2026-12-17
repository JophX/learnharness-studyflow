/**
 * U05: the agenda (UNIFIED_MODEL 3.4-3.6, test cases 3-6, 8 and the opening of 3.8 / case 10). Computed by hand where it counts.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAgenda, probeOrder, type AgendaInput, type Anchor } from "../src/core/agenda.ts";
import { probeNext } from "../src/core/probe-select.ts";
import type { SelCourse, SelUnit } from "../src/core/selector.ts";

const NOW = new Date(Date.UTC(2026, 9, 1, 12));
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();
const R = (S: number, days: number) => 1 / (1 + days / (9 * S));

function unit(key: string, o: Partial<SelUnit> = {}): SelUnit {
	return {
		key, course: "c", module: "m1", moduleIndex: 1, requires: [], plannedMin: 20, horizons: [], sGood: 20, sAgain: 1, links: [], hasWayIn: true,
		p: 0.15, R: 1, can: 0.15, issues: [], uncertainty: 0.6, interest: 0, lastAt: at(-30), mastered: false, evidenceCount: 0, ...o,
	};
}
/** A unit that is held: p 0.96, begun 2 days ago, stability 30. */
const solid = (key: string, o: Partial<SelUnit> = {}) => unit(key, { p: 0.96, S: 30, holdFrom: at(-2), R: R(30, 2), can: 0.96 * R(30, 2), mastered: true, evidenceCount: 3, lastAt: at(-2), ...o });
const course = (o: Partial<SelCourse> = {}): SelCourse => ({ slug: "c", examDate: at(40), cpi: 1, anchors: [], lastSession: [], ...o });
const input = (units: SelUnit[], o: Partial<AgendaInput> = {}): AgendaInput => ({
	now: NOW, units, courses: [course()], person: { methodFit: {}, selfGradeWeight: 0.5 }, minutes: 40, channel: "screen", entry: "study", earlierSessions: 2, ...o,
});
const exam = (w: number) => [{ at: at(40), w, kind: "exam" as const }];
const probes = (a: ReturnType<typeof buildAgenda>) => a.moves.filter((m) => m.kind === "probe");

describe("case 3: a new course probes first, in probe_next's order, within 40%", () => {
	// Six skills in a chain, all at the prior 0.15.
	const chain = ["s1", "s2", "s3", "s4", "s5", "s6"].map((k, i, all) => unit(k, { requires: i ? [all[i - 1]!] : [], links: [all[i - 1], all[i + 1]].filter(Boolean) as string[] }));
	it("takes at most 16 of 40 minutes, 2 per probe, in the order probe_next gives", () => {
		const a = buildAgenda(input(chain));
		const ps = probes(a);
		assert.ok(ps.length >= 1 && ps.length <= 8, String(ps.length));
		assert.ok(ps.reduce((s, m) => s + m.minutes, 0) <= 16);
		assert.ok(ps.every((m) => m.minutes === 2));
		// probe_next on the same map, belief = can, asked growing
		const map = chain.map((u) => ({ id: u.key, prerequisites: u.requires }));
		const belief = Object.fromEntries(chain.map((u) => [u.key, u.can]));
		const expected: string[] = [];
		for (let i = 0; i < ps.length; i++) {
			const next = probeNext({ map, belief, weights: {}, asked: expected, budget: 99 });
			assert.equal(next.stop, false);
			if (!next.stop) expected.push(next.skill);
		}
		assert.deepEqual(ps.map((m) => m.units[0]), expected);
		assert.deepEqual(a.moves.slice(0, ps.length), ps, "probes come first");
	});
	it("a unit's own information at p 0.15 is 0.29 bits, above the 0.25 floor; at can 0.95 it is 0.115, below", () => {
		assert.deepEqual(probeOrder([unit("x")], ["x"], () => 0, 5), ["x"]);
		assert.deepEqual(probeOrder([solid("x", { can: 0.95 })], ["x"], () => 0, 5), []);
	});
});

describe("case 4: steady state probes nothing", () => {
	it("every can >= 0.9 with evidence: no probe moves", () => {
		const units = ["a", "b", "c", "d"].map((k) => solid(k, { p: 0.97, can: 0.95, horizons: exam(0.25) }));
		const a = buildAgenda(input(units, { minutes: 30 }));
		assert.equal(probes(a).length, 0);
	});
});

describe("case 5: after a sitting", () => {
	const resit = at(20);
	const anchor: Anchor = { kind: "exam", course: "c", id: "exam1", date: at(-1), relation: "attended", units: ["a", "b", "c", "d", "e"], graded: true, next: { date: resit, units: ["a", "b", "c", "d", "e"] } };
	const susp = (key: string, text: string) => unit(key, { p: 0.4, can: 0.4, evidenceCount: 2, horizons: [{ at: resit, w: 0.2, kind: "exam" }], issues: [{ kind: "misconception", text, status: "suspected", item: "q1", at: at(-1) }] });
	const units = [
		susp("a", "rows commute"), susp("b", "det adds"),
		solid("c", { S: 5, holdFrom: at(-3), R: R(5, 3), can: 0.96 * R(5, 3), horizons: [{ at: resit, w: 0.2, kind: "exam" }] }),
		unit("d", { horizons: [{ at: resit, w: 0.2, kind: "exam" }], plannedMin: 25 }), unit("e", { horizons: [{ at: resit, w: 0.2, kind: "exam" }], plannedMin: 25 }),
	];
	const a = buildAgenda(input(units, { anchor, minutes: 30, courses: [course({ examDate: resit, anchors: [{ date: resit, units: ["a", "b", "c", "d", "e"] }] })] }));
	it("suspected issues are probed first, with their words", () => {
		assert.deepEqual(probes(a).slice(0, 2).map((m) => m.units[0]), ["a", "b"]);
		assert.match(probes(a)[0]!.why, /suspected: "rows commute"/);
	});
	it("units that were right at the sitting are kept as retains", () => {
		assert.ok(a.moves.some((m) => m.kind === "retain" && m.units[0] === "c"));
	});
	it("what is not reached is in the leftover with the resit as need-by, ranked 1..n", () => {
		assert.ok(a.leftover.length >= 1);
		assert.ok(a.leftover.every((l) => l.needBy === resit));
		assert.deepEqual(a.leftover.map((l) => l.rank), a.leftover.map((_, i) => i + 1));
	});
});

describe("case 6: a missed lab", () => {
	const lab = at(2);
	const anchor: Anchor = { kind: "lab", course: "c", id: "lab3", date: at(-3), relation: "missed", units: ["l1", "l2", "l3", "l4", "l5"], next: { date: lab, units: ["l1", "l2", "l3", "l4", "l5"] } };
	const hs = [{ at: lab, w: 0.1, kind: "anchor" as const }];
	const labUnits = ["l1", "l2", "l3", "l4", "l5"].map((k) => unit(k, { p: 0.5, can: 0.5, evidenceCount: 3, horizons: hs, plannedMin: 20, module: "lab", lastAt: at(-1) }));
	// other things fading, tempting the selector away from the lab
	const others = ["o1", "o2", "o3", "o4", "o5", "o6"].map((k) => solid(k, { S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.96 * R(2, 10), horizons: [{ at: at(10), w: 0.2, kind: "exam" }], module: "other", moduleIndex: 0 }));
	const a = buildAgenda(input([...labUnits, ...others], { anchor, minutes: 50, courses: [course({ examDate: at(10), anchors: [{ date: lab, units: anchor.units }] })] }));
	it("at least 60% of the minutes are on the lab's units", () => {
		const total = a.moves.reduce((s, m) => s + m.minutes, 0);
		const lab = a.moves.filter((m) => m.units.some((k) => anchor.units.includes(k))).reduce((s, m) => s + m.minutes, 0);
		assert.ok(lab / total >= 0.6, `${lab} of ${total}`);
	});
	it("the leftover is ranked and dated before that lab", () => {
		assert.ok(a.leftover.length >= 1);
		assert.ok(a.leftover.every((l) => l.needBy === lab && l.minutes > 0));
		assert.deepEqual(a.leftover.map((l) => l.rank), a.leftover.map((_, i) => i + 1));
	});
	it("at most 3 new units per 25 minutes, and prerequisites come before dependents", () => {
		assert.ok(a.moves.filter((m) => m.kind === "learn").length <= 6);
		const chain = ["p1", "p2"].map((k, i) => unit(k, { requires: i ? ["p1"] : [], p: i ? 0.5 : 0.7, can: i ? 0.5 : 0.7, evidenceCount: 2, horizons: [{ at: lab, w: i ? 0.3 : 0.01, kind: "anchor" }] }));
		const b = buildAgenda(input(chain, { anchor: { ...anchor, units: ["p1", "p2"] }, minutes: 30 }));
		const order = b.moves.filter((m) => m.kind === "learn").map((m) => m.units[0]);
		if (order.includes("p1") && order.includes("p2")) assert.ok(order.indexOf("p1") < order.indexOf("p2"));
	});
});

describe("case 1b: the faded unit gets the warm-up, the new unit still gets the core", () => {
	it("a unit at R 0.64 with the exam in 12 days is retained in the warm-up; the anchored new unit is learned in the core", () => {
		const faded = solid("f", { S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.96 * R(2, 10), horizons: [{ at: at(12), w: 0.1, kind: "exam" }], links: ["n"] });
		const fresh = unit("n", { horizons: [{ at: at(12), w: 0.1, kind: "exam" }], links: ["f"], evidenceCount: 2 });
		const anchor: Anchor = { kind: "lecture", course: "c", id: "L4", date: at(1), relation: "ahead", units: ["n"] };
		const a = buildAgenda(input([faded, fresh], { anchor, minutes: 30, courses: [course({ examDate: at(12) })] }));
		const kinds = a.moves.map((m) => `${m.kind}:${m.units[0]}`);
		assert.ok(kinds.includes("retain:f") && kinds.includes("learn:n"), kinds.join(","));
		assert.ok(kinds.indexOf("retain:f") < kinds.indexOf("learn:n"), "warm-up before core");
	});
});

describe("case 8: audio", () => {
	it("every move is spoken; written practice and expeditions are not offered; self-graded answers count by selfGradeWeight", () => {
		const units = [solid("a", { S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.96 * R(2, 10), horizons: exam(0.2), level: "apply" }), unit("b", { horizons: exam(0.2), targetDepth: "apply" })];
		const a = buildAgenda(input(units, { channel: "audio", practice: [{ id: "set", units: ["a"], minutes: 9 }], expeditions: [{ id: "lab", units: ["a"], minutes: 30 }], person: { methodFit: {}, selfGradeWeight: 0.4 } }));
		assert.ok(a.moves.length > 0);
		assert.ok(a.moves.every((m) => m.spoken === true && m.method.startsWith("spoken:")));
		assert.ok(!a.moves.some((m) => m.kind === "practice" || m.kind === "expedition"));
		assert.ok(a.moves.every((m) => !/number|derive/.test(m.method)), "no written computation by voice");
		assert.equal(a.observeWeight, 0.4);
		assert.equal(buildAgenda(input(units)).observeWeight, undefined);
	});
	it("no two moves in a row use the same method", () => {
		const units = ["a", "b", "c", "d"].map((k) => unit(k, { horizons: exam(0.2) }));
		const a = buildAgenda(input(units, { minutes: 60 }));
		a.moves.forEach((m, i) => i && assert.notEqual(m.method, a.moves[i - 1]!.method));
	});
});

describe("case 10: the opening", () => {
	const g = (o: Partial<SelUnit> = {}) => unit("g", { horizons: [{ at: at(1), w: 0.3, kind: "anchor" }], plannedMin: 30, ...o });
	const base = ["f1", "f2", "f3"].map((k) => unit(k));
	const tomorrow: Anchor = { kind: "lecture", course: "c", id: "L1", date: at(1), relation: "ahead", units: ["g"] };
	const crs = course({ anchors: [{ date: at(1), units: ["g"] }] });
	it("first contact, 20 minutes, next anchor tomorrow: orient, one open question, the conflict question, at most 2 checks before any learn", () => {
		const a = buildAgenda(input([g({ requires: ["f1"] }), ...base], { anchor: tomorrow, minutes: 20, earlierSessions: 0, courses: [crs] }));
		assert.equal(a.opening!.kind, "first-contact");
		assert.equal(a.opening!.openQuestion, true);
		assert.ok(a.opening!.orientMin! >= 2 && a.opening!.orientMin! <= 5);
		assert.ok(a.opening!.conflict, "two goals, too few minutes");
		assert.equal(a.opening!.conflict!.default, a.opening!.conflict!.options[0]);
		assert.ok(a.opening!.checks!.length <= 2 && a.opening!.checks!.length >= 1);
		const firstLearn = a.moves.findIndex((m) => m.kind === "learn");
		assert.ok(a.moves.slice(0, firstLearn < 0 ? undefined : firstLearn).every((m) => m.kind === "probe"));
	});
	it("first contact, 60 minutes, no anchor soon: no conflict question and up to 3 checks (one per 10 minutes, at most 3)", () => {
		const a = buildAgenda(input(["a", "b", "c", "d", "e"].map((k) => unit(k, { horizons: exam(0.2) })), { minutes: 60, earlierSessions: 0 }));
		assert.equal(a.opening!.conflict, undefined);
		assert.equal(a.opening!.checks!.length, 3);
		assert.equal(a.opening!.entryProbe, undefined, "the entry probe is for over 60 minutes");
	});
	it("first contact, 90 minutes, anchor tomorrow, empty leftover: no conflict question; over 60 minutes the entry probe leads", () => {
		const a = buildAgenda(input([g(), ...base], { anchor: tomorrow, minutes: 90, earlierSessions: 0, courses: [crs] }));
		assert.deepEqual(a.leftover, []);
		assert.equal(a.opening!.conflict, undefined);
		assert.equal(a.opening!.entryProbe, true);
	});
	it("a later session: a re-entry only, no open question, no foundation checks", () => {
		const a = buildAgenda(input([g(), ...base], { anchor: tomorrow, minutes: 40, earlierSessions: 3, courses: [course({ anchors: crs.anchors, lastSession: ["f1"] })] }));
		assert.equal(a.opening!.kind, "reentry");
		assert.equal(a.opening!.warmup, "f1");
		assert.equal(a.opening!.openQuestion, undefined);
		assert.equal(a.opening!.checks, undefined);
	});
});

describe("entries and residual", () => {
	it("ask: no moves; checkin: a stratified sample, one per module in turn; setup: nothing yet", () => {
		const units = ["a", "b", "c", "d"].map((k, i) => solid(k, { module: i < 2 ? "m1" : "m2", lastAt: at(-i - 1) }));
		assert.deepEqual(buildAgenda(input(units, { entry: "ask" })).moves, []);
		const check = buildAgenda(input(units, { entry: "checkin", minutes: 4 }));
		assert.equal(check.moves.length, 2);
		assert.deepEqual(new Set(check.moves.map((m) => units.find((u) => u.key === m.units[0])!.module)), new Set(["m1", "m2"]));
		assert.deepEqual(buildAgenda(input(units, { entry: "setup" })).moves, []);
	});
	it("residual: a fading unit nothing in the next two days touches is booked as Reinforce minutes, per course", () => {
		const faded = solid("old", { S: 2, holdFrom: at(-10), R: R(2, 10), can: 0.96 * R(2, 10), horizons: [{ at: at(12), w: 0.3, kind: "exam" }], module: "far", moduleIndex: 0 });
		const near = unit("near", { horizons: [{ at: at(1), w: 0.2, kind: "anchor" }], evidenceCount: 3 });
		const a = buildAgenda(input([faded, near], { minutes: 6, courses: [course({ examDate: at(12), anchors: [{ date: at(1), units: ["near"] }] })] }));
		assert.ok(a.residual.minutes > 0 || a.moves.some((m) => m.units.includes("old")));
		const r = buildAgenda(input([faded, near], { entry: "reinforce", minutes: 10, courses: [course({ examDate: at(12), anchors: [{ date: at(1), units: ["near"] }] })] }));
		assert.ok(r.moves.some((m) => m.kind === "retain" && m.units[0] === "old"));
	});
	it("deterministic: same input, same agenda, whatever the order of the units", () => {
		const units = ["a", "b", "c", "d"].map((k) => unit(k, { horizons: exam(0.2) }));
		const one = buildAgenda(input(units));
		assert.deepEqual(buildAgenda(input([...units].reverse())), one);
	});
});
