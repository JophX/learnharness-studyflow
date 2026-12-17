/**
 * D02: before and after an anchor (UNIFIED_MODEL 1.2, 3.x). The relation of an anchor to now (ahead, attended, missed) is
 * an input to the selector, not a session type. For one anchor and the units it covers this gives the moves that follow:
 *   ahead + will attend: a 10-20 minute prepare move (pretest and predict, with what to listen for);
 *   ahead + will not attend: nothing;
 *   attended: within 48 hours a free-recall-then-gaps retain move over everything the anchor covered;
 *   missed: learn moves for the units not yet held, due before the next anchor that builds on them.
 * Pure. The selector and agenda import `anchorMoves`; they are not edited here.
 */
import type { CatchUpKind } from "./catch-up.ts";
import { daysUntil } from "./study-dates.ts";

export type Relation = "ahead" | "attended" | "missed";
export type AttendPolicy = "attend" | "self";

/** The doctrine for study.md (U06 owns that file): one paragraph on anchors, to be absorbed there. */
export const ANCHOR_DOCTRINE =
	"A lecture, lab, seminar, reading or piece of work is an anchor. Before one you will attend, ask what you already think and what to listen for, in 10 to 20 minutes. Within two days after one you attended, recall it from memory first, then fill the gaps. After one you missed, teach what it covered before the next anchor that needs it. The relation to the anchor changes the first move; the lesson is the same.";

export const PREPARE_MIN = 10;
export const PREPARE_MAX = 20;
export const RETAIN_HOURS = 48;

export interface RelAnchor { unit: string; kind?: CatchUpKind; title: string; date?: string; mandatory?: boolean }
export interface RelUnit { id: string; statement: string; plannedMin: number; held: boolean }
export interface RelOpts { attendedAt?: string; policy?: AttendPolicy }

/** `selfStudy`: a past anchor nobody marked, in a self-taught course (StudyFlow's lecture mode): the move is the same as for a missed one, the word is not "missed". */
export function relationOf(a: RelAnchor, now: Date, o: RelOpts = {}): { relation: Relation; willAttend: boolean; selfStudy: boolean } {
	const willAttend = !!a.mandatory || o.policy === "attend";
	if (o.attendedAt) return { relation: "attended", willAttend, selfStudy: false };
	if (a.date && daysUntil(a.date, now) < 0) return { relation: "missed", willAttend, selfStudy: o.policy === "self" && !a.mandatory };
	return { relation: "ahead", willAttend, selfStudy: false };
}

export interface AnchorMove {
	kind: "learn" | "retain";
	method: "pretest-predict" | "free-recall-then-gaps" | "teach";
	units: string[];
	minutes: number;
	why: string;
	prepare?: true;
	recallFirst?: true;
	listenFor?: string[];
	/** Retain moves end here (ISO time). */
	by?: string;
	/** Learn moves for a missed anchor are due on this date. */
	dueBy?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
/** "can name the parts" -> "name the parts". */
const listenText = (s: string) => s.replace(/^\s*(can|is able to|be able to)\s+/i, "").trim();

export interface MoveInput extends RelOpts {
	anchor: RelAnchor;
	now: Date;
	units: readonly RelUnit[];
	/** Minutes the session has; caps a prepare move. */
	minutes?: number;
	/** The next anchor that builds on this one: a missed anchor's learn moves are due before it. */
	next?: { date: string; title: string };
}

export function anchorMoves(i: MoveInput): AnchorMove[] {
	const { relation, willAttend, selfStudy } = relationOf(i.anchor, i.now, i);
	const open = i.units.filter((u) => !u.held);
	if (relation === "ahead") {
		if (!willAttend || !open.length) return [];
		const want = clamp(open.length * 3, PREPARE_MIN, PREPARE_MAX);
		return [{
			kind: "learn", method: "pretest-predict", prepare: true, units: open.map((u) => u.id),
			minutes: i.minutes !== undefined ? Math.min(want, i.minutes) : want,
			listenFor: open.map((u) => listenText(u.statement)),
			why: `${i.anchor.title} is coming and you will be there: guess first, so you know what to listen for.`,
		}];
	}
	if (relation === "attended") {
		const by = new Date(new Date(i.attendedAt!).getTime() + RETAIN_HOURS * 3_600_000);
		if (i.now.getTime() > by.getTime() || !i.units.length) return [];
		return [{
			kind: "retain", method: "free-recall-then-gaps", recallFirst: true, units: i.units.map((u) => u.id),
			minutes: clamp(i.units.length * 3, 5, 15), by: by.toISOString(),
			why: `You were at ${i.anchor.title}: write what you remember, then fill the gaps.`,
		}];
	}
	if (!open.length) return [];
	return [{
		kind: "learn", method: "teach", units: open.map((u) => u.id), minutes: open.reduce((a, u) => a + u.plannedMin, 0),
		...(i.next ? { dueBy: i.next.date.slice(0, 10) } : {}),
		why: `${selfStudy ? `${i.anchor.title} is yours to study` : `You missed ${i.anchor.title}`}${i.next ? `; ${i.next.title} builds on it` : ""}.`,
	}];
}
