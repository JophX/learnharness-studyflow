/**
 * Concept review, a view over unit memory (U02b). A concept's memory is the FSRS card on its `@concept:<name>` unit
 * (store/unit-memory.ts); this file reads it and writes to it only through observe(), the one door.
 * Again marks the concept shaky. Solid takes more than one Good: FSRS must expect the memory to last (stability) at
 * least SOLID_STABILITY_DAYS, Anki's "mature card" line (interval of 21 days or more); until then it is learning.
 * Measured with this scheduler: Good on time gives 3.9, 10.9, then 30.6 days, so solid comes at the third spaced Good;
 * a first Easy is 11.8 days. store/concepts.ts reads this, so the map, the teacher's review list and this queue agree.
 * A concept enters review by evidence, never by hand (core/retention.ts decides what is due; server/retention.ts gathers it).
 * review/cards.json is the backup of the old store: nothing reads it (scripts/migrate-cards-to-units.mjs replays it).
 */

import { emit } from "../core/events.ts";
import type { ConceptReview } from "../core/contracts.ts";
import { skillRecord, skillStates } from "./learner.ts";
import { observe } from "./observe.ts";
import { schedulerReady } from "./fsrs-scheduler.ts";
import type { Mem } from "./unit-memory.ts";

type Grade = 1 | 2 | 3 | 4;
const FOLDER = "@concept";

const memOf = (name: string): Mem | undefined => skillRecord(FOLDER, name)?.mem;

export function reviewOf(name: string, now = new Date()): ConceptReview | undefined {
	const m = memOf(name);
	return m ? toView(m, now) : undefined;
}

function toView(m: Mem, now: Date): ConceptReview {
	const last = m.log[m.log.length - 1];
	const stability = Number(m.card.stability ?? 0);
	const lastAt = m.card.lastReviewAt ? new Date(m.card.lastReviewAt) : undefined;
	// FSRS's power forgetting curve, R = (1 + t/(9S))^-1, as a display estimate.
	const recall = stability > 0 && lastAt ? Math.pow(1 + (now.getTime() - lastAt.getTime()) / 86_400_000 / (9 * stability), -1) : undefined;
	return {
		due: m.card.dueAt ?? now.toISOString(),
		reps: Number(m.card.reps ?? 0),
		lapses: Number(m.card.lapses ?? 0),
		...(m.card.lastReviewAt ? { lastReview: m.card.lastReviewAt } : {}),
		...(last ? { lastGrade: last.grade } : {}),
		...(recall !== undefined ? { recall: Math.round(recall * 100) / 100 } : {}),
	};
}

const cards = (): [string, Mem][] => Object.entries(skillStates(FOLDER)).flatMap(([name, r]) => (r.mem ? [[name, r.mem] as [string, Mem]] : []));

/** How many grades were given since local midnight of `now`: the "done today" a reload keeps. */
export function gradedToday(now = new Date()): number {
	const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
	let n = 0;
	for (const [, m] of cards()) for (const g of m.log) if (g.at >= midnight && g.at <= now.toISOString()) n++;
	return n;
}

export function allReviews(now = new Date()): Map<string, ConceptReview> {
	return new Map(cards().map(([name, m]) => [name, toView(m, now)]));
}

/**
 * One recall of a concept: an observation (source card) on its unit. The learner grades their own recall, so the row is
 * self-graded (core/learner-basis.ts): the unit's memory schedules the next review from it, and it never moves p.
 */
function grade(name: string, g: Grade, weight: number, now: Date): void {
	observe({
		at: now.toISOString(), item: `card:${name}:${now.toISOString()}`, source: "card", correct: g >= 2, hinted: g === 2, grade: g, conditions: ["selfGraded"],
		targets: [{ folder: FOLDER, unit: name, role: "primary", weight }],
	});
	emit("chats-changed", {});
}

/** Grade one recall of a concept and schedule its next review. */
export async function gradeConcept(name: string, g: Grade, now = new Date()): Promise<ConceptReview> {
	await schedulerReady;
	grade(name, g, 1, now);
	return reviewOf(name, now)!;
}

/** A recall grade for a concept that already has a card; undefined when it has none (a concept enters review by evidence, never by
 *  hand). The write rule of POST /api/review, kept with the cards. */
export async function gradeExistingCard(name: string, g: Grade, now = new Date()): Promise<ConceptReview | undefined> {
	if (!memOf(name)) return undefined;
	return gradeConcept(name, g, now);
}

/** A partial review of an existing card: `weight` of the way to what the full grade would give (E11 bridges).
 *  No card, no credit: a bridge never starts a card by succeeding. */
export async function creditConcept(name: string, g: Grade, weight: number, now = new Date()): Promise<ConceptReview | undefined> {
	if (!memOf(name)) return undefined;
	await schedulerReady;
	grade(name, g, weight, now);
	return reviewOf(name, now);
}

export const SOLID_STABILITY_DAYS = 21;

/** A card's state: shaky after Again, solid once FSRS expects it to last three weeks, learning between. */
function heldOf(m: Mem): { held: "solid" | "shaky" | "learning"; at: string } | undefined {
	const last = m.log[m.log.length - 1];
	if (!last) return undefined;
	const stability = Number(m.card.stability ?? 0);
	return { held: last.grade === 1 ? "shaky" : last.grade >= 3 && stability >= SOLID_STABILITY_DAYS ? "solid" : "learning", at: last.at };
}

/** The latest grade as a concept state, with when it was given. */
export function reviewHeld(name: string): { held: "solid" | "shaky" | "learning"; at: string } | undefined {
	const m = memOf(name);
	return m ? heldOf(m) : undefined;
}

export function reviewHeldAll(): Map<string, { held: "solid" | "shaky" | "learning"; at: string }> {
	const out = new Map<string, { held: "solid" | "shaky" | "learning"; at: string }>();
	for (const [name, m] of cards()) {
		const h = heldOf(m);
		if (h) out.set(name, h);
	}
	return out;
}
