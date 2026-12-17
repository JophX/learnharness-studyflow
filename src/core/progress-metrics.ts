/**
 * B05: progress, not minutes (DESIGN 3.1, 3.2, 3.5). Earned value separates time spent from work done: a skill counts
 * 0 or 100% (mastered or not) at its planned minutes, and efficiency is earned over actual engaged minutes. Pure.
 */

export const PRIOR_MIN = 300;
export const CPI_MIN = 0.4;
export const CPI_MAX = 1.6;
export const WINDOW_DAYS = 21;
/** The least engaged time worth a number: below this it is noise. */
export const MESSAGE_AFTER_MIN = 20;
const DAY = 86_400_000;

export interface MetricSkill {
	id: string;
	plannedMin: number;
	mastered: boolean;
	/** Mastery time; for the 21-day window. */
	masteredAt?: string;
	/** Found known by the probe: removed from the budget, never earned. */
	known?: boolean;
	/** The date the plan expected it done (its module's target date). */
	targetDate?: string;
}
export interface Metrics {
	/** Budget: planned minutes of the skills still to learn. */
	bac: number;
	/** Earned: planned minutes of the mastered skills. */
	ev: number;
	/** Actual engaged minutes. */
	ac: number;
	/** EV / AC; undefined before any time. */
	cpi?: number;
	/** (EV + 300) / (AC + 300) over the last 21 days, clamped 0.4-1.6. */
	cpiSmoothed: number;
	/** What the target dates expected by now, and EV / PV. Undefined without target dates. */
	pv?: number;
	spi?: number;
	/** Minutes still needed: (BAC - EV) / smoothed CPI. */
	etcMin: number;
	/** Share of the budget earned, 0-1. */
	done: number;
}

export function smoothedCpi(evMin: number, acMin: number): number {
	return Math.min(CPI_MAX, Math.max(CPI_MIN, (evMin + PRIOR_MIN) / (acMin + PRIOR_MIN)));
}

export function computeMetrics(args: {
	skills: readonly MetricSkill[];
	/** Total engaged minutes; or give `sessions` and it is their sum. */
	actualMin?: number;
	sessions?: readonly { at: string; engagedMin: number }[];
	now?: string | number;
}): Metrics {
	const now = typeof args.now === "number" ? args.now : args.now ? Date.parse(args.now) : Date.now();
	const since = now - WINDOW_DAYS * DAY;
	const skills = args.skills.filter((s) => !s.known);
	const bac = skills.reduce((a, s) => a + s.plannedMin, 0);
	const mastered = skills.filter((s) => s.mastered);
	const ev = mastered.reduce((a, s) => a + s.plannedMin, 0);
	const ac = args.actualMin ?? (args.sessions ?? []).reduce((a, s) => a + s.engagedMin, 0);
	const windowEv = args.sessions ? mastered.filter((s) => !s.masteredAt || Date.parse(s.masteredAt) >= since).reduce((a, s) => a + s.plannedMin, 0) : ev;
	const windowAc = args.sessions ? args.sessions.filter((s) => Date.parse(s.at) >= since).reduce((a, s) => a + s.engagedMin, 0) : ac;
	const cpiSmooth = smoothedCpi(windowEv, windowAc);
	const dated = skills.filter((s) => s.targetDate);
	const pv = dated.length ? dated.filter((s) => Date.parse(s.targetDate!) <= now).reduce((a, s) => a + s.plannedMin, 0) : undefined;
	return {
		bac,
		ev,
		ac,
		...(ac > 0 ? { cpi: ev / ac } : {}),
		cpiSmoothed: cpiSmooth,
		...(pv !== undefined ? { pv } : {}),
		...(pv ? { spi: ev / pv } : {}),
		etcMin: Math.max(0, bac - ev) / cpiSmooth,
		done: bac > 0 ? ev / bac : 0,
	};
}

// ─── what the learner is told (DESIGN 3.2) ───────────────────────────────────

/** "2 h 05 min", "50 min". */
export function formatMinutes(min: number): string {
	const m = Math.round(min);
	if (m < 60) return `${m} min`;
	return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export interface SessionFacts {
	engagedMin: number;
	earnedMin: number;
	/** Wrong answers in the session by skill, with the skills that assume it. */
	misses: readonly { skill: string; statement: string; count: number; prerequisiteOf?: readonly string[] }[];
	/** Minutes cut off by the 10-minute gap rule. */
	idleMin: number;
	answers: number;
	correct: number;
	/** The course left to learn: planned minutes, and at the pace shown so far. */
	remainingMin: number;
	etcMin: number;
	subject?: string;
	/** Exam readiness now (0-1); the grades when the course has them. Left out when no skill has an exam weight. */
	readiness?: { now: number; predictedGrade?: string; targetGrade?: string };
}

/** The wording both apps share (StudyFlow S05, progressModel.harnessWords): lesson time finished against time studied, a cause, a next step. */
export const TOO_EARLY = `Too early to say: under ${MESSAGE_AFTER_MIN} min studied.`;

/**
 * The end-of-session message: "Finished 5 h 10 min of planned lesson time in 7 h studied (74%)", a likely cause from the evidence, a next step,
 * and the time still needed at this pace. Facts about the person's progress, not a grade. Below 20 engaged minutes there
 * is no number, only the note that it is too early. Never only a number.
 */
export function sessionMessage(f: SessionFacts): string {
	if (f.engagedMin < MESSAGE_AFTER_MIN) return TOO_EARLY;
	const eff = f.earnedMin / f.engagedMin;
	// "Earned" is the planned time of the lessons finished (the plan's minutes for the skills mastered), against the time studied. Said plainly, and not at all as a number when no planned lesson was finished.
	const head = f.earnedMin > 0
		? `Finished ${formatMinutes(f.earnedMin)} of planned lesson time in ${formatMinutes(f.engagedMin)} studied (${Math.round(eff * 100)}%)`
		: `${formatMinutes(f.engagedMin)} studied; no planned lesson was finished in it`;
	const worst = [...f.misses].filter((m) => m.count >= 2).sort((a, b) => Number(Boolean(b.prerequisiteOf?.length)) - Number(Boolean(a.prerequisiteOf?.length)) || b.count - a.count)[0];
	const perHour = f.answers / (f.engagedMin / 60);
	let cause: string;
	let next: string;
	if (eff >= 1.2) [cause, next] = ["the plan allowed more time than you needed", "the plan underestimated you; the next lessons are shorter"];
	else if (worst) {
		const assumed = worst.prerequisiteOf?.length ? `, which ${worst.prerequisiteOf.join(", ")} assumes` : "";
		cause = `${worst.count} misses on ${worst.statement}${assumed}`;
		next = worst.prerequisiteOf?.length ? "the next lesson starts there" : "the next lesson comes back to it";
	} else if (f.idleMin >= 0.25 * f.engagedMin) [cause, next] = [`long breaks inside the session (${formatMinutes(f.idleMin)} idle)`, "study in shorter blocks and end the session when you stop"];
	else if (perHour < 3) [cause, next] = ["mostly reading, with few answers", "answer more: ask for a question after each section"];
	else if (eff < 0.8) [cause, next] = ["this material takes you longer than planned", "the time planned for it is being raised"];
	else [cause, next] = ["none: you are on pace", "the next lesson continues as planned"];
	const ready = f.readiness ? `\nreadiness ${Math.round(f.readiness.now * 100)}%${f.readiness.predictedGrade ? `, predicted ${f.readiness.predictedGrade}` : ""}${f.readiness.targetGrade ? `, target ${f.readiness.targetGrade}` : ""}` : "";
	const more = f.remainingMin > 0 && Math.abs(f.etcMin - f.remainingMin) / f.remainingMin >= 0.1 ? `\nAt this pace ${f.subject ?? "the course"} needs ${formatMinutes(f.etcMin)} more, not ${formatMinutes(f.remainingMin)}.` : "";
	return `${head}${ready}\nLikely cause: ${cause}.\nNext: ${next}.${more}`;
}

// ─── exam readiness (DESIGN 3.5) ─────────────────────────────────────────────

export interface ReadinessSkill {
	id: string;
	/** Share of the exam's points, 0-1. */
	weight: number;
	/** P(known) now. */
	p: number;
	/** FSRS stability in days and the last review, when the skill has review data. Without it recall is taken as 1. */
	stability?: number;
	lastAt?: string;
}
export interface Readiness {
	/** Predicted score 0-1 with no further reviews, and with the planned ones (recall held at 0.9). */
	pessimistic: number;
	optimistic: number;
	/** The skill where the predicted loss is largest: its exam share and how much of it is held. */
	largestGain?: { skill: string; share: number; held: number; gain: number };
}

const HELD_RECALL = 0.9;

/** FSRS's power forgetting curve, R = (1 + t/(9S))^-1, as store/review.ts uses. */
export function recallAt(stabilityDays: number, lastAt: string, at: string | number): number {
	const days = Math.max(0, (typeof at === "number" ? at : Date.parse(at)) - Date.parse(lastAt)) / DAY;
	return Math.pow(1 + days / (9 * stabilityDays), -1);
}

/** Σ weight × P(known) × recall on the exam date. Undefined when no skill has an exam weight (a converted v1 plan). */
export function readiness(skills: readonly ReadinessSkill[], examAt: string | number): Readiness | undefined {
	if (!skills.some((s) => s.weight > 0)) return undefined;
	let pessimistic = 0;
	let optimistic = 0;
	let largest: Readiness["largestGain"];
	for (const s of skills) {
		const known = s.stability && s.stability > 0 && s.lastAt;
		const r = known ? recallAt(s.stability!, s.lastAt!, examAt) : 1;
		pessimistic += s.weight * s.p * r;
		optimistic += s.weight * s.p * (known ? Math.max(r, HELD_RECALL) : 1);
		const gain = s.weight * (1 - s.p * r);
		if (!largest || gain > largest.gain) largest = { skill: s.id, share: s.weight, held: s.p * r, gain };
	}
	return { pessimistic, optimistic, ...(largest ? { largestGain: largest } : {}) };
}
