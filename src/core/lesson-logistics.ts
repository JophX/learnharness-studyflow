/**
 * Logistics a lesson never says (docs/LESSON_ARCHITECTURE.md 6 and 8.2): deadlines, countdowns, step lists with
 * minutes, and self-ratings. Pure. The section guard holds a lesson's first message that matches LOGISTICS; the
 * question guard refuses a self-rating before the first graded activity; the rubric (P7) reuses these sets.
 */
import type { ChatRecord } from "./contracts/chat.ts";
import { probeTargetFormat } from "./native-messages.ts";

const DATE_WORDS = /(?:\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}|mon|tue|wed|thu|fri|sat|sun)/.source;

export const LOGISTICS: readonly RegExp[] = [
	/\b\d+\s+days?\b.{0,40}\b(?:exam|deadline|due|part)\b/i,
	/\bnext \d+ days\b/i,
	/\bdue (?:on )?(?:mon|tue|wed|thu|fri|sat|sun)/i,
	new RegExp(String.raw`^\s*\|.*\b${DATE_WORDS}\b.*\|`, "im"), // a table row holding a date
	/\b\d+\s*min(?:utes)? in \d+ steps\b/i,
];

/** The calendar as the lesson's frame (ENG-10, 10 Nov: "You missed Wednesday's Shaders block, so here is the spine of it"):
 *  that they missed something, that this is a catch-up, or which day it was. Why the time exists is a scheduling fact,
 *  never the opening. Narrow on purpose: a bridge to earlier work ("last week you built the triangle") is not this. */
export const CALENDAR_FRAME: readonly RegExp[] = [
	/\byou (?:missed|skipped)\b/i,
	/\bmissed (?:the |your |this |that |last |(?:mon|tues|wednes|thurs|fri|satur|sun)day'?s? )?(?:\w+ )?(?:lecture|lab|class|seminar|week)\b/i,
	/\bcatch-up\b|\b(?:let'?s|we(?:'ll| will| can)?) catch up\b/i,
	/\b(?:mon|tues|wednes|thurs|fri|satur|sun)day'?s (?:\w+ ){0,3}(?:block|lecture|lab|class|seminar|session)\b/i,
];

export const SELF_RATING: readonly RegExp[] = [
	/\bhow (?:comfortable|familiar|confident)\b/i,
	/\brate (?:yourself|your)\b/i,
	/\bwhat do you (?:already )?know about\b/i,
];

/** Probing is invisible: nothing a learner reads says they are being checked, or quotes a claim back at them (docs 10.5, 10.7). */
export const PROBE_TALK: readonly RegExp[] = [
	/\byou (?:said|claimed|marked|told me) (?:you|that you)\b/i,
	/\blet'?s (?:see|check) (?:if|whether|how much) you\b/i,
	/\bprove (?:it|that)\b/i,
	/\b(?:test|quiz) (?:you|your)\b/i,
	/\bhow (?:well|much) do you (?:know|remember)\b/i,
];

/** The course check never says it is ending: only probe_next's stop ends it (13 Nov: "Last stretch" at question 8 and "Wrapping up"
 *  at 9, with eleven more to come). "That last question was clumsy" is about the one before, so a bare "last question" is not here. */
export const CHECK_END_TALK: readonly RegExp[] = [
	/\blast stretch\b/i,
	/\bwrap(?:ping|s)? (?:it |this |things )?up\b/i,
	/\b(?:nearly|almost) (?:done|finished|through|at the end)\b/i,
	/\bone (?:last|final)\b/i,
	/\b(?:final|last few|last couple of|last two|last three) (?:questions?|ones?|things?|areas?|topics?)\b/i,
	/\b(?:a few|two|three|\d+) (?:more )?questions? (?:left|to go)\b/i,
	/\bbefore (?:we|I) (?:finish|wrap|stop|conclude|close)\b/i,
];
export const matchesCheckEndTalk = (text: string): boolean => CHECK_END_TALK.some((re) => re.test(text));

export const YESNO: readonly RegExp[] = [
	/\bdoes (?:that|this) make sense\b/i,
	/\bdo you understand\b/i,
	/\bready\?/i,
	/\bshall we\b/i,
];

export const matchesLogistics = (text: string): boolean => LOGISTICS.some((re) => re.test(text));
export const matchesCalendarFrame = (text: string): boolean => CALENDAR_FRAME.some((re) => re.test(text));
export const matchesSelfRating = (text: string): boolean => SELF_RATING.some((re) => re.test(text));
export const matchesProbeTalk = (text: string): boolean => PROBE_TALK.some((re) => re.test(text));
export const matchesYesNo = (text: string): boolean => YESNO.some((re) => re.test(text));

/** A lesson session: a course lesson, or a study or catch-up session that teaches (not a companion, planner, quick question or mixed review). */
export function isLessonSession(record: Pick<ChatRecord, "kind" | "lesson" | "planner" | "atLesson" | "folder" | "messages">): boolean {
	return record.kind !== "companion" && (Boolean(record.lesson) || (record.kind !== "practice" && !record.planner && !record.atLesson && record.folder !== "mixed-review" && probeTargetFormat(record.messages) !== "quick"));
}
