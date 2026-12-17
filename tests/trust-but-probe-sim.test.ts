/**
 * Trust, but probe: a deterministic seeded simulation (user feedback, 7 Nov 2026: "not just completely trust me... probe silently,
 * not too obvious... I'll be very annoyed if the app says I don't know it"). Simulated learners hold a true mastery vector over
 * 20 skills with prerequisites and make claims in four styles. The policy is the real probe queue, at most one probe per
 * skill per session and three per session. Answers are sampled from the truth with BKT slip and guess.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BKT, traceSkill, type Evidence } from "../src/core/bkt.ts";
import { SELF_R } from "../src/core/know-check.ts";
import { CLAIM_LEVEL, PROBE_MAX, claimPairs, knowledgeView, probeQueue, reliabilityFrom, type ProbeCandidate } from "../src/core/self-report.ts";

function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const N_SKILLS = 20;
const SESSIONS = 8;
const LEARNERS = 40;
const STYLES = ["honest", "over-claimer", "under-claimer", "random"] as const;
type Style = (typeof STYLES)[number];
const clamp = (x: number) => Math.min(1, Math.max(0, x));

const claimRow = (level: number, i: number): Evidence => {
	const base = { at: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`, item: `claim-${i}`, hinted: false, source: "self-report", kind: "free" as const, weight: 0.39 };
	if (level < 0.15) return { ...base, correct: false };
	return { ...base, correct: true, level: level < 0.5 ? "recall" : level < 0.78 ? "explain" : "apply" };
};

interface Learner { prereqs: number[][]; truth: boolean[]; evidence: Evidence[][]; probes: number[] }

function makeLearner(style: Style, seed: number): Learner {
	const r = rng(seed);
	const prereqs: number[][] = [];
	const truth: boolean[] = [];
	for (let i = 0; i < N_SKILLS; i++) {
		const ps = i < 2 ? [] : [...new Set([Math.floor(r() * i), Math.floor(r() * i)])];
		prereqs.push(ps);
		truth.push(ps.every((p) => truth[p]) && r() < 0.65);
	}
	const bias = style === "over-claimer" ? 0.4 : style === "under-claimer" ? -0.3 : 0;
	const evidence = truth.map((t, i) => {
		const lvl = style === "random" ? r() : clamp((t ? 0.85 : 0.1) + bias + (r() - 0.5) * 0.1);
		return [claimRow(lvl, i)];
	});
	return { prereqs, truth, evidence, probes: [] };
}

function runSessions(L: Learner, seed: number, sessions = SESSIONS): void {
	const r = rng(seed);
	for (let s = 0; s < sessions; s++) {
		const units = new Set<number>();
		while (units.size < 5) units.add(Math.floor(r() * N_SKILLS));
		const relevant = new Set<string>();
		for (const u of units) { relevant.add(String(u)); for (const p of L.prereqs[u]!) relevant.add(String(p)); }
		const cands: ProbeCandidate[] = L.evidence.map((evidence, i) => ({ id: String(i), name: `s${i}`, view: knowledgeView({ evidence }) }));
		const queue = probeQueue(cands, { relevant });
		L.probes.push(queue.length);
		for (const c of queue) {
			const i = Number(c.id);
			const right = r() < (L.truth[i] ? 1 - BKT.slip : BKT.guess.free);
			L.evidence[i]!.push({ at: `2026-02-${String(s + 1).padStart(2, "0")}T10:00:00.000Z`, item: `p${s}:${i}`, correct: right, hinted: false, source: "probe", kind: "free", weight: 1 });
		}
	}
}

interface Row { style: Style; maeBelief: number; maeShown: number; maePrior: number; maeClaim: number; heldFalse: number; claimedFalse: number; probedFalse: number; reliability: number; probes: number; maxProbes: number }

function simulate(style: Style, sessions = SESSIONS): Row {
	let maeBelief = 0, maeShown = 0, maePrior = 0, maeClaim = 0, heldFalse = 0, claimedFalse = 0, probedFalse = 0, rel = 0, probes = 0, maxProbes = 0;
	for (let n = 0; n < LEARNERS; n++) {
		const L = makeLearner(style, 1000 + n * 7 + STYLES.indexOf(style) * 100_000);
		runSessions(L, 5000 + n, sessions);
		const r = reliabilityFrom(L.evidence.flatMap((e) => claimPairs(e)));
		rel += r;
		for (let i = 0; i < N_SKILLS; i++) {
			const v = knowledgeView({ evidence: L.evidence[i]! }, r);
			maeBelief += Math.abs(v.belief - (L.truth[i] ? 1 : 0));
			const t = L.truth[i] ? 1 : 0;
			maeShown += Math.abs(v.shown - t);
			maePrior += Math.abs(BKT.prior - t);
			maeClaim += Math.abs((v.claimed?.level ?? 0) - t);
			if (!L.truth[i] && traceSkill(BKT.prior, L.evidence[i]!).state === "mastered") heldFalse++;
			if (!L.truth[i] && (v.claimed?.level ?? 0) >= 0.5) { claimedFalse++; if (v.evidence > 0) probedFalse++; }
		}
		probes += L.probes.reduce((a, b) => a + b, 0) / L.probes.length;
		maxProbes = Math.max(maxProbes, ...L.probes);
	}
	const k = LEARNERS * N_SKILLS;
	return { style, maeBelief: maeBelief / k, maeShown: maeShown / k, maePrior: maePrior / k, maeClaim: maeClaim / k, heldFalse, claimedFalse, probedFalse, reliability: rel / LEARNERS, probes: probes / LEARNERS, maxProbes };
}

describe("trust, but probe: simulation", () => {
	const rows = STYLES.map((s) => simulate(s));
	const by = (s: Style) => rows.find((r) => r.style === s)!;

	it("prints the table", () => {
		const f = (x: number) => x.toFixed(3);
		console.log(`\ntrust-but-probe, ${LEARNERS} learners x ${N_SKILLS} skills, ${SESSIONS} sessions, prior reliability ${SELF_R}`);
		console.log("style          MAE belief MAE shown  MAE prior  MAE claim  held-false  claimed-false(probed)  reliability  probes/session  max");
		for (const r of rows) console.log(`${r.style.padEnd(14)} ${f(r.maeBelief).padStart(10)} ${f(r.maeShown).padStart(9)}  ${f(r.maePrior).padStart(9)}  ${f(r.maeClaim).padStart(9)}  ${String(r.heldFalse).padStart(10)}  ${`${r.claimedFalse} (${r.probedFalse})`.padStart(21)}  ${f(r.reliability).padStart(11)}  ${f(r.probes).padStart(14)}  ${r.maxProbes}`);
		console.log("reliability by session   " + [1, 4, 8, 16].map((n) => String(n).padStart(6)).join(""));
		for (const st of STYLES) console.log(`  ${st.padEnd(22)}` + [1, 4, 8, 16].map((n) => f(simulate(st, n).reliability).padStart(6)).join(""));
		assert.equal(rows.length, 4);
	});

	it("the fused belief beats the prior and shown for every style, nears claim accuracy for honest, stays near shown for over/random", () => {
		for (const r of rows) {
			assert.ok(r.maeBelief < r.maePrior, `${r.style} prior`);
			assert.ok(r.maeBelief <= r.maeShown + 1e-9, `${r.style} shown: ${r.maeBelief} vs ${r.maeShown}`);
		}
		assert.ok(by("honest").maeBelief < 0.12, `${by("honest").maeBelief}`);
		assert.ok(by("under-claimer").maeBelief < 0.15, `${by("under-claimer").maeBelief}`);
		for (const s of ["over-claimer", "random"] as const) assert.ok(by(s).maeBelief <= by(s).maeShown + 0.05, s);
	});

	it("honest reliability climbs clearly above over-claimers and random as sessions pass", () => {
		for (const n of [4, 8, 16]) {
			const h = simulate("honest", n).reliability;
			assert.ok(h > simulate("over-claimer", n).reliability + 0.1 && h > simulate("random", n).reliability + 0.1, `session ${n}`);
		}
		assert.ok(simulate("honest", 16).reliability > simulate("honest", 1).reliability);
	});

	it("never more than three probes in a session, and never a second on one skill", () => {
		for (const r of rows) assert.ok(r.maxProbes <= PROBE_MAX, `${r.style}: ${r.maxProbes}`);
		const L = makeLearner("over-claimer", 42);
		runSessions(L, 7);
		for (const ev of L.evidence) {
			const items = ev.filter((e) => e.source === "probe").map((e) => e.item.split(":")[0]);
			assert.equal(new Set(items).size, items.length);
		}
	});

	it("a claimed-but-false skill is never held", () => {
		for (const r of rows) assert.equal(r.heldFalse, 0, `${r.style}`);
	});

	it("probing improves the evidence-only estimate over knowing nothing", () => {
		for (const r of rows) if (r.style !== "under-claimer") assert.ok(r.maeShown < r.maePrior, `${r.style}: ${r.maeShown} vs ${r.maePrior}`);
	});

	it("probing reaches most of the false claims an over-claimer makes, and beats trusting their claims", () => {
		const o = by("over-claimer");
		assert.ok(o.probedFalse / o.claimedFalse > 0.6, `${o.probedFalse}/${o.claimedFalse}`);
		assert.ok(o.maeShown < o.maeClaim, `${o.maeShown} vs ${o.maeClaim}`);
	});

	it("learns reliability: over-claimers below honest claimers, and below the published prior in time", () => {
		assert.ok(by("over-claimer").reliability < by("honest").reliability);
		assert.ok(simulate("over-claimer", 16).reliability < SELF_R, "over-claimers fall below the published prior with enough sessions");
		assert.ok(simulate("over-claimer", 16).reliability < simulate("over-claimer", 1).reliability);
		assert.ok(by("honest").reliability > SELF_R, `${by("honest").reliability}`);
		assert.ok(by("random").reliability < by("honest").reliability);
	});

	it("is deterministic", () => {
		assert.deepEqual(simulate("over-claimer"), by("over-claimer"));
	});
});

describe("claims alone never make a skill held", () => {
	it("every style, no probing: no skill is mastered, shown stays at the prior", () => {
		for (const style of STYLES) for (let n = 0; n < 10; n++) {
			const L = makeLearner(style, 77 + n);
			for (const ev of L.evidence) {
				const t = traceSkill(BKT.prior, ev);
				assert.equal(t.state, "unknown");
				assert.equal(t.p, BKT.prior);
				assert.equal(knowledgeView({ evidence: ev }).shown, BKT.prior);
			}
		}
	});

	it("a thousand identical claims still move nothing", () => {
		const ev = Array.from({ length: 1000 }, (_, i) => claimRow(0.9, i));
		assert.equal(traceSkill(BKT.prior, ev).state, "unknown");
		assert.equal(knowledgeView({ evidence: ev }).evidence, 0);
	});
});

describe("knowledgeView and the reliability fold", () => {
	const real = (correct: boolean, i: number): Evidence => ({ at: `2026-02-0${i + 1}T10:00:00.000Z`, item: `q${i}`, correct, hinted: false, source: "quiz", kind: "free", weight: 1 });
	it("claimed, not yet shown; then shown", () => {
		const v0 = knowledgeView({ evidence: [claimRow(0.85, 0)] });
		assert.equal(v0.gap.kind, "claimed-not-shown");
		assert.equal(v0.claimed!.level, CLAIM_LEVEL.apply);
		const v1 = knowledgeView({ evidence: [claimRow(0.85, 0), real(true, 1), real(true, 2)] });
		assert.equal(v1.gap.kind, "none");
	});
	it("a claim the evidence contradicted needs less probing than a fresh one", () => {
		const fresh = knowledgeView({ evidence: [claimRow(0.85, 0)] });
		const wrong = knowledgeView({ evidence: [claimRow(0.85, 0), real(false, 1)] });
		assert.ok(wrong.gap.size < fresh.gap.size);
	});
	it("shown but under-claimed", () => {
		const v = knowledgeView({ evidence: [claimRow(0.3, 0), real(true, 1), real(true, 2), real(true, 3)] });
		assert.equal(v.gap.kind, "shown-not-claimed");
	});
	it("no pairs: exactly the published prior; pairs move it the right way", () => {
		assert.equal(reliabilityFrom([]), SELF_R);
		assert.ok(reliabilityFrom(Array(10).fill({ claimed: 0.7, right: false })) < SELF_R);
		assert.ok(reliabilityFrom(Array(10).fill({ claimed: 0.7, right: true })) > SELF_R);
	});
	it("probeQueue takes the largest gaps, at most three, only the relevant", () => {
		const c = (id: string, level: number): ProbeCandidate => ({ id, name: id, view: knowledgeView({ evidence: [claimRow(level, 0)] }) });
		const q = probeQueue([c("a", 0.4), c("b", 0.9), c("c", 0.7), c("d", 0.85), c("e", 0.8)], { relevant: new Set(["a", "b", "c", "d"]) });
		assert.deepEqual(q.map((x) => x.id), ["b", "d", "c"]);
	});
});
