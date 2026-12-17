/**
 * U02b: the memory half of a unit's state (UNIFIED_MODEL 1.3). knowing is BKT's p, keeping is FSRS's stability S;
 * Can = p x R with R = (1 + dt / 9S)^-1. The memory is a fold of the unit's evidence, kept on the unit's record:
 *  - a spaced retrieval is the unit's first observation of the local day (a second answer the same day is evidence for p
 *    but not a second review);
 *  - right and unhinted is Good, hinted is Hard, wrong is Again (a card's own grade, Easy included, wins);
 *  - a weight below 1 moves the card that share of the way to a full review (E11 blendSchedule);
 *  - a weight below START_WEIGHT never starts a card: a bridge, or the concept rows of a course answer, only harden one that exists.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { unhelped, type Evidence } from "../core/bkt.ts";
import { movesP, schedulesMemory } from "../core/learner-basis.ts";
import { blendSchedule } from "../core/bridge-outcome.ts";
import { recallAt } from "../core/progress-metrics.ts";
import { FIRST_GOOD_STABILITY_DAYS } from "../core/unit-state.ts";
import { Rating, scheduler as getScheduler, schedulerReady } from "./fsrs-scheduler.ts";
import { putMemory, skillRecord, type SkillRecord } from "./learner.ts";
import { observe } from "./observe.ts";

export type Grade = 1 | 2 | 3 | 4;
export interface MemCard { stability: number; dueAt: string; lastReviewAt?: string | null; reps: number; lapses: number; [k: string]: unknown }
export interface Mem { card: MemCard; log: { at: string; grade: Grade; weight?: number }[] }

/** An observation lighter than this does not start a card. */
export const START_WEIGHT = 0.7;
const MAX_LOG = 60;
const RATING = { 1: Rating.Again, 2: Rating.Hard, 3: Rating.Good, 4: Rating.Easy } as const;

const localDay = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
/** JSON-safe copy of a card. Its random id (required by ts-fsrs, unused by us) is fixed so replaying the same evidence gives the same bytes. */
const plain = (card: unknown): MemCard => ({ ...(JSON.parse(JSON.stringify(card)) as MemCard), cardId: "unit" });
/** The stored card with its dates revived, the shape ts-fsrs wrote. */
const revive = (card: MemCard): any => ({ ...card, dueAt: new Date(card.dueAt), lastReviewAt: card.lastReviewAt ? new Date(card.lastReviewAt) : null });

/** A fresh card, due now, not yet reviewed. */
export const newMemCard = (now: Date): MemCard => plain(getScheduler()!.newCard({ now }));

export const gradeOf = (e: Pick<Evidence, "correct" | "hinted" | "grade">): Grade => e.grade ?? (!e.correct ? 1 : e.hinted ? 2 : 3);

/** One evidence row applied to a memory. Pure: the same rows in the same order always give the same card. */
export function stepMemory(mem: Mem | undefined, e: Evidence): Mem | undefined {
	if (!schedulesMemory(e)) return mem; // KNOW-CHECK: a self-report, a pass outside the app or a meeting is not a retrieval
	if (e.help === "shown") return mem; // a worked step is not a retrieval
	const last = mem?.log[mem.log.length - 1];
	if (last && (e.at < last.at || localDay(last.at) === localDay(e.at))) return mem;
	const scheduler = getScheduler();
	if (!scheduler) return mem; // not built yet (first milliseconds after start): the evidence is kept and foldMemory(evidence) rebuilds it
	const grade = gradeOf(e);
	const weight = e.weight ?? 1;
	const now = new Date(e.at);
	if (!mem) {
		if (weight < START_WEIGHT) return undefined;
		const card = scheduler.review({ card: scheduler.newCard({ now }) as never, grade: RATING[grade], now }).card;
		return { card: plain(card), log: [{ at: e.at, grade, ...(weight < 1 ? { weight } : {}) }] };
	}
	const full = scheduler.review({ card: revive(mem.card), grade: RATING[grade], now }).card as unknown as { stability: number; dueAt: Date | string };
	const log = [...mem.log, { at: e.at, grade, ...(weight < 1 ? { weight } : {}) }].slice(-MAX_LOG);
	if (weight >= 1) return { card: plain(full), log };
	const b = blendSchedule(
		{ stability: Number(mem.card.stability ?? 0), dueMs: Date.parse(mem.card.dueAt) },
		{ stability: Number(full.stability), dueMs: new Date(full.dueAt).getTime() },
		now.getTime(), weight,
	);
	return { card: { ...mem.card, stability: b.stability, dueAt: new Date(b.dueMs).toISOString(), lastReviewAt: e.at }, log };
}

/**
 * ts-fsrs's stability after the next review is Good and after it is Again, for the selector's retain gain (3.1).
 * Fallbacks before the scheduler is built: first-Good stability, and a fifth of the current one.
 */
export function nextStabilities(mem: Mem | undefined, now: Date): { sGood: number; sAgain: number } {
	const scheduler = getScheduler();
	const s = Number(mem?.card.stability ?? 0);
	if (!scheduler) return { sGood: Math.max(FIRST_GOOD_STABILITY_DAYS, s * 2), sAgain: Math.max(0.5, s * 0.2) };
	const card = mem ? revive(mem.card) : scheduler.newCard({ now });
	const at = (g: Grade) => Number((scheduler.review({ card: card as never, grade: RATING[g], now }).card as unknown as { stability: number }).stability);
	return { sGood: at(3), sAgain: at(1) };
}

/** The memory a list of evidence gives from scratch. */
export function foldMemory(evidence: readonly Evidence[]): Mem | undefined {
	let mem: Mem | undefined;
	for (const e of evidence) mem = stepMemory(mem, e);
	return mem;
}

/** FSRS's stability after a first Good: what a unit is assumed to hold at until it has had a spaced retrieval. */
export const firstGoodStability = (): number => FIRST_GOOD_STABILITY_DAYS;

/** Stability in days and the moment it counts from. Before the first retrieval: first-Good stability from the last right unhelped answer. */
export function memoryOf(r: Pick<SkillRecord, "mem" | "evidence">): { stability: number; lastAt: string } | undefined {
	const c = r.mem?.card;
	if (c && c.stability > 0 && c.lastReviewAt) return { stability: c.stability, lastAt: c.lastReviewAt };
	const right = [...r.evidence].reverse().find((e) => unhelped(e) && movesP(e));
	return right ? { stability: firstGoodStability(), lastAt: right.at } : undefined;
}

/** R of a unit at `at`: 1 when it has nothing to forget from yet. */
export function memoryRecall(r: Pick<SkillRecord, "mem" | "evidence">, at: Date | string | number): number {
	const m = memoryOf(r);
	return m ? recallAt(m.stability, m.lastAt, typeof at === "object" ? at.getTime() : at) : 1;
}

/** The unit's memory in the shape B05 readiness reads. */
export function readinessSkill(r: Pick<SkillRecord, "mem" | "evidence">): { stability: number; lastAt: string } | undefined {
	return memoryOf(r);
}

/**
 * Replays review/cards.json as observations on `@concept:<name>` units (source card, every logged grade, its weight),
 * once per card. cards.json is left as it was: a backup that nothing reads. Returns how many cards were migrated.
 */
export async function migrateCards(): Promise<{ migrated: number; skipped: number }> {
	await schedulerReady;
	const file = path.join(PATHS.data, "review", "cards.json");
	let cards: Record<string, { card: MemCard; log: { at: string; grade: Grade; weight?: number }[] }>;
	try {
		cards = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return { migrated: 0, skipped: 0 };
	}
	let migrated = 0, skipped = 0;
	for (const [name, s] of Object.entries(cards)) {
		const have = skillRecord("@concept", name);
		if (have?.mem || have?.evidence.some((e) => e.item.startsWith("migrated:"))) { skipped++; continue; }
		if (!s.log.length) { putMemory("@concept", name, { card: s.card, log: [] }); migrated++; continue; }
		s.log.forEach((l, i) => observe({
			at: l.at, item: `migrated:${name}:${i}`, source: "card", correct: l.grade >= 2, hinted: l.grade === 2, grade: l.grade,
			targets: [{ folder: "@concept", unit: name, role: "primary", weight: l.weight ?? 1 }],
		}));
		migrated++;
	}
	return { migrated, skipped };
}
