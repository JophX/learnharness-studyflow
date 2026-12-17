/**
 * C08: the course entry probe's selection, in code (DESIGN 4.3). Which skill to ask about next is the one with the
 * largest expected information gain over the prerequisite map, weighted by exam weight, preferring a skill with a
 * tagged exam item to ask; when to stop is the question budget or a gain floor. The model asks the question and judges
 * the answer; it never picks the skill. Pure.
 *
 * Model. Each skill has a belief p that the learner has it. An answer is right with probability p(1-SLIP)+(1-p)GUESS,
 * so asking skill k is worth the mutual information between the answer and the skill, in bits (1 - H(0.1) = 0.531 at
 * p = 0.5), plus what the answer would also teach about the map: a right answer lifts the prerequisites, a wrong one
 * cuts the dependents, by PROP^distance of the way. That propagation is a heuristic, not a joint Bayesian model; the
 * constants are the DESIGN 4.3 / 4.4 ones.
 */
import { own, setOwn } from "./own.ts";

export const SLIP = 0.1;
export const GUESS = 0.1;
/** How far a right answer lifts a prerequisite one hop away (toward 1), and a wrong answer cuts a dependent one hop away (toward 0). Halves per further hop. */
export const PROP = 0.5;
/** Below this many bits (per unit of average exam weight) the best remaining question is not worth the learner's time. */
export const GAIN_FLOOR = 0.05;
export const DEFAULT_BUDGET = 25;
/** A skill with a tagged exam item to ask is preferred by this factor, so it wins near-ties. */
export const ITEM_PREFERENCE = 1.05;

export type ReportLevel = "never" | "seen" | "can";
/** What "I have never seen this / I have seen it / I can do it" is worth as a prior. */
export const SELF_REPORT_PRIOR: Record<ReportLevel, number> = { never: 0.1, seen: 0.35, can: 0.65 };
/** A skill not reported on, in a course that is new to the learner. */
export const NEW_COURSE_PRIOR = 0.15;
const RUNNING_PRIOR = 0.3;

export interface ProbeSkill {
	id: string;
	prerequisites: readonly string[];
}
export interface ProbeItem {
	id: string;
	points: number;
	text: string;
	/** The learner has met this item before (an exam they sat, a set they did). */
	seen: boolean;
	type?: string;
}
export type Belief = Record<string, number>;

export interface CourseAssessment {
	folder: string;
	at: string;
	belief: Belief;
	asked: string[];
	answers: { skill: string; correct: boolean; itemId?: string }[];
	selfReport: Record<string, ReportLevel>;
	calibration: Partial<Record<ReportLevel, number>>;
	goal?: { grade?: string; interests?: string[]; attendsLectures?: boolean; aloneAssignments?: string[]; weeklyHours?: number; earlierAttempts?: string };
	history?: CourseHistory;
	/** Share of the exam points the learner would get today, 0 to 1. */
	baseline: number;
	done: boolean;
	/** KNOW-CHECK: what the person marked per unit (skill id, or concept name when the course has no skill map), what the explanations and tasks showed, and the question asked last. */
	marks?: Record<string, { mark: "new" | "heard" | "explain" | "use"; shaky?: boolean }>;
	credits?: { unit: string; level: "recall" | "explain" | "apply"; ok: boolean; asked?: boolean; note?: string }[];
	pending?: { unit: string; kind: "explain" | "apply" };
	/** A scoped probe's open question (the teacher's, on the material that comes next): kept apart from the course check's `pending`, so the two never take each other's answer. */
	scopePending?: { unit: string; kind: "explain" | "apply" };
	/** The trust ladder's priors for this course's units (core/trust-ladder.ts): solid (1) or familiar (2), and from where. Read by the replay as what is already known. */
	ladder?: Record<string, { level: 1 | 2; from: string; by: "code" | "model" }>;
	/** What the learner showed that no unit names: kept with the closest unit (or the one just asked), so nothing is dropped. */
	extras?: { name: string; parent?: string; level: "recall" | "explain" | "apply"; ok: boolean; note?: string; claim?: boolean }[];
	/** The prober's map from probe_done (the upstream method: per strand, the floor, the ceiling, misconceptions, what to build from). */
	strands?: { strand: string; assessment: string; evidence?: string }[];
	/** When probe_done concluded the check: from then on setup writes or fits the plan from it. */
	concludedAt?: string;
}
export interface CourseHistory {
	status: "new" | "in-progress" | "failed";
	/** The share of the points they got last time, 0 to 1. */
	lastScore?: number;
	examDate?: string;
	note?: string;
	/** Dates of exams the learner has already sat or seen: their items are not fresh questions. */
	seenExams?: string[];
}

const log2 = Math.log2;
/** Binary entropy in bits. */
export function entropy(p: number): number {
	if (p <= 0 || p >= 1) return 0;
	return -p * log2(p) - (1 - p) * log2(1 - p);
}

function dependentsOf(map: readonly ProbeSkill[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const s of map) for (const p of s.prerequisites) out.set(p, [...(out.get(p) ?? []), s.id]);
	return out;
}
/** Skills reachable from `start` along `edges`, with their hop distance (start excluded). */
function reach(start: string, edges: (id: string) => readonly string[]): Map<string, number> {
	const dist = new Map<string, number>([[start, 0]]);
	let frontier = [start];
	while (frontier.length) {
		const next: string[] = [];
		for (const id of frontier) for (const n of edges(id)) if (!dist.has(n)) { dist.set(n, dist.get(id)! + 1); next.push(n); }
		frontier = next;
	}
	dist.delete(start);
	return dist;
}
function reaches(map: readonly ProbeSkill[], skill: string): { up: Map<string, number>; down: Map<string, number> } {
	const byId = new Map(map.map((s) => [s.id, s]));
	const deps = dependentsOf(map);
	return { up: reach(skill, (id) => byId.get(id)?.prerequisites ?? []), down: reach(skill, (id) => deps.get(id) ?? []) };
}

/** The belief after the learner answered a question on `skill`. */
export function applyAnswer(map: readonly ProbeSkill[], belief: Belief, skill: string, correct: boolean): Belief {
	const out: Belief = { ...belief };
	const { up, down } = reaches(map, skill);
	if (correct) {
		setOwn(out, skill, 1 - SLIP);
		for (const [id, d] of up) setOwn(out, id, (own(out, id) ?? 0) + (1 - (own(out, id) ?? 0)) * PROP ** d);
	} else {
		setOwn(out, skill, SLIP);
		for (const [id, d] of down) setOwn(out, id, (own(out, id) ?? 0) * (1 - PROP ** d));
	}
	return out;
}

/**
 * Expected information gain, in bits, of asking `skill`: the answer's information about the skill, plus the expected
 * drop in entropy of the other unasked skills through propagation, each term weighted by exam weight.
 */
export function expectedGain(skill: string, map: readonly ProbeSkill[], belief: Belief, weights: Record<string, number>, asked: readonly string[] = []): number {
	const p = own(belief, skill) ?? NEW_COURSE_PRIOR;
	const pRight = p * (1 - SLIP) + (1 - p) * GUESS;
	const ownGain = entropy(pRight) - (p * entropy(1 - SLIP) + (1 - p) * entropy(GUESS));
	let gain = (own(weights, skill) ?? 1) * ownGain;
	const right = applyAnswer(map, belief, skill, true);
	const wrong = applyAnswer(map, belief, skill, false);
	for (const s of map) {
		if (s.id === skill || asked.includes(s.id)) continue;
		const now = own(belief, s.id) ?? NEW_COURSE_PRIOR;
		const after = pRight * entropy(own(right, s.id) ?? now) + (1 - pRight) * entropy(own(wrong, s.id) ?? now);
		gain += (own(weights, s.id) ?? 1) * Math.max(0, entropy(now) - after);
	}
	return gain;
}

/** An exam item the learner has not met, the shortest first; none when every item is one they have seen. */
export function preferItem(skill: string, items: Record<string, readonly ProbeItem[]> | undefined): ProbeItem | undefined {
	return [...(own(items, skill) ?? [])].filter((i) => !i.seen).sort((a, b) => a.points - b.points || a.id.localeCompare(b.id))[0];
}

export type ProbeStop = { stop: true; reason: "budget" | "gain-floor" | "done" };
export type ProbeChoice = { stop: false; skill: string; gain: number; item?: ProbeItem };

export interface ProbeInput {
	map: readonly ProbeSkill[];
	belief: Belief;
	/** Exam weight per skill (points over the exams). */
	weights: Record<string, number>;
	asked: readonly string[];
	items?: Record<string, readonly ProbeItem[]>;
	budget?: number;
}

/** The next skill to ask about, or why to stop. */
export function probeNext(input: ProbeInput): ProbeChoice | ProbeStop {
	const { map, belief, weights, asked, items } = input;
	if (asked.length >= (input.budget ?? DEFAULT_BUDGET)) return { stop: true, reason: "budget" };
	const candidates = map.filter((s) => !asked.includes(s.id));
	if (!candidates.length) return { stop: true, reason: "done" };
	const ws = map.map((s) => own(weights, s.id) ?? 1);
	const meanWeight = ws.reduce((a, b) => a + b, 0) / ws.length || 1;
	let best: { skill: string; gain: number; score: number; item?: ProbeItem } | undefined;
	for (const s of candidates) {
		const gain = expectedGain(s.id, map, belief, weights, asked);
		const item = preferItem(s.id, items);
		const score = gain * (item ? ITEM_PREFERENCE : 1);
		if (!best || score > best.score + 1e-12) best = { skill: s.id, gain, score, ...(item ? { item } : {}) };
	}
	if (!best || best.gain / meanWeight < GAIN_FLOOR) return { stop: true, reason: "gain-floor" };
	return { stop: false, skill: best.skill, gain: best.gain, ...(best.item ? { item: best.item } : {}) };
}

// ─── Self-report, history and calibration ────────────────────────────────

/** How much the learner's earlier attempt tells: a failed exam they scored s on starts every skill at 0.15 + s/2. */
export function historyPrior(history: CourseHistory | undefined): number {
	if (history?.status === "failed") return NEW_COURSE_PRIOR + 0.5 * (history.lastScore ?? 0.3);
	if (history?.status === "in-progress") return RUNNING_PRIOR;
	return NEW_COURSE_PRIOR;
}

/**
 * Starting belief per skill. Their own report wins over the course history; a level they have overrated before (see
 * calibrate) is discounted to what they actually got right, never raised above the stated prior.
 */
export function seedBelief(
	map: readonly ProbeSkill[],
	selfReport: Record<string, ReportLevel>,
	history?: CourseHistory,
	calibration: Partial<Record<ReportLevel, number>> = {},
): Belief {
	const base = historyPrior(history);
	const out: Belief = {};
	for (const s of map) {
		const level = own(selfReport, s.id);
		setOwn(out, s.id, level ? Math.min(SELF_REPORT_PRIOR[level], calibration[level] ?? Infinity) : base);
	}
	return out;
}

/** Per level, how often a claim held when checked, smoothed toward the stated prior as (correct + 2·prior)/(n + 2). */
export function calibrate(claims: readonly { level: ReportLevel; correct: boolean }[]): Partial<Record<ReportLevel, number>> {
	const out: Partial<Record<ReportLevel, number>> = {};
	for (const level of Object.keys(SELF_REPORT_PRIOR) as ReportLevel[]) {
		const mine = claims.filter((c) => c.level === level);
		if (!mine.length) continue;
		out[level] = (mine.filter((c) => c.correct).length + SELF_REPORT_PRIOR[level] * 2) / (mine.length + 2);
	}
	return out;
}

/** The share of the exam points the learner would get today: exam-weighted mean belief. */
export function baselineScore(belief: Belief, weights: Record<string, number>): number {
	const ids = Object.keys(weights);
	const total = ids.reduce((a, id) => a + weights[id]!, 0);
	if (!ids.length || total <= 0) return 0;
	return ids.reduce((a, id) => a + weights[id]! * (own(belief, id) ?? 0), 0) / total;
}
