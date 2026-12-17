/**
 * U03: the state of one unit, pure (UNIFIED_MODEL 1.1). Everything here is derived from the unit's record (its evidence
 * and its FSRS memory) and the clock; nothing is stored. Can = p x R, R = recallAt (the one forgetting function).
 */
import { LEVELS, isClaim, type Evidence, type IssueKind, type ItemKind, type Level } from "./bkt.ts";
import type { CoursePlan } from "./contracts/course-plan.ts";
import { recallAt } from "./progress-metrics.ts";

/** ts-fsrs's stability after a first Good with the scheduler of store/fsrs-scheduler.ts (tests pin the two together). */
export const FIRST_GOOD_STABILITY_DAYS = 3.9221;
/** A level counts while the unit is recalled at least this well. */
export const LEVEL_MIN_RECALL = 0.7;
/** A concept is solid when all its units last this many days (Anki's mature line). */
export const SOLID_STABILITY_DAYS = 21;

/** What unitState reads of a stored record. */
export interface UnitRecord {
	/** The unit's id in its plan, for targetDepth. */
	unit?: string;
	p: number;
	state?: string;
	lastAt: string;
	evidence: readonly Evidence[];
	mem?: { card: { stability: number; lastReviewAt?: string | null } };
}
export interface Person {
	/** 0-1 per unit key, from the observations of interest (G02). */
	interest?: Record<string, number>;
}
export type IssueStatus = "suspected" | "confirmed" | "repaired" | "regressed";
export interface UnitIssue { kind: IssueKind; text: string; status: IssueStatus; item: string; at: string }
export interface UnitState {
	p: number;
	/** Stability in days, and the moment it counts from; undefined with no right answer yet. */
	S?: number;
	holdFrom?: string;
	R: number;
	can: number;
	level?: Level;
	targetDepth?: Level;
	issues: UnitIssue[];
	/** Entropy of can in bits. */
	uncertainty: number;
	interest: number;
	lastAt: string;
	mastered: boolean;
	evidenceCount: number;
}

/** What each item kind shows when no level was recorded: a choice is recognition, a number is applying, free text is explaining. */
export const LEVEL_OF_KIND: Record<ItemKind, Level> = { choice: "recall", number: "apply", free: "explain" };
/** The depth a plan skill asks for. */
export const DEPTH_LEVEL: Record<"survey" | "working" | "deep", Level> = { survey: "recall", working: "apply", deep: "explain" };

const entropy = (x: number) => (x <= 0 || x >= 1 ? 0 : -(x * Math.log2(x) + (1 - x) * Math.log2(1 - x)));
const levelRank = (l: Level) => LEVELS.indexOf(l);
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Stability and where it counts from: the card's, else first-Good stability from the last right unhelped answer. */
export function holdOf(r: Pick<UnitRecord, "mem" | "evidence">): { stability: number; from: string } | undefined {
	const c = r.mem?.card;
	if (c && c.stability > 0 && c.lastReviewAt) return { stability: c.stability, from: c.lastReviewAt };
	const right = [...r.evidence].reverse().find((e) => e.correct && !e.hinted && !isClaim(e)); // KNOW-CHECK: claims are no retrieval
	return right ? { stability: FIRST_GOOD_STABILITY_DAYS, from: right.at } : undefined;
}

/**
 * Issue status per issue (kind and words). One item showing it is suspected; the same issue on a second item, or on
 * one item whose wrong option encodes it (a choice), is confirmed. A later right unhelped answer on another item
 * repairs it (B03's rule); the issue appearing again after that is regressed.
 */
export function issuesWithStatus(evidence: readonly Evidence[]): UnitIssue[] {
	const by = new Map<string, { issue: UnitIssue; items: Set<string>; lastItem: string; repaired: boolean }>();
	for (const e of evidence) {
		if (e.correct && !e.hinted && !isClaim(e)) {
			for (const s of by.values()) {
				if ((s.issue.status === "suspected" || s.issue.status === "confirmed" || s.issue.status === "regressed") && s.lastItem !== e.item) {
					s.issue.status = "repaired";
					s.repaired = true;
					s.items = new Set();
				}
			}
		}
		if (!e.issue) continue;
		const key = `${e.issue.kind}|${norm(e.issue.text)}`;
		const s = by.get(key) ?? { issue: { kind: e.issue.kind, text: e.issue.text, status: "suspected" as IssueStatus, item: e.item, at: e.at }, items: new Set<string>(), lastItem: e.item, repaired: false };
		s.items.add(e.item);
		s.lastItem = e.item;
		s.issue.item = e.item;
		s.issue.at = e.at;
		s.issue.status = s.repaired ? "regressed" : s.items.size >= 2 || e.kind === "choice" ? "confirmed" : "suspected";
		if (s.repaired && s.items.size >= 1 && s.issue.status === "regressed") s.repaired = true;
		by.set(key, s);
	}
	return [...by.values()].map((s) => s.issue);
}

/** The highest level shown right and unhelped while the unit is still recalled at LEVEL_MIN_RECALL or better. */
export function levelOf(evidence: readonly Evidence[], stability: number | undefined, now: number): Level | undefined {
	let best: Level | undefined;
	for (const e of evidence) {
		if (!e.correct || e.hinted || isClaim(e)) continue; // KNOW-CHECK
		if (stability && recallAt(stability, e.at, now) < LEVEL_MIN_RECALL) continue;
		const l = e.level ?? LEVEL_OF_KIND[e.kind] ?? "recall";
		if (!best || levelRank(l) > levelRank(best)) best = l;
	}
	return best;
}

export function unitState(record: UnitRecord, plan: CoursePlan | null, now: Date | number | string, person: Person = {}): UnitState {
	const at = typeof now === "object" ? now.getTime() : typeof now === "string" ? Date.parse(now) : now;
	const hold = holdOf(record);
	const R = hold ? recallAt(hold.stability, hold.from, at) : 1;
	const can = record.p * R;
	const skill = record.unit && plan ? plan.modules.flatMap((m) => m.skills).find((s) => s.id === record.unit) : undefined;
	const level = levelOf(record.evidence, hold?.stability, at);
	return {
		p: record.p,
		...(hold ? { S: hold.stability, holdFrom: hold.from } : {}),
		R, can,
		...(level ? { level } : {}),
		...(skill ? { targetDepth: DEPTH_LEVEL[skill.depth] } : {}),
		issues: issuesWithStatus(record.evidence),
		uncertainty: entropy(can),
		interest: person.interest?.[record.unit ?? ""] ?? 0,
		lastAt: record.lastAt,
		mastered: record.state === "mastered",
		evidenceCount: record.evidence.length,
	};
}

/**
 * A concept's state from the units that use it, when it has any (store/concepts.ts keeps today's card and teacher
 * rule otherwise). Shaky: a confirmed or regressed issue, or a mastered unit with R < 0.7. Solid: every unit mastered
 * and lasting SOLID_STABILITY_DAYS. Learning: any evidence. Planned: none.
 */
export function conceptStateFromUnits(units: readonly UnitState[]): "solid" | "shaky" | "learning" | "planned" {
	const seen = units.filter((u) => u.evidenceCount > 0);
	if (!seen.length) return "planned";
	if (seen.some((u) => u.issues.some((i) => i.status === "confirmed" || i.status === "regressed") || (u.mastered && u.R < 0.7))) return "shaky";
	if (units.every((u) => u.mastered && (u.S ?? 0) >= SOLID_STABILITY_DAYS)) return "solid";
	return "learning";
}
