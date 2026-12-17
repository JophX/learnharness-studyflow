/**
 * First contact (UNIFIED_MODEL 3.8, U00): nothing is taught before the app knows where the learner stands.
 * Code decides whether a session is a first contact, what the learner already holds from other courses, and whether
 * two goals conflict that only they can weigh; the principle and its five moves (shared/13-opening.md) tell the teacher
 * what to do with it. Pure: the IO side (src/server/session-brief.ts) gathers the input. Works for any purpose and any kind
 * of item (a lecture, a lab, a lesson, a reading, a piece of work), never only for lecture catch-ups (rule 31).
 */
import { daysUntil } from "./study-dates.ts";

/** Fewer observations than this on the session's units and their prerequisites, and the app does not know them yet. */
export const FIRST_CONTACT_OBSERVATIONS = 2;
/** Until the agenda has a leftover list (U05), a session shorter than this may be too short for both goals. */
export const SHORT_SESSION_MINUTES = 45;
/** The most items the "held from other courses" line names. */
export const HELD_MAX = 5;

export interface FirstContactInput {
	/** Observations (evidence rows, `held` notes, review cards) on the session's units and their prerequisites. */
	observations: number;
	/** Earlier sessions in this folder that did something (not stubs). */
	earlierSessions: number;
}

/** Purposes that never get an opening: a quick question, a check-in, and the sessions that are an assessment or a setup of their own. */
const NO_OPENING = new Set(["ask", "checkin", "course-probe", "course-setup", "expedition-debrief"]);
export const hasOpening = (purpose: string | undefined): boolean => !purpose || !NO_OPENING.has(purpose);

export function firstContact(input: FirstContactInput): boolean {
	return input.observations < FIRST_CONTACT_OBSERVATIONS && input.earlierSessions === 0;
}

/** Something the learner holds that this session rests on, and the course it was learned in. */
export interface HeldElsewhere { concept: string; course: string }

/** The "Held from other courses" line: up to five items, each with its course; undefined when there are none. */
export function heldLine(items: readonly HeldElsewhere[]): string | undefined {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const h of items) {
		const key = `${h.concept}\u0000${h.course}`;
		if (!h.concept || !h.course || seen.has(key)) continue;
		seen.add(key);
		out.push(`${h.concept} (${h.course})`);
		if (out.length === HELD_MAX) break;
	}
	return out.length ? `Held from other courses: ${out.join(", ")}.` : undefined;
}

export interface ConflictInput {
	firstContact: boolean;
	/** The minutes this session has. */
	minutes?: number;
	/** What comes next (a lecture, a lab, any anchor) and when, "YYYY-MM-DD". */
	next?: { title: string; date: string };
	/** Dated graded work; one due within 48 hours that needs a named detail makes the second kind of conflict. */
	due?: { title: string; date: string }[];
	now: Date;
}

/**
 * The one conflict only the learner can weigh: too few minutes for both the big picture and a detail something close
 * needs. Undefined when there is none. U05 replaces the minutes test with "the agenda's leftover is not empty".
 */
export function conflictLine(i: ConflictInput): string | undefined {
	if (i.minutes === undefined || !(i.minutes < SHORT_SESSION_MINUTES)) return undefined;
	const nextDays = i.next?.date ? daysUntil(i.next.date, i.now) : Number.NaN;
	if (i.firstContact && i.next && nextDays >= 0 && nextDays <= 1) {
		return `Conflict: ${i.minutes} min cannot cover both the big picture and the details, and "${i.next.title}" comes ${nextDays === 0 ? "today" : "tomorrow"} with no frame for this yet. Ask once, naming both: (a) the big picture of this, so that "${i.next.title}" makes sense, or (b) the specifics that "${i.next.title}" uses. If they do not answer, take the big picture.`;
	}
	const due = (i.due ?? []).map((d) => ({ ...d, days: daysUntil(d.date, i.now) })).filter((d) => d.days >= 0 && d.days <= 2).sort((a, b) => a.days - b.days)[0];
	if (due) {
		return `Conflict: ${i.minutes} min cannot cover both the big picture and the detail that "${due.title}" (due ${due.days === 0 ? "today" : due.days === 1 ? "tomorrow" : "in 2 days"}) needs. Ask once, naming both: (a) the big picture, or (b) the specific detail for "${due.title}". If they do not answer, take the big picture.`;
	}
	return undefined;
}

export interface OpeningInput extends ConflictInput {
	held?: readonly HeldElsewhere[];
}

/** The brief's opening lines, each left out when it has no data. Empty when this is not a first contact. */
export function openingBriefLines(i: OpeningInput): string[] {
	if (!i.firstContact) return [];
	return [`First contact: yes`, heldLine(i.held ?? []), conflictLine(i)].filter((l): l is string => Boolean(l));
}
