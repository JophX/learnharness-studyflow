/**
 * U04: the selector's candidates and priority, pure (UNIFIED_MODEL 3.1-3.3). Same input, same output.
 * Each candidate move has a gain dJ (the rise in expected exam score it buys, over the horizons that matter), a cost in
 * minutes, and a priority = gain x story x interest x method-fit / minutes. src/core/agenda.ts assembles an agenda from these.
 * Constants are the design's first values; they are tuned from agenda-log.jsonl after real use (U04 design pass).
 */
import { LEVELS, type Level } from "./bkt.ts";
import { expectedGain, type Belief, type ProbeSkill } from "./probe-select.ts";
import { recallAt } from "./progress-metrics.ts";
import { FIRST_GOOD_STABILITY_DAYS, type UnitState } from "./unit-state.ts";

const DAY = 86_400_000;

export const SELECTOR = {
	/** One section with its activity counts as two BKT practices at learn 0.15: p+ = p + (1 - p) x this. */
	learnLift: 0.3,
	/** The system keeps a memory this far from the horizon: K = this. */
	keepFactor: 0.9,
	keepDays: 3,
	/** Prerequisites must be at least this well known before a unit is offered (zone of proximal development). */
	readyCan: 0.6,
	/** Upkeep: minutes per review needed to carry a new memory to the exam, reviews spaced by this ratio from keepDays. */
	upkeepMinPerReview: 1.5,
	upkeepRatio: 2.5,
	retainMin: 1.5,
	repairMin: 8,
	bondMin: 2.5,
	tieMin: 6.5,
	/** A candidate must beat the current move by this share to take its place. */
	hysteresis: 0.5,
	storyMin: 0.5,
	storyMax: 1.6,
	phiMin: 0.7,
	phiMax: 1.4,
	traceSize: 20,
} as const;

export type MoveKind = "learn" | "retain" | "repair" | "bond" | "probe" | "practice" | "tie" | "expedition";

export interface Horizon {
	/** ISO date of the exam or anchor this weight is for. */
	at: string;
	/** Share of the exam points (or the anchor's need) riding on the unit then. */
	w: number;
	kind: "exam" | "anchor";
}

/** A unit as the selector sees it: U03's state plus what the IO layer knows of the plan. */
export interface SelUnit extends UnitState {
	key: string;
	name?: string;
	course: string;
	module?: string;
	/** Order of the module in the plan; a tie covers a module and the one before. */
	moduleIndex?: number;
	requires: string[];
	plannedMin: number;
	horizons: Horizon[];
	/** ts-fsrs's next stability after Good and after Again, precomputed by the IO layer. */
	sGood: number;
	sAgain: number;
	/** Neighbours in the knowledge graph (requires both ways, concept links), by unit key. */
	links: string[];
	/** The material gives a way in (a problem that makes the idea necessary). */
	hasWayIn?: boolean;
}
export interface SelCourse {
	slug: string;
	examDate?: string;
	/** Cost performance index: earned over actual minutes. */
	cpi: number;
	anchors: { date: string; units: string[] }[];
	/** Unit keys of this course's last session. */
	lastSession: string[];
}
export interface Bond { a: string; b: string; /** The link unit's key, when it exists. */ link?: string }
export interface Bundle { id: string; units: string[]; minutes: number }

export interface SelectorInput {
	now: Date;
	units: SelUnit[];
	courses: SelCourse[];
	person: { methodFit: Partial<Record<MoveKind, number>>; selfGradeWeight?: number; depthBudgetLeftMin?: Record<string, number> };
	bonds?: Bond[];
	practice?: Bundle[];
	expeditions?: Bundle[];
	current?: { move: string; priority: number };
}

export interface Candidate {
	id: string;
	kind: MoveKind;
	units: string[];
	gain: number;
	minutes: number;
	priority: number;
	terms: Record<string, number>;
	why: string;
	/** Anchored or exam units whose need this move carries (prerequisite pull). */
	inherited?: string[];
	embedded?: { kind: "bond" | "retain"; units: string[] }[];
}
export interface Selection {
	/** All candidates, best first (hysteresis applied). */
	candidates: Candidate[];
	trace: { move: string; priority: number; terms: Record<string, number> }[];
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const label = (u: SelUnit) => u.name ?? u.key;

/** The method-fit factor of 3.3: this person's gain per minute for the method (g over n tries) against the mean, shrunk toward 1. */
export function methodFitFactor(n: number, g: number, mean: number): number {
	if (!(mean > 0)) return 1;
	const phi = (n * g + 5 * mean) / ((n + 5) * mean);
	return Math.min(SELECTOR.phiMax, Math.max(SELECTOR.phiMin, phi));
}

/** Each unit's horizons after the prerequisite pull: an unready unit's need flows to its weakest prerequisite. */
export function effectiveHorizons(units: readonly SelUnit[]): { horizons: Map<string, Horizon[]>; inherited: Map<string, string[]> } {
	const byKey = new Map(units.map((u) => [u.key, u]));
	const depth = new Map<string, number>();
	const depthOf = (key: string, seen: Set<string>): number => {
		const known = depth.get(key);
		if (known !== undefined) return known;
		if (seen.has(key)) return 0;
		seen.add(key);
		const d = 1 + Math.max(-1, ...(byKey.get(key)?.requires ?? []).filter((q) => byKey.has(q)).map((q) => depthOf(q, seen)));
		depth.set(key, d);
		return d;
	};
	for (const u of units) depthOf(u.key, new Set());
	const horizons = new Map<string, Horizon[]>(units.map((u) => [u.key, u.horizons.map((h) => ({ ...h }))]));
	const inherited = new Map<string, string[]>();
	// Dependents first, so a chain of unready units hands the need all the way down.
	for (const u of [...units].sort((a, b) => depth.get(b.key)! - depth.get(a.key)! || (a.key < b.key ? -1 : 1))) {
		const blocking = u.requires.map((q) => byKey.get(q)).filter((q): q is SelUnit => !!q && q.can < SELECTOR.readyCan);
		if (!blocking.length) continue;
		const weakest = blocking.sort((a, b) => a.can - b.can || (a.key < b.key ? -1 : 1))[0]!;
		const mine = horizons.get(u.key)!;
		const theirs = horizons.get(weakest.key)!;
		for (const h of mine) {
			const same = theirs.find((x) => x.at === h.at && x.kind === h.kind);
			if (same) same.w += h.w; else theirs.push({ ...h });
		}
		inherited.set(weakest.key, [...new Set([...(inherited.get(weakest.key) ?? []), u.key, ...(inherited.get(u.key) ?? [])])].sort());
	}
	return { horizons, inherited };
}

const keep = (T: number, now: number) => ((T - now) / DAY >= SELECTOR.keepDays ? SELECTOR.keepFactor : recallAt(FIRST_GOOD_STABILITY_DAYS, new Date(now).toISOString(), T));

/** learn(u): (p+ - p) x sum_h W_h K(T_h). */
export function learnGain(u: Pick<SelUnit, "p">, hs: readonly Horizon[], now: number): number {
	const pPlus = u.p + (1 - u.p) * SELECTOR.learnLift;
	return (pPlus - u.p) * sum(hs.filter((h) => Date.parse(h.at) > now).map((h) => h.w * keep(Date.parse(h.at), now)));
}
/** retain(u): p x sum_h W_h [R(T_h | S') - R(T_h | S)], S' = R(now) sGood + (1 - R(now)) sAgain. */
export function retainGain(u: Pick<SelUnit, "p" | "R" | "S" | "holdFrom" | "sGood" | "sAgain">, hs: readonly Horizon[], now: number): number {
	if (!u.S || !u.holdFrom) return 0;
	const at = new Date(now).toISOString();
	const S2 = u.R * u.sGood + (1 - u.R) * u.sAgain;
	return u.p * sum(hs.filter((h) => Date.parse(h.at) > now).map((h) => h.w * Math.max(0, recallAt(S2, at, Date.parse(h.at)) - recallAt(u.S!, u.holdFrom!, Date.parse(h.at)))));
}
/** Minutes to learn a unit: planned minutes over the course's CPI, plus the upkeep reviews that carry it to the exam. */
export function learnMinutes(u: Pick<SelUnit, "plannedMin">, cpi: number, daysToExam: number | undefined): number {
	const upkeep = daysToExam === undefined ? 0 : SELECTOR.upkeepMinPerReview * Math.max(0, Math.ceil(Math.log(daysToExam / SELECTOR.keepDays) / Math.log(SELECTOR.upkeepRatio)));
	return u.plannedMin / (cpi > 0 ? cpi : 1) + upkeep;
}
/** repair: 0.5 x [0.5 W(u) p(u) + 0.25 sum W(v)] over unmastered units v that need u within two steps. */
export function repairGain(wU: number, p: number, wDependents: readonly number[]): number {
	return 0.5 * (0.5 * wU * p + 0.25 * sum(wDependents));
}

const levelBelowTransfer = (l: Level | undefined) => (l === undefined ? true : LEVELS.indexOf(l) < LEVELS.indexOf("transfer"));

/** Expected information gain, in bits, of probing one unit: C08's expectedGain with belief = can and weights = W. */
export function eigOf(key: string, units: readonly SelUnit[], weights: Record<string, number> = {}, asked: readonly string[] = []): number {
	const known = new Set(units.map((u) => u.key));
	const map: ProbeSkill[] = units.map((u) => ({ id: u.key, prerequisites: u.requires.filter((q) => known.has(q)) }));
	const belief: Belief = Object.fromEntries(units.map((u) => [u.key, u.can]));
	return expectedGain(key, map, belief, weights, asked);
}

export function selectCandidates(input: SelectorInput): Selection {
	const now = input.now.getTime();
	const byKey = new Map(input.units.map((u) => [u.key, u]));
	const course = (slug: string) => input.courses.find((c) => c.slug === slug);
	const { horizons, inherited } = effectiveHorizons(input.units);
	const hsOf = (key: string) => horizons.get(key) ?? [];
	const wOf = (key: string) => sum(hsOf(key).filter((h) => Date.parse(h.at) > now).map((h) => h.w));
	const daysToExam = (slug: string) => {
		const d = course(slug)?.examDate;
		return d ? Math.max(0, (Date.parse(d) - now) / DAY) : undefined;
	};
	const learnOf = (u: SelUnit) => learnGain(u, hsOf(u.key), now);
	const retainOf = (u: SelUnit) => retainGain(u, hsOf(u.key), now);

	// Units that underpin an anchor within 7 days (for "fore"), by course.
	const underpin = new Map<string, Set<string>>();
	for (const c of input.courses) {
		const set = new Set<string>();
		const add = (key: string) => {
			if (set.has(key)) return;
			set.add(key);
			for (const q of byKey.get(key)?.requires ?? []) add(q);
		};
		for (const a of c.anchors) if (Date.parse(a.date) - now <= 7 * DAY && Date.parse(a.date) >= now - DAY) for (const k of a.units) add(k);
		underpin.set(c.slug, set);
	}
	const held = (u: SelUnit) => u.links.some((k) => (byKey.get(k)?.can ?? 0) >= SELECTOR.readyCan);

	const out: Candidate[] = [];
	const add = (c: Omit<Candidate, "priority" | "terms"> & { terms?: Record<string, number>; story?: { close?: boolean } }) => {
		const us = c.units.map((k) => byKey.get(k)).filter((u): u is SelUnit => !!u);
		const slug = us[0]?.course ?? "";
		const co = course(slug);
		const last = new Set(co?.lastSession ?? []);
		const contHits = new Set(us.flatMap((u) => u.links.filter((k) => last.has(k) && !c.units.includes(k))));
		const cont = contHits.size === 0 ? 0 : contHits.size === 1 ? 1 : 0.5;
		const fore = us.some((u) => underpin.get(u.course)?.has(u.key)) ? 1 : 0;
		const close = c.story?.close ? 1 : 0;
		const orphan = c.kind === "learn" && us.length === 1 && !held(us[0]!) && !us[0]!.hasWayIn ? 1 : 0;
		const sigma = Math.min(SELECTOR.storyMax, Math.max(SELECTOR.storyMin, 1 + 0.3 * cont + 0.3 * fore + 0.2 * close - 0.4 * orphan));
		const within = us.filter((u) => !u.targetDepth || !u.level || LEVELS.indexOf(u.level) < LEVELS.indexOf(u.targetDepth));
		const iota = 1 + 0.3 * (within.length ? sum(within.map((u) => u.interest)) / within.length : 0);
		const phi = Math.min(SELECTOR.phiMax, Math.max(SELECTOR.phiMin, input.person.methodFit[c.kind] ?? 1));
		const priority = (c.gain * sigma * iota * phi) / c.minutes;
		const embedded = orphan
			? (() => {
				const partner = [...us[0]!.links].map((k) => byKey.get(k)).filter((x): x is SelUnit => !!x).sort((a, b) => b.can - a.can || (a.key < b.key ? -1 : 1))[0];
				return [{ kind: "bond" as const, units: [us[0]!.key, ...(partner ? [partner.key] : [])] }];
			})()
			: undefined;
		const { story: _story, terms: extra, ...rest } = c;
		out.push({ ...rest, priority, terms: { gain: c.gain, minutes: c.minutes, sigma, iota, phi, cont, fore, close, orphan, ...(extra ?? {}) }, ...(embedded ? { embedded } : {}) });
	};
	const inh = (key: string) => (inherited.get(key)?.length ? { inherited: inherited.get(key)! } : {});

	for (const u of input.units) {
		const ready = u.requires.every((q) => !byKey.has(q) || byKey.get(q)!.can >= SELECTOR.readyCan);
		if (ready && !u.mastered) {
			const g = learnOf(u);
			if (g > 0) {
				const horizon = hsOf(u.key).filter((h) => Date.parse(h.at) > now).sort((a, b) => b.w - a.w || (a.at < b.at ? -1 : 1))[0];
				add({
					id: `learn:${u.key}`, kind: "learn", units: [u.key], gain: g, minutes: learnMinutes(u, course(u.course)?.cpi ?? 1, daysToExam(u.course)),
					why: u.evidenceCount === 0 ? "no evidence yet" : horizon?.kind === "anchor" ? `${label(u)} is needed for the next session` : `${label(u)} counts in the exam`, ...inh(u.key),
				});
			}
		}
		const rg = retainOf(u);
		const open = u.issues.find((i) => i.status === "confirmed" || i.status === "regressed");
		// A unit holding a confirmed misconception is repaired first: a review of it would only rehearse the wrong idea.
		if (rg > 0 && !open) {
			add({ id: `retain:${u.key}`, kind: "retain", units: [u.key], gain: rg, minutes: SELECTOR.retainMin, why: `your ${label(u)} is fading (${Math.round(u.R * 100)}%)`, ...inh(u.key) });
		}
		if (open) {
			const dependents = new Set<string>();
			for (const v of input.units) {
				if (v.mastered || v.key === u.key) continue;
				if (v.requires.includes(u.key) || v.requires.some((q) => byKey.get(q)?.requires.includes(u.key))) dependents.add(v.key);
			}
			add({
				id: `repair:${u.key}`, kind: "repair", units: [u.key], gain: repairGain(wOf(u.key), u.p, [...dependents].sort().map(wOf)), minutes: SELECTOR.repairMin,
				why: `open: "${open.text}"`,
			});
		}
	}

	const bondGain = (b: Bond): { gain: number; units: string[] } | undefined => {
		const a = byKey.get(b.a), z = byKey.get(b.b);
		if (!a || !z || a.can < SELECTOR.readyCan || z.can < SELECTOR.readyCan) return undefined;
		const link = b.link ? byKey.get(b.link) : undefined;
		let own: number;
		if (link) own = Math.max(learnOf(link), retainOf(link));
		else {
			const mean = [...hsOf(a.key), ...hsOf(z.key)].map((h) => ({ ...h, w: h.w / 2 }));
			own = learnGain({ p: 0.15 }, mean, now);
		}
		return { gain: own + 0.5 * retainOf(a) + 0.5 * retainOf(z), units: [a.key, z.key] };
	};
	const bonds = [...(input.bonds ?? [])].sort((x, y) => (`${x.a}|${x.b}` < `${y.a}|${y.b}` ? -1 : 1));
	for (const b of bonds) {
		const g = bondGain(b);
		if (g && g.gain > 0) add({ id: `bond:${b.a}|${b.b}`, kind: "bond", units: g.units, gain: g.gain, minutes: SELECTOR.bondMin, why: `ties ${label(byKey.get(b.a)!)} to ${label(byKey.get(b.b)!)}` });
	}
	// tie(module): the bonds inside the module and between it and the module before.
	const modules = new Map<string, SelUnit[]>();
	for (const u of input.units) if (u.module) modules.set(`${u.course}\u0000${u.module}`, [...(modules.get(`${u.course}\u0000${u.module}`) ?? []), u]);
	for (const [id, members] of [...modules].sort(([a], [b]) => (a < b ? -1 : 1))) {
		const idx = members[0]!.moduleIndex ?? 0;
		const inside = new Set(members.map((u) => u.key));
		const before = new Set(input.units.filter((u) => u.course === members[0]!.course && u.moduleIndex === idx - 1).map((u) => u.key));
		const tied = bonds.filter((b) => (inside.has(b.a) || inside.has(b.b)) && [b.a, b.b].every((k) => inside.has(k) || before.has(k)));
		const gains = tied.map(bondGain).filter((g): g is { gain: number; units: string[] } => !!g);
		const gain = sum(gains.map((g) => g.gain));
		if (gain > 0) {
			const learning = members.filter((u) => u.evidenceCount > 0).length / members.length;
			add({ id: `tie:${id.replace("\u0000", ":")}`, kind: "tie", units: [...new Set(gains.flatMap((g) => g.units))].sort(), gain, minutes: SELECTOR.tieMin, why: `ties ${members[0]!.module} together`, story: { close: learning >= 0.7 } });
		}
	}
	const bundleGain = (b: Bundle) => {
		const us = b.units.map((k) => byKey.get(k)).filter((u): u is SelUnit => !!u);
		return sum(us.map(retainOf)) + 0.5 * sum(us.filter((u) => levelBelowTransfer(u.level)).map((u) => wOf(u.key)));
	};
	for (const b of [...(input.practice ?? [])].sort((x, y) => (x.id < y.id ? -1 : 1))) {
		const g = bundleGain(b);
		if (g > 0) add({ id: `practice:${b.id}`, kind: "practice", units: b.units, gain: g, minutes: b.minutes, why: "exam items under exam conditions" });
	}
	for (const b of [...(input.expeditions ?? [])].sort((x, y) => (x.id < y.id ? -1 : 1))) {
		if (!b.units.every((k) => (byKey.get(k)?.can ?? 0) >= SELECTOR.readyCan)) continue;
		const g = bundleGain(b);
		if (g > 0) add({ id: `expedition:${b.id}`, kind: "expedition", units: b.units, gain: g, minutes: b.minutes, why: "ready for a project-sized problem" });
	}

	const ordered = rankWithHysteresis(out, input.current);
	return { candidates: ordered, trace: ordered.slice(0, SELECTOR.traceSize).map((c) => ({ move: c.id, priority: c.priority, terms: c.terms })) };
}

/** Best first (ties by id). The current move keeps its place unless the best candidate beats it by 50%. */
export function rankWithHysteresis(cands: readonly Candidate[], current?: { move: string; priority: number }): Candidate[] {
	const sorted = [...cands].sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : 1));
	if (!current) return sorted;
	const cur = sorted.find((c) => c.id === current.move);
	if (!cur || sorted[0] === cur) return sorted;
	if (sorted[0]!.priority >= cur.priority * (1 + SELECTOR.hysteresis)) return sorted;
	return [cur, ...sorted.filter((c) => c !== cur)];
}
