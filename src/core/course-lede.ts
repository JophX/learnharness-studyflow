/**
 * The one sentence under a course's name: what is ahead and how far off it is, said the way a person says it
 * ("Re-exam on Friday 11 December, 30 days from now. Your third attempt."). Read aloud as written. The date is its own
 * segment so the page can set it in the stronger weight. Pure: `now` is passed in.
 */
import type { CourseContext, CourseView } from "./course-state.ts";

export interface LedePart { text: string; strong?: boolean }

const ORDINAL = ["", "first", "second", "third", "fourth", "fifth", "sixth"];
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Whole calendar days from `now`'s day to a YYYY-MM-DD day; null when it is not such a day. */
export function daysTo(iso: string | undefined, now: Date): number | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
	if (!m) return null;
	const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
	return Math.round((day - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
}

export function courseLede(view: Pick<CourseView, "flags">, ctx: Pick<CourseContext, "attempt" | "awaiting" | "dateText">, examDate: string | undefined, now: Date): LedePart[] {
	const out: LedePart[] = [];
	if (ctx.awaiting) out.push({ text: `${ctx.awaiting.what} ${ctx.awaiting.sat ? "sat" : "was"}${ctx.awaiting.dateText ? ` ${ctx.awaiting.dateText}` : ""}; the result is not in yet. ` });
	if (!view.flags.examPrep) return trim(out);
	const word = view.flags.resit ? "Re-exam" : "Exam";
	const days = daysTo(examDate, now);
	if (days === null || days < 0) {
		out.push({ text: ctx.dateText ? `${word} on ` : `${word} ahead; its date is not in StudyFlow yet.` });
		if (ctx.dateText) out.push({ text: ctx.dateText, strong: true }, { text: "." });
	} else {
		const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(examDate!)!;
		const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
		out.push({ text: `${word} on ` }, { text: `${WEEKDAY[d.getDay()]} ${d.getDate()} ${MONTH[d.getMonth()]}`, strong: true });
		out.push({ text: days === 0 ? ", today." : days === 1 ? ", tomorrow." : `, ${days} days from now.` });
	}
	const nth = ctx.attempt && ctx.attempt > 1 ? ORDINAL[ctx.attempt] ?? `${ctx.attempt}th` : "";
	if (nth) out.push({ text: ` Your ${nth} attempt.` });
	return trim(out);
}

function trim(parts: LedePart[]): LedePart[] {
	const last = parts[parts.length - 1];
	if (last) last.text = last.text.trimEnd();
	return parts;
}

export const ledeText = (parts: readonly LedePart[]): string => parts.map((p) => p.text).join("");

/** The days from today to the sitting, one mark each, for the page's runway: only when the sitting is 2 to 60 days off (closer needs no picture, further does not fit one). */
export function runwayDays(examDate: string | undefined, now: Date): { weekend: boolean }[] | null {
	const days = daysTo(examDate, now);
	if (days === null || days < 2 || days > 60) return null;
	return Array.from({ length: days + 1 }, (_, i) => {
		const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i).getDay();
		return { weekend: d === 0 || d === 6 };
	});
}
