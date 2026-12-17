/**
 * B03: mastery from evidence (DESIGN 4.4). Bayesian Knowledge Tracing (Corbett and Anderson, 1995), deterministic.
 *
 * Every retention method writes the same kind of record, an `Evidence`: a quiz, a teacher-judged answer, a flashcard,
 * a bridge to another course, an old-exam item, Listen, a check-in. The method is `source`; how much it counts is
 * `weight` (1 = a full observation, less = a weaker one, such as a bridge). There is no second memory next to this
 * one: a card is a way to collect evidence about a skill, not a store of its own. Pure.
 */

import { movesP, type Basis } from "./learner-basis.ts";

export const BKT = {
	/** P(known at start) when the probe knows nothing. */
	prior: 0.15,
	/** Learning per practice. */
	learn: 0.15,
	slip: 0.1,
	/** Guess rate by how the answer was given. */
	guess: { choice: 0.25, free: 0.1, number: 0.05 },
	/** Mastered at or above this, with two different items right and none of that help. */
	threshold: 0.95,
	itemsNeeded: 2,
} as const;

export type ItemKind = keyof typeof BKT.guess;
export type SkillState = "unknown" | "learning" | "mastered";
/** Who observed it. Open on purpose: the cards, listening and check-ins of Phase E plug in by naming themselves here. */
export type EvidenceSource = "quiz" | "teacher" | "card" | "bridge" | "exam" | "listen" | "checkin" | "probe" | (string & {});

/**
 * KNOW-CHECK (marked addition): a self-report is a claim, not an answer. It sets a prior (the assessment's belief) and sits in
 * the ledger for calibration, but no fold treats it as evidence: not p, not depth, not memory, not the repair of an issue.
 */
export const CLAIM_SOURCE = "self-report";
export const isClaim = (e: { source: string }): boolean => e.source === CLAIM_SOURCE;

/** How deep an answer reached, lowest first (UNIFIED_MODEL 1.1). */
export const LEVELS = ["recall", "apply", "explain", "connect", "transfer"] as const;
export type Level = (typeof LEVELS)[number];
export type Condition = "exam" | "timed" | "selfGraded";
/** alone: they drove. hint: a nudge or a pointer. together: part of it was done with them. shown: a worked step (core/step-record.ts). */
export type HelpLevel = "alone" | "hint" | "together" | "shown";

export interface Evidence {
	at: string;
	/** What was asked: a tool call id, a card id, an exam item id. Two answers to the same item are one item. */
	item: string;
	correct: boolean;
	/** Help was given before the answer: counts as a miss, without a misconception. */
	hinted: boolean;
	source: EvidenceSource;
	kind: ItemKind;
	/** 0-1: how far this observation moves the estimate. */
	weight: number;
	/** Where it came from beyond the method: a chat id, an exam id, a card id. */
	ref?: string;
	/** What a wrong answer showed: a wrong idea (misconception) or something missing (gap), in the learner's words. */
	issue?: { kind: IssueKind; text: string };
	/** U02a: the depth the item asked for, the conditions it was answered under, the minutes it took, and the unit's p x R just before it. BKT ignores them. */
	level?: Level;
	conditions?: Condition[];
	minutes?: number;
	predicted?: number;
	/** How much help the step took (core/step-record.ts). Absent: the method does not say (quizzes, cards). hint and shown never move p; only alone counts as an unhelped answer. */
	help?: HelpLevel;
	/** U02b: the FSRS grade given (1 Again, 2 Hard, 3 Good, 4 Easy), when the method grades that finely (cards). Otherwise it follows from correct and hinted. */
	grade?: 1 | 2 | 3 | 4;
	/** How the app came to know it (core/learner-basis.ts). Stamped by observe(); an older row gets it from its source. Only shown rows move p. */
	basis?: Basis;
}
export type IssueKind = "misconception" | "gap";
export interface Issue {
	kind: IssueKind;
	text: string;
	/** The method that found it: lesson (teacher), probe, bridge, exam, card ... */
	source: EvidenceSource;
	ref?: string;
	at: string;
	/** The item it was found on. */
	item: string;
	/** Closed by a later right answer, without help, on a different item. */
	open: boolean;
}

/** The misconceptions and gaps the evidence shows, each open until repaired by a right unhelped answer on another item. */
/** A right answer given without help: what mastery and the repair of an open issue count. */
export const unhelped = (e: Pick<Evidence, "correct" | "hinted" | "help">): boolean => e.correct && !e.hinted && (!e.help || e.help === "alone");

export function issuesOf(evidence: readonly Evidence[]): Issue[] {
	return evidence.flatMap((e, i) => {
		if (!e.issue) return [];
		const repaired = evidence.slice(i + 1).some((l) => movesP(l) && unhelped(l) && l.item !== e.item);
		return [{ kind: e.issue.kind, text: e.issue.text, source: e.source, ...(e.ref ? { ref: e.ref } : {}), at: e.at, item: e.item, open: !repaired }];
	});
}

export interface Trace {
	p: number;
	state: SkillState;
	/** The time of the answer that mastered it. Once set the state stays mastered: progress only goes up. */
	masteredAt?: string;
	/** Answers that were wrong (not merely helped): wrong ideas to repair. */
	misconceptions: number;
}

/** One BKT step: Bayes on the answer, then the chance of learning from the practice, scaled by the weight. */
export function bktStep(p: number, e: Pick<Evidence, "correct" | "hinted" | "kind" | "weight" | "help">): number {
	if (e.help === "hint" || e.help === "shown") return p; // a nudged or worked step shows neither knowing nor a wrong idea
	const guess = BKT.guess[e.kind] ?? BKT.guess.free;
	const right = e.correct && (!e.hinted || e.help === "together"); // done together: right, at the small weight the step wrote
	const posterior = right
		? (p * (1 - BKT.slip)) / (p * (1 - BKT.slip) + (1 - p) * guess)
		: (p * BKT.slip) / (p * BKT.slip + (1 - p) * (1 - guess));
	const next = posterior + (1 - posterior) * BKT.learn;
	const w = Math.max(0, Math.min(1, e.weight));
	return p + w * (next - p);
}

/**
 * Replays the evidence from the prior. Mastered: p >= 0.95 and two different items answered right without help. Only shown rows
 * (judged answers) step p: a claim, a self-graded review card, a pass outside the app and a mere meeting are kept but never move it.
 */
export function traceSkill(prior: number, evidence: readonly Evidence[]): Trace {
	let p = prior;
	let masteredAt: string | undefined;
	let misconceptions = 0;
	const rightItems = new Set<string>();
	for (const e of evidence) {
		if (!movesP(e)) continue; // KNOW-CHECK: a self-report is a prior, not an answer; a self-graded card is not a judged one
		p = bktStep(p, e);
		if (unhelped(e)) rightItems.add(e.item);
		if (!e.correct && e.help !== "shown") misconceptions++;
		if (!masteredAt && p >= BKT.threshold && rightItems.size >= BKT.itemsNeeded) masteredAt = e.at;
	}
	const state: SkillState = masteredAt ? "mastered" : evidence.some(movesP) ? "learning" : "unknown";
	return { p, state, ...(masteredAt ? { masteredAt } : {}), misconceptions };
}

interface LooseMessage {
	role?: string;
	content?: unknown;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	details?: { kind?: string; correct?: boolean; dontKnow?: boolean; dismissed?: boolean; answeredAt?: string } | null;
}

/**
 * The graded quiz answers of a transcript, by the skill the quiz was about (its nodeId, see B04). Multiple-choice
 * verdicts are decided by code, so nothing is judged here. A dismissed question, a quiz about nothing, and an explain
 * (judged by the teacher, who calls `evidence`) give none. "I don't know" is a miss.
 */
export function evidenceFromTranscript(messages: readonly unknown[]): { skill: string; evidence: Evidence; question?: string }[] {
	const nodeOf = new Map<string, string>();
	const askedOf = new Map<string, string>();
	for (const m of messages as LooseMessage[]) {
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const b of m.content as { type?: string; id?: string; name?: string; arguments?: { nodeId?: unknown; question?: unknown } }[]) {
			if (b.type === "toolCall" && b.name === "quiz" && b.id && typeof b.arguments?.nodeId === "string" && b.arguments.nodeId) { nodeOf.set(b.id, b.arguments.nodeId); if (typeof b.arguments.question === "string") askedOf.set(b.id, b.arguments.question); }
		}
	}
	const out: { skill: string; evidence: Evidence; question?: string }[] = [];
	for (const m of messages as LooseMessage[]) {
		if (m.role !== "toolResult" || m.toolName !== "quiz" || m.isError || !m.toolCallId) continue;
		const d = m.details;
		const skill = nodeOf.get(m.toolCallId);
		if (!d || d.kind !== "quiz" || d.dismissed || !skill || typeof d.answeredAt !== "string") continue;
		out.push({ skill, ...(askedOf.has(m.toolCallId) ? { question: askedOf.get(m.toolCallId)! } : {}), evidence: { at: d.answeredAt, item: m.toolCallId, correct: d.dontKnow !== true && d.correct === true, hinted: false, source: "quiz", kind: "choice", weight: 1 } });
	}
	return out;
}
