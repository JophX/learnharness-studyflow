/**
 * Retention is one model (rules 29, 30, 40, 41). A concept enters it when the evidence says the learner holds it,
 * never because someone pressed a button and never from a self-report; its recall R (the unit's own FSRS curve) says
 * when it fades; the work that needs it (StudyFlow's dates through need-by, else the exam) says how soon it must not.
 * Pure: the server gathers the facts, this decides.
 */
import { recallAt } from "./progress-metrics.ts";
import { plainDate } from "./when.ts";

/** Recall the schedule aims to keep (FSRS's default desired retention). */
export const RETENTION_TARGET = 0.9;
/** A concept is held for retention from this p (the line need-by uses for "already held"). */
export const RETAIN_MIN_P = 0.6;
/** "Coming up": fades within this many days. */
export const UPCOMING_DAYS = 7;
const DAY = 86_400_000;

export interface RetentionInput {
	name: string;
	/** The courses it belongs to; a concept with none is not a course concept and never enters. */
	folders: string[];
	p: number;
	/** The memory curve: stability in days and when it counts from. */
	hold?: { stability: number; from: string };
	/** A scheduled due moment of an existing FSRS card (past reviews keep their own schedule). */
	cardDue?: string;
	/** Reviewed before (a card with graded history): stays in whatever p is. */
	hasHistory: boolean;
	/** A right, unhinted, non-self-report answer exists. */
	evidenced: boolean;
	/** Dated needs from now on: the work or exam that uses it. */
	needs: { date: string; what: string }[];
	/** Every course it belongs to has had its exam, and nothing dated still needs it. */
	courseOver: boolean;
	/** The learner chose to keep it fresh / let it fade to a summary. */
	decision?: "keep" | "fade";
	/** How many concepts verified-need it. */
	dependents: number;
	/** Days to the nearest exam of its courses. */
	examInDays?: number;
}
export interface RetentionItem {
	name: string;
	R: number;
	dueAt: string;
	priority: number;
	/** When the nearest need is, and what for. */
	need?: { date: string; what: string };
	why: string;
}
export interface RetentionPlan {
	due: RetentionItem[];
	upcoming: RetentionItem[];
	/** Fading and no longer relevant: warn first (rule 41). */
	fading: RetentionItem[];
	/** Held and not yet fading. */
	later: number;
	laterNames: string[];
	nextDue?: string;
}

/** Does this concept enter retention? Evidence of holding it, or a past review; never a claim alone. */
export const enters = (i: Pick<RetentionInput, "p" | "evidenced" | "hasHistory" | "folders" | "hold">): boolean =>
	i.folders.length > 0 && !!i.hold && (i.hasHistory || (i.evidenced && i.p >= RETAIN_MIN_P));

/** The moment recall reaches the target. */
export function fadesAt(h: { stability: number; from: string }): number {
	return Date.parse(h.from) + 9 * h.stability * (1 / RETENTION_TARGET - 1) * DAY;
}

/** "2027-01-11" -> "11 January": the date as a person says it (core/when.ts, the one formatter). */
export { plainDate };
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const pct = (r: number) => `${Math.round(r * 100)}%`;

/**
 * Why a card is up, as the card says it: "Fading. Needed for the Mobile Robotics exam on 11 January." The model's own figures ("93% recalled")
 * are not the learner's business, and the clause "; you need it for" reads as a sentence of its own.
 */
export function plainWhy(why: string | undefined): string {
	if (!why) return "";
	const parts = why.replace(/\s*\(\d+%( recalled)?\)/g, "").split(/;\s*/).map((p) => p.trim().replace(/[.\s]+$/, "")).filter(Boolean)
		.map((p) => p.replace(/^you need it for/i, "Needed for"));
	return parts.map((p) => `${p.charAt(0).toUpperCase()}${p.slice(1)}.`).join(" ");
}

export function retentionPlan(inputs: readonly RetentionInput[], now: Date): RetentionPlan {
	const out: RetentionPlan = { due: [], upcoming: [], fading: [], later: 0, laterNames: [] };
	const t = now.getTime();
	const future: number[] = [];
	for (const i of inputs) {
		if (!enters(i) || i.decision === "fade") continue;
		const h = i.hold!;
		const R = recallAt(h.stability, h.from, t);
		const dueMs = i.cardDue ? Date.parse(i.cardDue) : fadesAt(h);
		const need = [...i.needs].sort((a, b) => a.date.localeCompare(b.date))[0];
		const needMs = need ? Date.parse(need.date) : undefined;
		const relevant = i.decision === "keep" || !i.courseOver;
		// Risk x importance: how far below target it is (or will be when needed), weighted by exam nearness and what builds on it.
		const atNeed = needMs !== undefined ? recallAt(h.stability, h.from, Math.max(t, needMs)) : R;
		const risk = Math.max(0, 1 - Math.min(R, atNeed));
		const importance = 1 + (i.examInDays !== undefined ? 2 / (1 + i.examInDays / 14) : 0) + 0.25 * Math.min(i.dependents, 8);
		const item: RetentionItem = { name: i.name, R, dueAt: new Date(dueMs).toISOString(), priority: risk * importance, ...(need ? { need } : {}), why: "" };
		const fadingNow = dueMs <= t;
		const needSoon = needMs !== undefined && needMs - t <= UPCOMING_DAYS * DAY && dueMs <= needMs;
		if (!relevant) {
			if (fadingNow) out.fading.push({ ...item, why: `Fading (${pct(R)} recalled) and no longer needed by any course.` });
			continue;
		}
		if (fadingNow || needSoon) {
			item.why = (fadingNow ? `Fading (${pct(R)} recalled)` : `Will have faded by then (${pct(atNeed)})`) + (need ? `; you need it for ${need.what} on ${plainDate(need.date)}` : "");
			out.due.push(item);
		} else if (dueMs - t <= UPCOMING_DAYS * DAY) {
			item.why = `Will fade around ${plainDate(dayOf(dueMs))}` + (need ? `; you need it for ${need.what} on ${plainDate(need.date)}` : "");
			out.upcoming.push(item);
			future.push(dueMs);
		} else {
			out.later++;
			out.laterNames.push(i.name);
			future.push(dueMs);
		}
	}
	const byPriority = (a: RetentionItem, b: RetentionItem) => b.priority - a.priority || a.dueAt.localeCompare(b.dueAt);
	out.due.sort(byPriority);
	out.fading.sort(byPriority);
	out.upcoming.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
	if (future.length) out.nextDue = new Date(Math.min(...future)).toISOString();
	return out;
}

/** A review card is shown only with something to check against: a definition, a place in the material, words to listen to, or how it meets its partner. */
export const hasAnswer = (c: { definitions: readonly unknown[]; snippets: readonly unknown[]; spoken: readonly unknown[]; partner?: { how?: string } }): boolean =>
	c.definitions.length > 0 || c.snippets.length > 0 || c.spoken.length > 0 || !!c.partner?.how?.trim();
