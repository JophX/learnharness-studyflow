/**
 * "What do you already know?" (user feedback, 5 Nov 2026), in code. Pure. One flow for every course, with or without
 * material: a quick self-marking (a prior and nothing more), then explaining aloud, which credits every unit the
 * explanation demonstrably covers, and, by Knowledge Space Theory (Doignon and Falmagne 1985; ALEKS), the prerequisites
 * those units rest on. The next question is the one with the most information gain given everything so far, so what was
 * already shown is not asked again. Understanding is not applying: the two are kept as two levels per unit.
 *
 * Constants and where they come from:
 *  - SELF_R 0.39: self-assessment against performance, mean r = .39 (Falchikov and Boud 1989); people are weak judges
 *    of what they know (Kruger and Dunning 1999). A self-mark therefore moves a unit only 39% of the way from the
 *    course prior to what was claimed. It is a prior with an uncertainty, never evidence of mastery.
 *  - CREDIT_WEIGHT recall 0.5, explain 0.8, apply 1: an explanation is graded by a model, whose agreement with human
 *    graders is about 0.8 (Zheng et al. 2023); an apply task has a checkable answer; naming a thing is the least.
 *    The levels are the revised Bloom scale (Anderson and Krathwohl 2001) as the app keeps them: recall < explain < apply.
 *  - SURMISE_KEEP 0.95 per hop, two hops: a unit shown at depth implies its prerequisites, with a 5% slack per hop for
 *    the cases where the surmise relation does not hold; ledger weight halves per hop (the same PROP as C08).
 *  - HELD 0.85: from here on a unit is not asked about again, and counts as held in the result.
 */
import { own, setOwn } from "./own.ts";
import { phraseKey } from "./study-text.ts";
import { NEW_COURSE_PRIOR, SLIP, applyAnswer, entropy, expectedGain, GAIN_FLOOR, type Belief, type ProbeSkill } from "./probe-select.ts";

export type SelfMark = "new" | "heard" | "explain" | "use";
export type CreditLevel = "recall" | "explain" | "apply";
export const SELF_MARKS: readonly SelfMark[] = ["new", "heard", "explain", "use"];

export const SELF_R = 0.39;
export const BASE_PRIOR = NEW_COURSE_PRIOR;
/** What each mark claims, as a probability the unit is held. */
export const CLAIMED: Record<SelfMark, number> = { new: 0, heard: 0.3, explain: 0.7, use: 0.85 };
/** How strong an assertion each mark is (a vague "heard of it" claims little). */
export const MARK_STRENGTH: Record<SelfMark, number> = { new: 1, heard: 0.3, explain: 1, use: 1 };
/** "I'm shaky on this" halves the distance a mark moves a unit away from the course prior. */
export const SHAKY_SHRINK = 0.5;
/** The person's own doubt is the best sign of where a check is worth the most: it multiplies that unit's gain. */
export const SHAKY_BOOST = 1.5;

export const CREDIT_WEIGHT: Record<CreditLevel, number> = { recall: 0.5, explain: 0.8, apply: 1 };
/** The belief in a unit after it was shown at a level. */
export const CREDIT_BELIEF: Record<CreditLevel, number> = { recall: 0.6, explain: 0.9, apply: 0.9 };
export const SURMISE_KEEP = 0.95;
export const SURMISE_HOPS = 2;
export const HELD = 0.85;
/** Knowing how to explain a thing makes it half as likely as not that they can also use it. */
export const APPLY_GIVEN_EXPLAIN = 0.5;
/** Up to about twenty questions (the upstream probe's size, user 12 Nov); the gain floor ends it sooner once the level is exact enough. */
export const DEFAULT_BUDGET = 20;

export interface KUnit {
	id: string;
	/** What the person reads. */
	name: string;
	prerequisites: string[];
	/** Exam weight (any positive scale), 1 when nothing says. */
	weight: number;
	/** The course goal reaches using this unit (targetDepth working or deep), so one short apply task is worth asking. */
	applies: boolean;
	/** A generic concept of the course (see genericConcepts): asked only when no specific unit is worth asking. */
	generic?: boolean;
}
export interface Mark { mark: SelfMark; shaky?: boolean }
/** What an explanation or a task showed about one unit. `asked`: it was the unit the question was about. */
export interface Credit { unit: string; level: CreditLevel; ok: boolean; asked?: boolean; note?: string }

// ─── Step A: the self-mark ───────────────────────────────────────────────

/** The prior a mark gives: BASE + SELF_R x (claimed - BASE); shaky halves that move. "New to me" cannot be shaky. */
export function markPrior(mark: SelfMark, shaky = false, base = BASE_PRIOR, selfR = SELF_R): number {
	const p = base + selfR * (CLAIMED[mark] - base);
	return shaky && mark !== "new" ? base + SHAKY_SHRINK * (p - base) : p;
}
/** The weight the mark's ledger row carries (it does not move p; see isClaim in bkt.ts). */
export function markWeight(mark: SelfMark, shaky = false): number {
	return SELF_R * MARK_STRENGTH[mark] * (shaky && mark !== "new" ? SHAKY_SHRINK : 1);
}

// ─── Step B: what an explanation shows ───────────────────────────────────

const asMap = (units: readonly KUnit[]): ProbeSkill[] => units.map((x) => ({ id: x.id, prerequisites: x.prerequisites }));

/** Units a unit rests on, within SURMISE_HOPS, with their distance (the unit itself excluded). */
export function prerequisitesWithin(units: readonly KUnit[], id: string, hops = SURMISE_HOPS): Map<string, number> {
	const byId = new Map(units.map((x) => [x.id, x]));
	const dist = new Map<string, number>([[id, 0]]);
	let frontier = [id];
	for (let d = 1; d <= hops; d++) {
		const next: string[] = [];
		for (const f of frontier) for (const q of byId.get(f)?.prerequisites ?? []) if (byId.has(q) && !dist.has(q)) { dist.set(q, d); next.push(q); }
		frontier = next;
	}
	dist.delete(id);
	return dist;
}

export interface KState {
	/** The working belief per unit that it is held (explain level). */
	belief: Belief;
	/** The belief per unit that they can use it. */
	applyBelief: Record<string, number>;
	/** Shown at explain level by an explanation or a task (directly, never by implication). */
	explained: Set<string>;
	applied: Set<string>;
	/** Shown by the unit's OWN evidence: an explain or apply credit on it, or the learner model already holding it. Implied-only units are not here. */
	shown: Set<string>;
	/** Self-marked or kept shaky and not yet shown to hold. */
	shaky: Set<string>;
	missed: Map<string, string[]>;
	askedExplain: Set<string>;
	askedApply: Set<string>;
	/** The unit the last question was about: the next one stays near it when that costs little (STAY_SHARE). */
	lastAsked?: string;
}

/**
 * The state from the start: the marks seed the beliefs (never below what the learner model already holds from real
 * evidence, `known`: so a repeat run does not ask again what an earlier run or a lesson showed), then each credit in order.
 * Rebuilt every call, so it is always consistent.
 */
export function replay(units: readonly KUnit[], marks: Record<string, Mark>, credits: readonly Credit[], base = BASE_PRIOR, known: Record<string, number> = {}, selfR = SELF_R): KState {
	const map = asMap(units);
	let belief: Belief = {};
	const s: KState = { belief, applyBelief: {}, explained: new Set(), applied: new Set(), shown: new Set(), shaky: new Set(), missed: new Map(), askedExplain: new Set(), askedApply: new Set() };
	const applyDirect: Record<string, number> = {};
	for (const x of units) {
		const m = own(marks, x.id);
		setOwn(belief, x.id, Math.max(m ? markPrior(m.mark, m.shaky, base, selfR) : base, own(known, x.id) ?? 0));
		if ((own(known, x.id) ?? 0) >= HELD) s.shown.add(x.id);
		if (m?.shaky && m.mark !== "new") s.shaky.add(x.id);
	}
	for (const c of credits) {
		if (!Object.hasOwn(belief, c.unit)) continue;
		if (c.asked) { (c.level === "apply" ? s.askedApply : s.askedExplain).add(c.unit); s.lastAsked = c.unit; }
		if (c.level === "apply") {
			setOwn(applyDirect, c.unit, c.ok ? 0.9 : 0.1);
			if (c.ok) { s.applied.add(c.unit); s.shown.add(c.unit); s.shaky.delete(c.unit); }
			else if (c.note) s.missed.set(c.unit, [...(s.missed.get(c.unit) ?? []), c.note]);
			if (!c.ok) continue;
		}
		if (c.ok) {
			setOwn(belief, c.unit, Math.max(own(belief, c.unit)!, CREDIT_BELIEF[c.level]));
			if (c.level !== "recall") { s.explained.add(c.unit); s.shown.add(c.unit); s.shaky.delete(c.unit); }
			for (const [q, d] of prerequisitesWithin(units, c.unit)) setOwn(belief, q, Math.max(own(belief, q) ?? base, own(belief, c.unit)! * SURMISE_KEEP ** d));
		} else {
			belief = applyAnswer(map, belief, c.unit, false);
			s.belief = belief;
			if (c.note) s.missed.set(c.unit, [...(s.missed.get(c.unit) ?? []), c.note]);
		}
	}
	s.belief = belief;
	for (const x of units) {
		const m = own(marks, x.id);
		setOwn(s.applyBelief, x.id, own(applyDirect, x.id) ?? (m?.mark === "use" ? markPrior("use", m.shaky, base, selfR) : own(belief, x.id)! * APPLY_GIVEN_EXPLAIN));
	}
	return s;
}

export interface CreditRow {
	unit: string;
	weight: number;
	level: CreditLevel;
	correct: boolean;
	role: "primary" | "required";
	/** Credited by implication, not shown. */
	surmised?: true;
	via?: string;
	note?: string;
}
/**
 * The ledger rows an exchange writes: one per unit it showed or missed, at the level and weight of the credit, and one
 * per prerequisite within two hops of a unit shown, at the credit's weight x 0.5^hops, level recall (implied, not
 * shown). A unit credited directly is not also implied; among implications the larger weight stands.
 */
export function creditTargets(units: readonly KUnit[], credits: readonly Credit[]): CreditRow[] {
	const out = new Map<string, CreditRow>();
	const known = new Set(units.map((x) => x.id));
	for (const c of credits) {
		if (!known.has(c.unit)) continue;
		const prev = out.get(c.unit);
		const w = CREDIT_WEIGHT[c.level];
		if (prev && !prev.surmised && prev.weight >= w) continue;
		out.set(c.unit, { unit: c.unit, weight: w, level: c.level, correct: c.ok, role: "primary", ...(c.note ? { note: c.note } : {}) });
	}
	for (const c of credits) {
		if (!c.ok || !known.has(c.unit)) continue;
		for (const [q, d] of prerequisitesWithin(units, c.unit)) {
			const w = CREDIT_WEIGHT[c.level] * 0.5 ** d;
			const prev = out.get(q);
			if (prev && (!prev.surmised || prev.weight >= w)) continue;
			out.set(q, { unit: q, weight: w, level: "recall", correct: true, role: "required", surmised: true, via: c.unit });
		}
	}
	return [...out.values()];
}

// ─── Choosing the next question ──────────────────────────────────────────

/** The expected information, in bits, of one task on a unit held with probability p: C08's answer noise (slip, guess 0.1). */
export function applyOwnGain(p: number): number {
	const pRight = p * (1 - SLIP) + (1 - p) * SLIP;
	return entropy(pRight) - (p * entropy(1 - SLIP) + (1 - p) * entropy(SLIP));
}

/**
 * How much of the budget is spent: every knowledge question put to the learner, counted from the conversation, never fewer
 * than the units asked on record. Counting only answers credited on the unit probe_next chose left the Mobile Robotics check
 * at 5 of 20 after 15 questions (13 Nov): off-strand questions never counted, so the budget never ended it.
 */
export const questionsSpent = (state: Pick<KState, "askedExplain" | "askedApply">, asked = 0): number => Math.max(asked, state.askedExplain.size + state.askedApply.size);

export type KQuestion =
	| { stop: false; kind: "explain" | "apply"; unit: string; gain: number; candidates: string[] }
	| { stop: true; reason: "budget" | "gain-floor" | "done" | "decided" };

/**
 * The next question. Explain candidates are the units not asked and not already held (unless the person flagged them
 * shaky, which keeps them in and multiplies their gain); an explanation that showed a unit at depth has already raised
 * its prerequisites past HELD, so they drop out. Apply candidates are units shown (or claimed) at explain level whose
 * course goal reaches using them, not yet tried. The best gain wins; the budget and a gain floor stop it.
 */
export function nextQuestion(units: readonly KUnit[], state: KState, opts: { budget?: number; marks?: Record<string, Mark>; /** Only these units may be asked (a scoped probe: the material that comes next); the map stays whole for the gain. No budget then: it stops when nothing in scope is worth asking, i.e. by decision. */ within?: ReadonlySet<string>; /** Knowledge questions put to the learner so far (the chat's own count): every one spends the budget, whatever unit it was on. */ asked?: number } = {}): KQuestion {
	const budget = opts.within ? Number.POSITIVE_INFINITY : opts.budget ?? DEFAULT_BUDGET;
	if (questionsSpent(state, opts.asked) >= budget) return { stop: true, reason: "budget" };
	const inScope = (id: string) => !opts.within || opts.within.has(id);
	const map = asMap(units);
	const weights = Object.fromEntries(units.map((x) => [x.id, x.weight]));
	const meanWeight = units.reduce((a, x) => a + x.weight, 0) / (units.length || 1) || 1;
	const askedList = [...state.askedExplain];
	const explain = units
		.filter((x) => inScope(x.id) && !state.askedExplain.has(x.id) && ((own(state.belief, x.id) ?? BASE_PRIOR) < HELD || state.shaky.has(x.id)))
		.map((x) => ({ unit: x.id, gain: expectedGain(x.id, map, state.belief, weights, askedList) * (state.shaky.has(x.id) ? SHAKY_BOOST : 1) }));
	const claimed = (id: string) => own(opts.marks, id)?.mark === "explain" || own(opts.marks, id)?.mark === "use";
	const apply = units
		.filter((x) => inScope(x.id) && x.applies && !state.askedApply.has(x.id) && !state.applied.has(x.id) && (state.explained.has(x.id) || claimed(x.id)))
		.map((x) => ({ unit: x.id, gain: x.weight * applyOwnGain(own(state.applyBelief, x.id) ?? BASE_PRIOR) }));
	const ranked = [
		...explain.map((c) => ({ ...c, kind: "explain" as const })),
		...apply.map((c) => ({ ...c, kind: "apply" as const })),
	].sort((a, b) => b.gain - a.gain);
	// Specific before generic: a generic unit ("memory") is asked only when no specific unit is worth asking.
	const isGeneric = new Set(units.filter((x) => x.generic).map((x) => x.id));
	const worth = (c: { gain: number }) => c.gain / meanWeight >= GAIN_FLOOR;
	const specific = ranked.filter((c) => !isGeneric.has(c.unit) && worth(c));
	const top = ranked[0] && isGeneric.has(ranked[0].unit) && specific.length ? specific[0] : ranked[0];
	if (!top) return { stop: true, reason: "done" };
	if (top.gain / meanWeight < GAIN_FLOOR) return { stop: true, reason: "gain-floor" };
	const best = stayNear(units, state.lastAsked, ranked.filter((c) => c.gain >= top.gain * STAY_SHARE && (!isGeneric.has(c.unit) || c === top)), top);
	return { stop: false, kind: best.kind, unit: best.unit, gain: best.gain, candidates: explain.sort((a, b) => b.gain - a.gain).map((c) => c.unit) };
}

/**
 * "Why are we jumping around?" (user feedback, 13 Nov, in the Mobile Robotics check): pure max-gain hops across the
 * course every question. Adaptive tests keep items that share a context together (testlets, Wainer and Kiely 1987) and
 * balance content instead of taking only the top item (Kingsbury and Zara 1989). So among the candidates worth at least
 * STAY_SHARE of the best, the one nearest the last question on the course map is asked (ties: the larger gain); when
 * none is within STAY_HOPS, the best. STAY_SHARE 0.6 is a chosen trade (at most 40% of one question's information for a
 * check that reads as one conversation; after a miss the neighbours are worth ~0.63 of the best), not a published value.
 */
export const STAY_SHARE = 0.6;
export const STAY_HOPS = 3;
function stayNear<C extends { unit: string; gain: number }>(units: readonly KUnit[], last: string | undefined, close: readonly C[], best: C): C {
	if (!last || close.length < 2) return best;
	const nbrs = new Map<string, Set<string>>(units.map((x) => [x.id, new Set<string>()]));
	for (const x of units) for (const q of x.prerequisites) if (nbrs.has(q)) { nbrs.get(x.id)!.add(q); nbrs.get(q)!.add(x.id); }
	const dist = new Map<string, number>([[last, 0]]);
	let frontier = [last];
	for (let d = 1; d <= STAY_HOPS && frontier.length; d++) {
		const next: string[] = [];
		for (const f of frontier) for (const n of nbrs.get(f) ?? []) if (!dist.has(n)) { dist.set(n, d); next.push(n); }
		frontier = next;
	}
	const near = close.filter((c) => dist.has(c.unit) && c.unit !== last);
	if (!near.length) return best;
	return near.sort((a, b) => dist.get(a.unit)! - dist.get(b.unit)! || b.gain - a.gain)[0]!;
}

// ─── The result, in plain words ──────────────────────────────────────────

/**
 * Held: believed at HELD, not shaky, AND shown by the unit's own evidence. A word named in passing (a recall credit) is not
 * proof, and a unit only implied by a better one (a prerequisite of something explained) is "probably", never "holds".
 */
export const isHeld = (state: KState, id: string): boolean => (own(state.belief, id) ?? BASE_PRIOR) >= HELD && !state.shaky.has(id) && state.shown.has(id);

export interface UnitRow {
	id: string;
	name: string;
	mark?: SelfMark;
	/** Held: shown, or implied by what was shown, and not flagged shaky. */
	held: boolean;
	/** Shown at explain level, and shown at apply level: two separate facts. */
	explained: boolean;
	applied: boolean;
	shaky: boolean;
	missed: string[];
}
/** The check has a result to show: something was explained, applied or missed. The one test the result view and the exam card share. */
export function checkAnswered(rows: readonly Pick<UnitRow, "explained" | "applied" | "missed">[]): boolean {
	return rows.some((r) => r.explained || r.applied || r.missed.length > 0);
}
/** One row per unit for the screen: understanding and applying are shown apart, never merged. */
export function unitRows(units: readonly KUnit[], state: KState, marks: Record<string, Mark>): UnitRow[] {
	return units.map((x) => ({
		id: x.id, name: x.name, ...(own(marks, x.id) ? { mark: own(marks, x.id)!.mark } : {}),
		held: isHeld(state, x.id),
		explained: state.explained.has(x.id), applied: state.applied.has(x.id), shaky: state.shaky.has(x.id), missed: state.missed.get(x.id) ?? [],
	}));
}

export interface KSummary {
	total: number;
	held: string[];
	shaky: { name: string; why: string }[];
	/** Claimed in step A and not checked yet. */
	unchecked: string[];
	fresh: string[];
	/** Believed solid only because something built on them was explained; not shown themselves. */
	likely: string[];
	/** Shown at explain level and not (yet) at apply level. */
	explainedOnly: string[];
	applied: string[];
	text: string;
}

const SHOWN = 6;
const list = (names: readonly string[]) => (names.length > SHOWN ? `${names.slice(0, SHOWN).join(", ")} and ${names.length - SHOWN} more` : names.join(", "));

/** The result the person reads. Held is only what was shown or implied by what was shown; a claim alone never counts. */
export function summarize(units: readonly KUnit[], state: KState, marks: Record<string, Mark>): KSummary {
	const held: string[] = [];
	const shaky: { name: string; why: string }[] = [];
	const unchecked: string[] = [];
	const fresh: string[] = [];
	const likely: string[] = [];
	for (const x of units) {
		const b = own(state.belief, x.id) ?? BASE_PRIOR;
		const miss = state.missed.get(x.id);
		const flagged = state.shaky.has(x.id);
		if (isHeld(state, x.id)) held.push(x.name);
		else if (b >= HELD && !flagged) likely.push(x.name);
		else if (flagged || (miss && b < HELD)) {
			const why = [flagged ? "you said so" : "", miss?.length ? `your explanation missed ${miss.join("; ")}` : ""].filter(Boolean);
			shaky.push({ name: x.name, why: why.join(", and ") || "not firm yet" });
		} else if (own(marks, x.id) && own(marks, x.id)!.mark !== "new") unchecked.push(x.name);
		else fresh.push(x.name);
	}
	const nameOf = new Map(units.map((x) => [x.id, x.name]));
	const applied = units.filter((x) => state.applied.has(x.id)).map((x) => nameOf.get(x.id)!);
	const explainedOnly = units.filter((x) => state.explained.has(x.id) && !state.applied.has(x.id)).map((x) => nameOf.get(x.id)!);
	const parts: string[] = [];
	if (held.length) parts.push(`solid on ${list(held)}`);
	if (shaky.length) parts.push(`shaky on ${shaky.slice(0, SHOWN).map((x) => `${x.name} (${x.why})`).join(", ")}${shaky.length > SHOWN ? ` and ${shaky.length - SHOWN} more` : ""}`);
	if (likely.length) parts.push(`probably solid, from what you explained that builds on it: ${list(likely)}`);
	if (unchecked.length) parts.push(`not checked yet: ${list(unchecked)}`);
	if (fresh.length) parts.push(`new: ${list(fresh)}`);
	const head = held.length ? `You already hold ${held.length} of ${units.length} concepts` : `You hold none of the ${units.length} concepts yet`;
	const tail = [explainedOnly.length ? ` Explained but not yet used: ${list(explainedOnly)}.` : "", applied.length ? ` Can use: ${list(applied)}.` : ""].join("");
	return { total: units.length, held, shaky, unchecked, fresh, likely, explainedOnly, applied, text: `${head}${parts.length ? `: ${parts.join("; ")}` : ""}.${tail}` };
}

// ─── The course map the learner sees during the check ─────────────────────

/** A skill's name as a short course topic: the leading study verb goes ("Explain ROS2 nodes, topics ..." -> "ROS2 nodes, topics ..."), and so does a trailing "and compare ..." clause. Concept names pass through. */
const STUDY_VERB = String.raw`(?:explain|describe|discuss|compare|apply|compute|calculate|use|understand|define|state|know|identify|analy[sz]e|interpret|derive|evaluate|run|implement|solve|perform|convert(?:\s+between)?)`;
const LEADING_VERB = new RegExp(String.raw`^${STUDY_VERB}(?:\s+and\s+${STUDY_VERB})?\s+(?:the\s+|a\s+|an\s+)?`, "i");
const TRAILING_VERB = new RegExp(String.raw`\s+and\s+${STUDY_VERB}\b.*$`, "i");
export function topicLabel(name: string): string {
	let t = name.trim();
	t = t.replace(LEADING_VERB, "").replace(TRAILING_VERB, "");
	t = t.trim() || name.trim();
	return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Where one topic stands, in the learner's words: not asked yet, or asked and holds / partly / new to them. */
export type TopicStatus = "not-yet" | "holds" | "partly" | "new";
/**
 * Each topic's status from what was asked and shown: held (by its own answers, or already shown elsewhere) is "holds"; a unit
 * with no direct answer on it is "not yet" (an implication is not an answer they saw); anything right on it is "partly"; only
 * misses is "new".
 */
export function topicStatuses(units: readonly Pick<KUnit, "id">[], state: KState, credits: readonly Credit[]): Record<string, TopicStatus> {
	const out: Record<string, TopicStatus> = {};
	for (const x of units) {
		const own = credits.filter((c) => c.unit === x.id);
		if (isHeld(state, x.id)) out[x.id] = "holds";
		else if (!own.length) out[x.id] = "not-yet";
		else out[x.id] = own.some((c) => c.ok) ? "partly" : "new";
	}
	return out;
}

// ─── Units ───────────────────────────────────────────────────────────────

export interface ConceptLike {
	name: string;
	docs?: number;
	links: { other: string; role?: string; evidence?: string; source?: string }[];
	/** Its name is (inside) the title of a section of this course's documents. */
	titled?: boolean;
	/** A document of this course defines it (states what it is). */
	defined?: boolean;
	/** The exam weight of the heaviest skill of this course that names it (only when the course's skills differ in weight). */
	weight?: number;
}
const MAX_WORDS = 5;

/**
 * Units for a course with no skill map: its concepts without one-character names or sentences, SPECIFIC BEFORE GENERIC.
 * A one-word concept is generic when the data says so: its name is a word inside other concepts' names ("memory" in
 * "memory bound", "memory operand"), or it appears in many times more documents than the typical concept of the course.
 * Such a unit is not a bad one (it stays, after the specific ones), but a probe that opens with "memory" learns nothing.
 * Within each tier the most documented comes first. A "needs" link the text itself states is a prerequisite; a
 * statistical co-occurrence is not. No exam weight and no stated goal depth, so none is applied.
 */
export const GENERIC_DOC_FACTOR = 3;
export const wordsOf = (name: string): string[] => name.replace(/\([^)]*\)/g, " ").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));

/** The ids of the one-word concepts that are generic in this course, from the data alone. */
export function genericConcepts(concepts: readonly ConceptLike[]): Set<string> {
	const docs = concepts.map((c) => c.docs ?? 0).sort((a, b) => a - b);
	const median = docs.length ? docs[Math.floor(docs.length / 2)]! : 0;
	const inside = new Map<string, number>();
	for (const c of concepts) {
		const ws = wordsOf(c.name);
		if (ws.length > 1) for (const w of new Set(ws)) inside.set(w, (inside.get(w) ?? 0) + 1);
	}
	const out = new Set<string>();
	for (const c of concepts) {
		const ws = wordsOf(c.name);
		if (ws.length !== 1) continue;
		if ((inside.get(ws[0]!) ?? 0) >= 1 || (c.docs ?? 0) >= GENERIC_DOC_FACTOR * Math.max(median, 1)) out.add(c.name);
	}
	return out;
}

/** A "needs" link the app stands behind: a person's or Claude's, checked (not a suggestion, a statistic or a word match). */
export const verifiedNeed = (l: ConceptLike["links"][number]): boolean => l.role === "needs" && l.evidence !== "suggested" && l.evidence !== "statistical" && l.source !== "text";

/** Does a section title carry the concept's name (all its words, in a title not much longer than the name)? */
export function titledBy(name: string, sectionTitles: readonly string[]): boolean {
	const w = wordsOf(name);
	if (!w.length) return false;
	return sectionTitles.some((t) => {
		const tw = wordsOf(t);
		return tw.length > 0 && tw.length <= w.length + 4 && w.every((x) => tw.includes(x));
	});
}

/**
 * A concept of the library as the ordering reads it for one course: its document count, whether a section title of the
 * course's documents names it, and the exam weight of the heaviest skill that names it.
 */
export function rankInput(c: { name: string; links: ConceptLike["links"]; docs?: readonly { folder: string; sectionTitle?: string; defines?: boolean }[]; weights?: Record<string, number> }, folder: string): ConceptLike {
	const here = (c.docs ?? []).filter((d) => d.folder === folder);
	const weight = c.weights ? own(c.weights, folder) : undefined;
	return { name: c.name, docs: here.length || (c.docs?.length ?? 0), links: c.links, titled: titledBy(c.name, here.map((d) => d.sectionTitle ?? "").filter(Boolean)), defined: here.some((d) => d.defines), ...(weight !== undefined ? { weight } : {}) };
}

/** Words that carry no subject on their own: a "concept" made only of these ("as if", "so that") is a phrase of the language, not of the course. */
const FUNCTION_WORDS = new Set(["a", "an", "the", "as", "if", "of", "to", "in", "on", "at", "by", "for", "or", "and", "so", "that", "is", "it", "be", "this", "with", "than", "then", "else", "not", "but", "from"]);
const onlyFunctionWords = (name: string): boolean => { const w = wordsOf(name); return w.length > 0 && w.every((x) => FUNCTION_WORDS.has(x)); };

/** How important a concept is to its course, from the data alone: a section is named for it, ideas build on it, and it is in many documents. */
export const importanceScore = (c: ConceptLike, dependents: number): number => 3 * Number(Boolean(c.titled)) + 2 * Number(Boolean(c.defined)) + Math.min(dependents, 6) + 0.3 * Math.log2(1 + (c.docs ?? 0));

/**
 * THE ordering of a course's concepts (course page, know-check, Today's study-next): by importance to the course.
 * Generic one-word concepts (genericConcepts) come last. Among the rest: the heavier the exam weight of the skill that
 * names it the earlier (only when the course's skills differ in weight, which needs an exam blueprint); then the importance
 * score: a section is titled for it (numbered headings and table-of-contents lines included), a document defines it, how many course concepts
 * build on it (verified "needs" links pointing at it), how many documents carry it. Ties go by name.
 */
export function specificFirst<T extends ConceptLike>(concepts: readonly T[]): T[] {
	const generic = genericConcepts(concepts);
	for (const c of concepts) if (onlyFunctionWords(c.name)) generic.add(c.name);
	const dependents = new Map<string, number>();
	const names = new Set(concepts.map((c) => c.name));
	for (const c of concepts) for (const o of new Set(c.links.filter((l) => verifiedNeed(l) && l.other !== c.name && names.has(l.other)).map((l) => l.other))) dependents.set(o, (dependents.get(o) ?? 0) + 1);
	const weights = new Set(concepts.map((c) => c.weight ?? 0));
	const byWeight = weights.size > 1;
	const score = new Map(concepts.map((c) => [c, importanceScore(c, dependents.get(c.name) ?? 0)]));
	const cmp = (a: T, b: T) => (byWeight ? (b.weight ?? 0) - (a.weight ?? 0) : 0) || score.get(b)! - score.get(a)! || (b.docs ?? 0) - (a.docs ?? 0) || a.name.localeCompare(b.name);
	return [...concepts.filter((c) => !generic.has(c.name)).sort(cmp), ...concepts.filter((c) => generic.has(c.name)).sort(cmp)];
}

export function unitsFromConcepts(concepts: readonly ConceptLike[]): KUnit[] {
	const fit = concepts.filter((c) => c.name.trim().length >= 2 && c.name.trim().split(/\s+/).length <= MAX_WORDS);
	// No cap: every concept of the course is a unit (grouping by topic keeps the list workable).
	const kept = specificFirst(fit);
	const generic = genericConcepts(fit);
	const ids = new Set(kept.map((c) => c.name));
	return kept.map((c) => ({
		id: c.name, name: c.name, weight: 1, applies: false, ...(generic.has(c.name) ? { generic: true } : {}),
		prerequisites: [...new Set(c.links.filter((l) => l.role === "needs" && !l.evidence && ids.has(l.other) && l.other !== c.name).map((l) => l.other))],
	}));
}

// ─── Naming a unit ───────────────────────────────────────────────────────

export interface UnitRef { id: string; name: string }
export interface UnitResolution {
	/** Every unit the text names (a "A / B" or "A and B" covers two). */
	ids: string[];
	/** Parts of the text no unit matched. */
	missed: string[];
	/** For the missed parts: the nearest units by shared words, so the caller can retry just those. */
	closest: UnitRef[];
}

// The library stemmer folds "caches" to "cach" but leaves "cache"; dropping a final e on both sides makes them meet.
const keyWords = (text: string): string[] => phraseKey(text, "en").split(" ").filter(Boolean).map((w) => (w.length > 4 ? w.replace(/e$/, "") : w));
const SPLIT = /\s*(?:[\/,;&+]|\band\b|\bor\b|\bplus\b|\bvs\.?\b)\s*/i;

/**
 * Which units a free name means: a unit id, or its name, in any case and punctuation ("Caches" is "cache"; "branch
 * prediction" finds "dynamic branch prediction" when nothing is more exact). Text like "A / B" or "A and B" covers both.
 * One resolver for every place the model names units (credits, answered, pick), so a free name is never rejected whole.
 */
export function resolveUnits(units: readonly UnitRef[], raw: string): UnitResolution {
	const byId = units.find((u) => u.id === raw);
	if (byId) return { ids: [byId.id], missed: [], closest: [] };
	const keyed = units.map((u) => ({ u, id: keyWords(u.id), name: keyWords(u.name) }));
	const part = (text: string): string[] => {
		const w = keyWords(text);
		if (!w.length) return [];
		const k = w.join(" ");
		const exact = keyed.filter((x) => x.name.join(" ") === k || x.id.join(" ") === k);
		if (exact.length) return exact.map((x) => x.u.id);
		// Units whose whole name is inside the text: the most specific ones only ("memory" does not ride along with "memory hierarchy" if that is a unit).
		const inside = keyed.filter((x) => x.name.length && x.name.every((t) => w.includes(t)));
		if (inside.length) { const top = Math.max(...inside.map((x) => x.name.length)); return inside.filter((x) => x.name.length === top).map((x) => x.u.id); }
		// The text is a part of exactly one unit's name.
		const holds = keyed.filter((x) => w.every((t) => x.name.includes(t)));
		return holds.length === 1 ? [holds[0]!.u.id] : [];
	};
	const pieces = raw.split(SPLIT).map((s) => s.trim()).filter(Boolean);
	// A unit whose own name holds "and" or "/" is matched whole; otherwise each piece is a unit of its own.
	const whole = units.some((u) => keyWords(u.name).join(" ") === keyWords(raw).join(" ")) || pieces.length < 2 ? part(raw) : [];
	if (whole.length) return { ids: whole, missed: [], closest: [] };
	const ids = new Set<string>();
	const missed: string[] = [];
	for (const p of pieces) {
		const got = part(p);
		if (got.length) got.forEach((i) => ids.add(i)); else missed.push(p);
	}
	if (!missed.length && !ids.size) missed.push(raw);
	const want = new Set(missed.flatMap(keyWords));
	const closest = keyed
		.map((x) => ({ u: x.u, n: x.name.filter((t) => want.has(t)).length + x.id.filter((t) => want.has(t)).length * 0.5 }))
		.filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 4).map((x) => ({ id: x.u.id, name: x.u.name }));
	return { ids: [...ids], missed, closest };
}

// ─── Resolving a name the exact resolver missed ──────────────────────────

export interface UnitInfo extends UnitRef { description?: string }
export type NearUnit =
	/** One unit is clearly meant (id, name or alias words cover enough of the text). */
	| { kind: "match"; id: string; score: number }
	/** No clear unit: the credit is kept as an extra attached to `parent` (the closest by words, else the unit just asked), or to none. */
	| { kind: "extra"; parent?: string; score: number };

/** Share of the text's words a unit's name (or id) must cover, with its description counting half, for a clear match. */
export const NEAR_MATCH = 0.5;
/** The best unit must beat the next by this much, so two equally near units never pick one by accident. */
export const NEAR_MARGIN = 0.2;
const FILLER = new Set(["of", "as", "the", "a", "an", "and", "in", "on", "to", "for", "with", "is", "are", "by", "or", "how", "what"]);
const contentWords = (text: string): string[] => [...new Set(keyWords(text).filter((w) => !FILLER.has(w)))];

/**
 * A free name the exact resolver (resolveUnits) did not find: "rendering pipeline" for "The graphics pipeline stages".
 * Score per unit = (words of the text found in the unit's name or id + half the words found only in its description) / words
 * of the text. A clear winner (NEAR_MATCH, at least one word of its name, NEAR_MARGIN over the next) is the unit; otherwise the
 * name is an extra, attached to the closest unit by the same score, else to `hint` (the unit the question was about).
 */
export function nearestUnit(units: readonly UnitInfo[], raw: string, hint?: string): NearUnit {
	const want = contentWords(raw);
	if (!want.length) return { kind: "extra", ...(hint ? { parent: hint } : {}), score: 0 };
	const scored = units.map((u) => {
		const nameW = new Set([...keyWords(u.name), ...keyWords(u.id)]);
		const descW = new Set(keyWords(u.description ?? ""));
		const inName = want.filter((w) => nameW.has(w)).length;
		const inDesc = want.filter((w) => !nameW.has(w) && descW.has(w)).length;
		return { id: u.id, inName, score: (inName + 0.5 * inDesc) / want.length };
	}).sort((a, b) => b.score - a.score);
	const best = scored[0];
	if (best && best.inName > 0 && best.score >= NEAR_MATCH && best.score - (scored[1]?.score ?? 0) >= NEAR_MARGIN) return { kind: "match", id: best.id, score: best.score };
	if (best && best.score > 0) return { kind: "extra", parent: best.id, score: best.score };
	return { kind: "extra", ...(hint ? { parent: hint } : {}), score: 0 };
}

/** How many of a name's content words a unit's own name (or id) holds, of how many: the description never counts. */
export function nameCover(unit: UnitRef, raw: string): { inName: number; words: number } {
	const want = contentWords(raw);
	const nameW = new Set([...keyWords(unit.name), ...keyWords(unit.id)]);
	return { inName: want.filter((w) => nameW.has(w)).length, words: want.length };
}

// ─── Showing and grouping units ──────────────────────────────────────────

/**
 * A homonym split names its course ("vector (prestanda)"). Inside that course the suffix is noise, so it is dropped,
 * unless another unit would then carry the same name. Only the shown name changes; the id stays.
 */
export function shownName(name: string, course: string, taken: ReadonlySet<string> = new Set()): string {
	const m = /^(.*\S)\s*\(([^)]+)\)$/.exec(name);
	if (!m || m[2]!.trim().toLowerCase() !== course.toLowerCase()) return name;
	return taken.has(m[1]!) ? name : m[1]!;
}

export interface UnitGroup { id: string; label: string; unitIds: string[] }
export const OTHER_GROUP = "group:other";
/** The shape of the concept tree this needs (core/concept-tree.ts TreeState satisfies it). */
export interface TreeLike { topics: { id: string; label: string }[]; home: Record<string, string> }

/**
 * The units grouped by the concept tree's topics, biggest first, so a whole topic can be marked in one tap. A topic with
 * one unit joins "Other" (a group of one is only noise), as do units the tree has not placed. No tree, or all in one
 * group: none, and the list stays flat.
 */
export function groupUnits(units: readonly { id: string }[], tree: TreeLike | null | undefined): UnitGroup[] {
	if (!tree) return [];
	const label = new Map(tree.topics.map((t) => [t.id, t.label]));
	const by = new Map<string, string[]>();
	for (const u of units) {
		const home = own(tree.home, u.id);
		const key = home && label.has(home) ? home : OTHER_GROUP;
		by.set(key, [...(by.get(key) ?? []), u.id]);
	}
	const other = by.get(OTHER_GROUP) ?? [];
	const groups: UnitGroup[] = [];
	for (const [id, ids] of by) {
		if (id === OTHER_GROUP) continue;
		if (ids.length < 2) other.push(...ids);
		else groups.push({ id, label: label.get(id) || "Untitled", unitIds: ids });
	}
	groups.sort((a, b) => b.unitIds.length - a.unitIds.length || a.label.localeCompare(b.label));
	if (other.length) groups.push({ id: OTHER_GROUP, label: "Other", unitIds: other });
	return groups.length > 1 ? groups : [];
}

/** A whole group marked in one tap: the same weak claim as a single mark, one per unit (null clears them). */
export function markGroup(marks: Record<string, Mark>, unitIds: readonly string[], mark: SelfMark | null): Record<string, Mark> {
	const next: Record<string, Mark> = {};
	for (const [id, m] of Object.entries(marks)) setOwn(next, id, m);
	for (const id of unitIds) {
		if (mark === null) delete next[id];
		else setOwn(next, id, { mark });
	}
	return next;
}
