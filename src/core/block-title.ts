import { englishEventTitle } from "./event-title.ts";

/**
 * A StudyFlow block is titled "Deep Work · MB: Assignment 2- Scientific papers (10p): Paper selection": the kind of
 * block, the course, the task and the step. Where a person reads it, the step is the title and the task the context
 * ("Paper selection", "Assignment 2 · MB"). Only a title that has this exact shape (the course name then a colon, as
 * StudyFlow writes it) is taken apart; anything else is shown as written (in English event words). The data is untouched. Pure.
 */
export function blockLabel(title: string, course: string): { title: string; context: string } {
	const t = englishEventTitle(title).trim();
	const kind = t.indexOf(" · ");
	const rest = kind >= 0 && t.slice(kind + 3).startsWith(`${course}: `) ? t.slice(kind + 3) : t;
	if (!course || !rest.startsWith(`${course}: `)) return { title: t, context: "" };
	const body = rest.slice(course.length + 2);
	const cut = body.lastIndexOf(": ");
	if (cut <= 0 || cut + 2 >= body.length) return { title: body || t, context: "" };
	// "Assignment 2- Scientific papers (10p)" -> "Assignment 2": the part before the first dash is the task's own name.
	const task = body.slice(0, cut).split(/\s*[-–]\s+|-\s/)[0]!.trim();
	return { title: body.slice(cut + 2).trim(), context: task };
}

/** A StudyFlow task title as written ("Assignment 2- Scientific papers (10p)") with its typo-dash set properly: "Assignment 2 – Scientific papers (10p)". Pure. */
export function taskTitle(title: string): string {
	return englishEventTitle(title).replace(/(\S)- (?=\S)/, "$1 – ").trim();
}

/**
 * StudyFlow writes a sub-task as "<parent title>: <step>" next to the parent task, in the same course. The parent (the
 * longest such title) and the step, or null for a task that is not a sub-task. The one rule Today, the briefing and the
 * folder page share, so a sub-task's date is never shown under its parent's name. Pure.
 */
export function subTaskOf<T extends { course: string; title: string }>(task: { course: string; title: string }, work: readonly T[]): { parent: T; step: string } | null {
	let best: T | null = null;
	for (const p of work) {
		if (p.course === task.course && p.title.length > 0 && task.title.startsWith(`${p.title}: `) && task.title.length > p.title.length + 2 && (!best || p.title.length > best.title.length)) best = p;
	}
	return best ? { parent: best, step: task.title.slice(best.title.length + 2).trim() } : null;
}

/** A parent task: StudyFlow gives it no hours of its own (the work sits in its sub-tasks) but its date is the real hand-in. */
export const hasSubTasks = (task: { course: string; title: string }, work: readonly { course: string; title: string }[]): boolean =>
	work.some((o) => subTaskOf(o, [task]) !== null);
