/**
 * The companion (docs/design/COMPANION_CHAT.md): a general chat about the learner's calendar and progress. Pure parts:
 * the context it starts with (built from what the server gathered, before the first reply), the in-app links it may
 * offer (a closed grammar, so a link is always a page that exists), and the Today box's routing of a question.
 */
import { hasSubTasks, subTaskOf } from "./block-title.ts";

export interface CalBlock {
	/** How it went, told in either app (StudyFlow's reflection: flow, stuck). */
	reflection?: string;
	id: string;
	title: string;
	course: string;
	startMs: number;
	endMs: number;
	durationMin: number;
	kind: "study" | "lecture" | "exam" | "deadline" | "event" | "other";
	taskId?: string;
	done?: boolean;
}
export interface CalWork { taskId: string; course: string; title: string; remainingHours?: number; daysLeft?: number; dueAtMs?: number; kind?: string }
export interface CalStudied { atMs: number; minutes: number; label: string; /** The StudyFlow course code the minutes went to, when known. */ course?: string; blockId?: string; taskId?: string; /** Counted by StudyFlow itself (its Focus, ticks or logs), beyond this app's sessions. */ source?: "studyflow" }
/** A plan the course already has (prepared or begun): what start_studying's `plan` takes. */
export interface CompanionPlan { key: string; title: string; /** "not started", "step 2 of 5 (stopped at: X), 1 done", "finished" */ progress: string; touchedMs: number; exam?: boolean }
export interface CompanionCourse {
	/** Up to 5 existing plans, newest first. */
	plans?: CompanionPlan[];
	slug: string; title: string; code?: string; examDate?: string;
	lessonsDone: number; lessonsTotal: number; nextLesson?: string;
	shaky: string[]; fading: string[];
	/** From the learner model: ideas shown in judged answers (held), and ideas they only said they know. */
	held?: string[]; saidOnly?: string[];
	/** What the course's folder holds ("13 documents: 12 lecture slides, 1 old exam"), so the assistant knows there is something to look up. */
	materials?: string;
	/** How many documents the folder holds, and how many of them are old exams (undefined: not counted). */
	docCount?: number;
	oldExams?: number;
}
export interface CompanionInput {
	now: Date;
	/** StudyFlow is set up and answered at some point. */
	connected: boolean;
	/** The calendar was read from the last good answer, a newer one on its way. */
	stale: boolean;
	/** StudyFlow's newest read failed: it is not answering, and what is here was last seen at lastOkAt (ms). */
	down?: { lastOkAt: number };
	blocks: readonly CalBlock[];
	work: readonly CalWork[];
	studied: readonly CalStudied[];
	courses: readonly CompanionCourse[];
	/** Material asks already made, by key (see materialGap): each is made once, ever. */
	materialAsked?: readonly string[];
	/** What the learner just said in this conversation (their last few messages): a course or exam named here is the one to ask about. */
	talk?: string;
	recent: readonly { title: string; course?: string; atMs: number }[];
	/** StudyFlow course code -> display name, for blocks whose course is a bare code. */
	courseName?: (code: string) => string;
	/** What an upcoming piece of work IS in the course's own files (the brief's line for it, with its source), or undefined when the
	 *  files do not say. `title` is the item's own title, `parent` the task it is a step of. Absent in tests = none. */
	deliverable?: (course: string, title: string, parent?: string) => string | undefined;
}

import { dateLabel, nowHeader, relDays, whenLabel } from "./when.ts";

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hm = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayName = (ms: number) => { const d = new Date(ms); return `${WEEKDAY[d.getDay()]!.slice(0, 3)} ${d.getDate()} ${MONTH[d.getMonth()]!.slice(0, 3)}`; };
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const hours = (min: number) => `${Math.round(min / 6) / 10}h`;

/** StudyFlow's hours on a task are a planner's allowance (time it set aside around the learner's week), not the size of the
 *  deliverable: a paper pick plus an email carries 15h there. ONE phrasing for every context that shows them (the week, a
 *  course, a look-up), so the model reads them as an allowance and never leads with them as the workload. */
export const plannedHours = (h: number): string => `, StudyFlow set aside ${h}h`;
/** Said once under any list that shows `plannedHours`. */
export const PLANNED_HOURS_NOTE = "(\"set aside\" is the time StudyFlow's planner allowed for it, not how big the piece of work is; the brief says what is asked, so never state it as the workload)";

/** A past block of planned work that was not done: it ended, its work is not completed, and no study session was logged for it. */
export function isMissed(b: CalBlock, studied: readonly CalStudied[], now: Date): boolean {
	if (b.kind !== "study" || b.done || b.endMs >= now.getTime()) return false;
	return !studied.some((s) => (b.id && s.blockId === b.id) || (b.taskId && s.taskId === b.taskId && Math.abs(s.atMs - b.startMs) < 2 * DAY));
}

/** Blocks planned in the last `days` days (not today's unfinished ones), with how each went. */
export function pastWeek(input: Pick<CompanionInput, "blocks" | "studied" | "now">, days = 14) {
	const t = input.now.getTime();
	const since = startOfDay(t) - days * DAY;
	const past = input.blocks.filter((b) => b.kind === "study" && b.startMs >= since && b.endMs < t).sort((a, b) => a.startMs - b.startMs);
	const missed = past.filter((b) => isMissed(b, input.studied, input.now));
	const done = past.filter((b) => !missed.includes(b));
	return { past, missed, done, since };
}

export interface CourseWeekRow { course: string; blocks: number; plannedMin: number; done: number; missed: number; loggedMin: number }

/** The last `days` days per course: study blocks planned, ticked or tied to a study session (done), not (missed), and the minutes logged studying that course, tied to a block or not. */
export function weekByCourse(input: Pick<CompanionInput, "blocks" | "studied" | "now">, days = 7): CourseWeekRow[] {
	const { past, missed, since } = pastWeek(input, days);
	const t = input.now.getTime();
	const rows = new Map<string, CourseWeekRow>();
	const row = (c: string) => { const k = c.toUpperCase(); if (!rows.has(k)) rows.set(k, { course: c, blocks: 0, plannedMin: 0, done: 0, missed: 0, loggedMin: 0 }); return rows.get(k)!; };
	for (const b of past) {
		if (!b.course || b.course === "General") continue;
		const r = row(b.course);
		r.blocks++; r.plannedMin += b.durationMin || Math.round((b.endMs - b.startMs) / 60000);
		if (missed.includes(b)) r.missed++; else r.done++;
	}
	for (const s of input.studied) if (s.course && s.course !== "General" && s.atMs >= since && s.atMs <= t) row(s.course).loggedMin += s.minutes;
	return [...rows.values()].filter((r) => r.blocks || r.loggedMin).sort((a, b) => b.plannedMin - a.plannedMin || b.loggedMin - a.loggedMin);
}

/** The week by course in words, and the rule for reading it: the learner's own account outranks these marks. Empty when nothing was planned or logged. */
export function weekByCourseText(input: Pick<CompanionInput, "blocks" | "studied" | "now" | "courseName">, days = 7): string {
	const rows = weekByCourse(input, days);
	if (!rows.length) return "";
	const name = (c: string) => (input.courseName ? input.courseName(c) : c) || c;
	return [
		`Last ${days} days by course (study blocks planned vs ticked or tied to a study session; "logged" is time studied that was counted, whether or not it was tied to a block):`,
		...rows.map((r) => `- ${name(r.course)}: ${r.blocks} blocks planned (${hours(r.plannedMin)}), ${r.done} ticked, ${r.missed} not ticked; ${hours(r.loggedMin)} logged studying.`),
		`These marks come from ticks and logs, which the learner may not have made. When they say how their week went ("I missed the whole week", "I did a lot"), that is what happened: take it as the truth and plan from it, never argue from the marks, and never say a week was fine because a calendar says so.`,
	].join("\n");
}

export interface Deadline { when: string; daysLeft: number; kind: "exam" | "deadline" | "work"; course: string; title: string; remainingHours?: number; /** Set when `title` is a sub-task: the parent task it is part of (the date is the sub-task's own). */ parent?: string; /** A parent task with sub-tasks: its date is the hand-in. */ handIn?: boolean }

/** Exams and deadlines from now on, soonest first: the calendar's dated ones, then open work StudyFlow knows only by days left. */
export function upcomingDeadlines(input: Pick<CompanionInput, "blocks" | "work" | "now">, horizonDays = 45): Deadline[] {
	const today = startOfDay(input.now.getTime());
	const out: Deadline[] = [];
	const dated = new Set<string>();
	for (const b of input.blocks) {
		if ((b.kind !== "exam" && b.kind !== "deadline") || b.startMs < input.now.getTime() - DAY / 2 && b.endMs < input.now.getTime()) continue;
		const daysLeft = Math.round((startOfDay(b.startMs) - today) / DAY);
		if (daysLeft < 0 || daysLeft > horizonDays) continue;
		if (b.taskId) dated.add(b.taskId);
		out.push({ when: ymd(b.startMs), daysLeft, kind: b.kind, course: b.course, title: b.title });
	}
	for (const w of input.work) {
		// The real due timestamp when StudyFlow gives one; daysLeft is fractional and moves through the day.
		const real = w.dueAtMs !== undefined && Number.isFinite(w.dueAtMs) && w.dueAtMs > 0;
		const left = real ? Math.round((startOfDay(w.dueAtMs!) - today) / DAY) : w.daysLeft === undefined ? NaN : Math.round(w.daysLeft);
		if (dated.has(w.taskId) || !(left >= 0) || left > horizonDays) continue;
		const sub = subTaskOf(w, input.work);
		out.push({ when: real ? ymd(w.dueAtMs!) : ymd(today + left * DAY), daysLeft: left, kind: w.kind === "exam" ? "exam" : "work", course: w.course, title: sub ? sub.step : w.title, ...(sub ? { parent: sub.parent.title } : {}), ...(hasSubTasks(w, input.work) ? { handIn: true } : {}), ...(w.remainingHours !== undefined ? { remainingHours: w.remainingHours } : {}) });
	}
	return out.sort((a, b) => a.daysLeft - b.daysLeft || a.title.localeCompare(b.title));
}

export interface MaterialGap { key: string; slug: string; title: string; examDate: string; missing: string; /** They are talking about this course's exam: ask now, not "if it fits". */ asking?: boolean }

/**
 * The one thing worth asking the learner to add: a course with an exam still ahead whose folder is empty, holds a single
 * document, or holds no old exams. General: it reads only the folder's counts and the exam date, never a course name.
 * Courses already asked about (their key is in `asked`) are skipped; the soonest exam comes first. Pure.
 */
export function materialGap(courses: readonly CompanionCourse[], asked: readonly string[], now: Date, talk = ""): MaterialGap | null {
	const today = startOfDay(now.getTime());
	const gaps: (MaterialGap & { at: number; named: boolean })[] = [];
	const said = talk.toLowerCase();
	for (const c of courses) {
		if (!c.examDate || c.docCount === undefined) continue;
		const at = Date.parse(`${c.examDate}T00:00:00`);
		if (!Number.isFinite(at) || at < today) continue;
		const [kind, missing] = c.docCount === 0 ? ["none", "its folder is empty"] : c.docCount === 1 ? ["one", "its folder holds only one document"] : !c.oldExams ? ["no-exams", "its folder holds no old exams"] : [];
		if (!kind || !missing) continue;
		const key = `${c.slug}:${kind}`;
		const names = [c.title, c.code, c.slug.replace(/-/g, " ")].filter((n): n is string => Boolean(n) && n!.length >= 3).map((n) => n.toLowerCase());
		if (!asked.includes(key)) gaps.push({ key, slug: c.slug, title: c.title, examDate: c.examDate, missing, at, named: names.some((n) => said.includes(n)) });
	}
	// The course the conversation is about comes first; otherwise the soonest exam.
	gaps.sort((a, b) => Number(b.named) - Number(a.named) || a.at - b.at);
	const first = gaps[0];
	if (!first) return null;
	const asking = first.named && /\b(?:exams?|tentamen|tenta|midterm|finals?|test)\b/i.test(talk);
	return { key: first.key, slug: first.slug, title: first.title, examDate: first.examDate, missing: first.missing, ...(asking ? { asking: true } : {}) };
}

/** The context lines for a material gap: what to say, once, and where the learner adds files. */
export function materialGapText(g: MaterialGap): string {
	return [
		`## Something missing, to say once`,
		`- ${g.title} [course ${g.slug}]: the exam is ${g.examDate}, but ${g.missing}.`,
		g.asking ? `They are talking about this exam, so ask now, in this reply: one short sentence asking for the old exams (the marked ones especially: they show what the exam really asks) and any missing course material, with the course page as a link (the link tool, kind course): its "Add files" button takes them. Say it once; do not push.` : `If it fits the conversation, say this in one short sentence: what is missing, and that adding it (old exams show what the exam really asks) lets the lessons aim at it. Give the course page as a link (the link tool, kind course): its "Add files" button takes the files. Say it once and do not push: the app shows you this line this one time only.`,
	].join("\n");
}


/**
 * What a read says when StudyFlow is not answering (F-C-05): one wording for the context, the tools and the views, with the time
 * the data was last seen. "StudyFlow isn't answering; this is what was last seen at 08:12" (the day added when not today).
 */
export function notAnsweringNote(lastOkAtMs: number, now: Date): string {
	const d = new Date(lastOkAtMs);
	const sameDay = d.toDateString() === now.toDateString();
	return `StudyFlow isn't answering; this is what was last seen at ${hm(lastOkAtMs)}${sameDay ? "" : ` on ${WEEKDAY[d.getDay()]} ${d.getDate()} ${MONTH[d.getMonth()]}`}`;
}

/** The context the companion starts every turn with: all of it gathered before the first reply. */
export function companionContext(input: CompanionInput): string {
	const { now } = input;
	const name = (c: string) => (input.courseName ? input.courseName(c) : c) || c;
	const L: string[] = [];
	L.push(`# What you know about the learner's studies right now`);
	// First, before anything read from it, so even a weak model passes it on (F-F-09).
	const downNote = input.connected && input.down ? notAnsweringNote(input.down.lastOkAt, now) : "";
	if (downNote) L.push(`${downNote}. Any answer that uses the plan, blocks or deadlines below opens with that sentence, in those words: it may have changed since.`);
	L.push(nowHeader(now));
	if (!input.connected) {
		L.push(`StudyFlow (the learner's planner) is not connected to this app, so there is no calendar to read. Say so plainly if they ask about their schedule, and tell them it is connected in Settings. What follows comes from this app only.`);
	} else if (input.blocks.length === 0 && downNote) {
		L.push(`So the calendar could not be read: you do not know the schedule. Say that StudyFlow isn't answering; never call the plan empty.`);
	} else if (input.blocks.length === 0) {
		L.push(`The calendar itself has not been read yet (or is empty), so you do not know which blocks were done or missed. Do not guess at the schedule; you can look it up with calendar_range in a moment.`);
	} else {
		const from = Math.min(...input.blocks.map((b) => b.startMs)), to = Math.max(...input.blocks.map((b) => b.endMs));
		L.push(`The calendar below is StudyFlow's${input.down ? "" : input.stale ? " (the last good reading; a fresh one is on its way)" : ""}; it covers ${input.blocks.length ? `${ymd(from)} to ${ymd(to)}` : "no days"}. Anything outside that range is unknown to you, not empty.`);
	}

	const { past, missed, done, since } = pastWeek(input);
	const minutesOf = (bs: readonly CalBlock[]) => bs.reduce((a, b) => a + (b.durationMin || Math.round((b.endMs - b.startMs) / 60000)), 0);
	L.push(`\n## The last 14 days`);
	const readFrom = input.blocks.length ? Math.min(...input.blocks.map((b) => b.startMs)) : Infinity;
	if (past.length === 0) L.push(input.connected && readFrom > since + DAY ? `The calendar read starts ${ymd(readFrom)}, so these days are unknown to you, not empty: look them up with calendar_range before saying anything about them.` : `No study blocks were planned in this range.`);
	else {
		L.push(`Planned: ${past.length} study blocks (${hours(minutesOf(past))}). Done: ${done.length} (${hours(minutesOf(done))}). Missed: ${missed.length} (${hours(minutesOf(missed))}).`);
		const byCourse = weekByCourseText(input, 7);
		if (byCourse) L.push(byCourse);
		L.push(`Day by day, the last 7 days (older days: calendar_range):`);
		const days = [...new Set(past.filter((b) => b.startMs >= startOfDay(now.getTime()) - 7 * DAY).map((b) => startOfDay(b.startMs)))];
		for (const d of days) {
			const bs = past.filter((b) => startOfDay(b.startMs) === d);
			L.push(`- ${dayName(d)} (${relDays(Math.round((d - startOfDay(now.getTime())) / DAY))}): ` + bs.map((b) => `${hm(b.startMs)} ${name(b.course)} "${b.title}" (${hours(b.durationMin)}) ${missed.includes(b) ? "MISSED" : "done"} [block ${b.id}]`).join("; "));
		}
	}
	const inRange = input.studied.filter((s) => s.atMs >= startOfDay(now.getTime()) - 14 * DAY);
	const sessions = inRange.filter((s) => s.source !== "studyflow");
	const there = inRange.filter((s) => s.source === "studyflow");
	L.push(sessions.length ? `Time logged studying in this app in that range: ${hours(sessions.reduce((a, s) => a + s.minutes, 0))} over ${sessions.length} sessions.` : `Nothing was logged as studied in this app in that range.`);
	if (there.length) L.push(`Studied in StudyFlow itself on top of that (its Focus/pomodoro, ticks and logs, counted once): ${hours(there.reduce((a, s) => a + s.minutes, 0))}: ` + there.map((s) => `${dayName(s.atMs)} ${s.label} ${hours(s.minutes)}`).join("; ") + ".");
	const today = input.blocks.filter((b) => startOfDay(b.startMs) === startOfDay(now.getTime()) && b.kind !== "other").sort((a, b) => a.startMs - b.startMs);
	if (today.length) L.push(`\n## Today${downNote ? ` (${downNote}: say that first)` : ""}\n` + today.map((b) => `- ${whenLabel(b.startMs, b.endMs, now)} ${b.kind} ${name(b.course)} "${b.title}"${b.endMs < now.getTime() ? (b.done ? " (done)" : b.kind === "study" ? " (over, not done)" : " (over)") : ""} [block ${b.id}]`).join("\n"));

	const ahead = upcomingDeadlines(input).slice(0, 20);
	// What each piece of work is, in the course's own words, when the files have it: the first reply can then be right without a lookup.
	const what = deliverableNotes(input, ahead, 3);
	const unsaid = ahead.some((d, i) => d.kind !== "exam" && (!what[i] || what[i]!.startsWith("no brief")));
	L.push(`\n## Coming up, soonest first${ahead.some((d) => d.remainingHours !== undefined) ? ` ${PLANNED_HOURS_NOTE}` : ""}`);
	if (unsaid) L.push(`(A line with "the course files say" gives what that item is. A line without it has only StudyFlow's title and date: what the date is for is not known until look_up reads the brief. Never ask the learner what a hand-in contains before look_up has failed.)`);
	L.push(ahead.length ? ahead.map((d, i) => `- ${dateLabel(d.when, now)} ${d.kind === "work" ? "work due" : d.kind}: ${name(d.course)} "${d.parent ? `${d.title}" (part of "${d.parent}")` : d.handIn ? `${d.title}" hand-in` : `${d.title}"`}${d.remainingHours !== undefined ? plannedHours(d.remainingHours) : ""}${what[i] ? `; ${what[i]}` : ""}`).join("\n") : `Nothing dated in the next 45 days.`);
	const week = input.blocks.filter((b) => b.kind === "study" && b.startMs > now.getTime() && b.startMs < startOfDay(now.getTime()) + 8 * DAY);
	if (week.length) L.push(`Study blocks planned in the next 7 days: ${week.length} (${hours(minutesOf(week))}).`);

	L.push(`\n## Courses`);
	for (const c of input.courses) {
		const exam = c.examDate ? `, exam ${dateLabel(c.examDate, now)}` : "";
		L.push(`- ${c.title}${c.code ? ` [${c.code}]` : ""}: ${c.lessonsTotal ? `${c.lessonsDone}/${c.lessonsTotal} lessons done${c.nextLesson ? `, next: ${c.nextLesson}` : ""}` : "no lesson plan yet"}${exam}.${c.held?.length ? ` Held (shown): ${c.held.slice(0, 6).join(", ")}${c.held.length > 6 ? ` and ${c.held.length - 6} more` : ""}.` : ""}${c.shaky.length ? ` Shaky: ${c.shaky.slice(0, 6).join(", ")}.` : ""}${c.saidOnly?.length ? ` Said, not shown: ${c.saidOnly.slice(0, 4).join(", ")}.` : ""}${c.fading.length ? ` Fading: ${c.fading.slice(0, 6).join(", ")}.` : ""}${c.materials ? ` Materials: ${c.materials}.` : ""} [course ${c.slug}]`);
		if (c.plans?.length) L.push(`  Existing plans in ${c.title} (start_studying: pass a plan key to continue or reuse one of these; leave plan out for anything new, which always gets a fresh plan):\n` + c.plans.map((p) => `  - "${p.title}"${p.exam ? " (mock exam)" : ""} [plan ${p.key}]: ${p.progress}; last touched ${ymd(p.touchedMs)}`).join("\n"));
	}
	if (!input.courses.length) L.push(`No courses yet.`);
	const gap = materialGap(input.courses, input.materialAsked ?? [], now, input.talk);
	if (gap) L.push(`\n${materialGapText(gap)}`);
	if (input.recent.length) L.push(`\n## Recent sessions\n` + input.recent.slice(0, 8).map((r) => `- ${ymd(r.atMs)} (${relDays(Math.round((startOfDay(r.atMs) - startOfDay(now.getTime())) / DAY))}): ${r.title}${r.course ? ` (${r.course})` : ""}`).join("\n"));
	return L.join("\n");
}

/**
 * "Your week": a compact snapshot every session starts with, whatever its kind, so no agent asks what is already on the
 * learner's calendar. The past 7 days and the next 7 days, one line per day, each study block marked done / MISSED /
 * planned, then the open work with due dates. The details stay behind calendar_range.
 */
/** What each of the first `max` non-exam items is, from the course files: the excerpt with document and page, or the plain statement that none was found (so the model looks instead of asking). Later items get nothing. Never throws. */
export function deliverableNotes(input: Pick<CompanionInput, "deliverable">, items: Deadline[], max: number): (string | undefined)[] {
	if (!input.deliverable) return items.map(() => undefined);
	let n = 0;
	return items.map((d) => {
		if (d.kind === "exam" || n >= max) return undefined;
		n++;
		let note: string | undefined;
		try { note = input.deliverable!(d.course, d.title, d.parent); } catch { note = undefined; }
		return note ? `the course files say: ${note}` : `no brief found in the course files (look_up before asking the learner what it involves)`;
	});
}

/**
 * What is due in ONE course, for a session bound to it (a lesson): up to 4 upcoming deliverables/exams within 45 days, each with
 * the code-computed date label, in at most 400 characters. So "when is the project due?" is answered from the context, never refused.
 */
export function courseDueLine(input: Pick<CompanionInput, "blocks" | "work" | "now" | "courseName">, courseCode: string): string {
	const code = courseCode.trim().toUpperCase();
	if (!code) return "";
	const mine = upcomingDeadlines(input, 45).filter((d) => d.course.toUpperCase() === code).slice(0, 4);
	if (!mine.length) return "";
	const items: string[] = [];
	let len = "Due in this course: ".length;
	for (const d of mine) {
		const s = `${d.kind === "exam" && !/exam/i.test(d.title) ? `Exam ${d.title}` : d.title} — ${dateLabel(d.when, input.now)}`;
		if (len + s.length + 2 > 400) break;
		items.push(s);
		len += s.length + 2;
	}
	return items.length ? `Due in this course: ${items.join("; ")}. If the learner asks when something is due, say it from here.` : "";
}

export function weekSnapshot(input: CompanionInput, courseCode?: string): string {
	if (!input.connected) return "";
	const { now } = input;
	const name = (c: string) => (input.courseName ? input.courseName(c) : c) || c;
	const today = startOfDay(now.getTime());
	const rows = input.blocks.filter((b) => b.kind !== "other" && b.startMs >= today - 7 * DAY && b.startMs < today + 8 * DAY).sort((a, b) => a.startMs - b.startMs);
	const L = [`# Your week (StudyFlow calendar, read before this chat began; you already know it, so never ask the learner what they missed or planned)`];
	if (input.down) L.push(`${notAnsweringNote(input.down.lastOkAt, now)}. Anything you say from it starts with that sentence, in those words.`);
	if (!rows.length) L.push(`No blocks between ${ymd(today - 7 * DAY)} and ${ymd(today + 7 * DAY)}${input.blocks.length ? "" : " (the calendar has not been read yet; calendar_range can look)"}.`);
	for (const d of [...new Set(rows.map((b) => startOfDay(b.startMs)))]) {
		const state = (b: CalBlock) => b.kind === "study" ? (b.endMs >= now.getTime() ? "planned" : isMissed(b, input.studied, now) ? "MISSED" : "done") : b.kind === "lecture" ? "lecture" : b.kind;
		L.push(`- ${dayName(d)} (${relDays(Math.round((d - today) / DAY))}): ` + rows.filter((b) => startOfDay(b.startMs) === d).map((b) => `${hm(b.startMs)} ${name(b.course)} "${b.title}" ${state(b)}${b.reflection === "flow" ? " (went well)" : b.reflection === "stuck" ? " (got stuck)" : ""}`).join("; "));
	}
	const pw = pastWeek(input, 7);
	if (pw.past.length) L.push(`Last 7 days: ${pw.done.length} study blocks done, ${pw.missed.length} missed.`);
	const byCourse = weekByCourseText(input, 7);
	if (byCourse) L.push(byCourse);
	const ahead = upcomingDeadlines(input, 14).slice(0, 8);
	const what = deliverableNotes(input, ahead, 2).map((w) => (w && !w.startsWith("no brief") ? w.slice(0, 340) : undefined));
	if (ahead.length) L.push(`Due next: ` + ahead.map((d, i) => `${dateLabel(d.when, now)} ${d.kind === "work" ? "" : d.kind + " "}${name(d.course)} "${d.title}"${what[i] ? ` (${what[i]})` : ""}`).join("; "));
	const course = courseCode ? courseDueLine(input, courseCode) : "";
	if (course) L.push(course);
	return L.join("\n");
}

// ─── The links the companion may offer ───────────────────────────────────

const SEG = "[^/?#\\s]+";
/** The in-app pages a link may point to. Anything else is not one of ours and renders as ordinary text. */
const APP_LINKS: RegExp[] = [
	new RegExp(`^/folder/${SEG}$`), new RegExp(`^/concept/${SEG}$`), new RegExp(`^/path/${SEG}$`), new RegExp(`^/doc/${SEG}$`),
	/^\/review$/, /^\/today$/, /^\/concepts$/, /^\/study\?[^\s#]*$/,
];
export const isAppLink = (href: string) => APP_LINKS.some((re) => re.test(href));

export interface LinkSpec {
	kind: "course" | "study" | "catch-up" | "concept" | "path" | "review" | "today";
	label: string;
	/** course: the folder slug. study / catch-up: the StudyFlow course code. */
	course?: string;
	name?: string;
	block?: string;
	task?: string;
	minutes?: number;
	/** catch-up: the missed item. */
	item?: { id: string; title: string; date: string; kind: string };
}
const enc = encodeURIComponent;
/** The href for a validated spec; the caller has already checked that what it names exists. */
export function appLinkHref(s: LinkSpec): string | null {
	switch (s.kind) {
		case "course": return s.course ? `/folder/${enc(s.course)}` : null;
		case "concept": return s.name ? `/concept/${enc(s.name)}` : null;
		case "path": return s.name ? `/path/${enc(s.name)}` : null;
		case "review": return "/review";
		case "today": return "/today";
		case "study": {
			if (!s.course) return null;
			return `/study?course=${enc(s.course)}${s.task ? `&task=${enc(s.task)}` : ""}${s.block ? `&block=${enc(s.block)}` : ""}`;
		}
		case "catch-up": {
			if (!s.course || !s.item || !s.minutes) return null;
			return `/study?purpose=catch-up&kind=${enc(s.item.kind)}&item=${enc(s.item.id)}&itemTitle=${enc(s.item.title)}&itemDate=${enc(s.item.date)}&course=${enc(s.course)}&minutes=${Math.round(s.minutes)}${s.block ? `&block=${enc(s.block)}` : ""}`;
		}
	}
}
/** The markdown the reply carries; the message view turns an in-app link into a button. */
export function appLinkMarkdown(label: string, href: string): string {
	return `[${label.replace(/[\[\]\s]+/g, " ").trim()}](${href})`;
}

// ─── Where a question goes ────────────────────────────────────────────────

/**
 * The Today box takes a topic ("backpropagation": its learning path, or a search) or a question about the learner's own
 * studies ("what did I miss this week?", "am I behind for the exam?"). The second goes to the companion. The test is
 * deliberately plain: a first-person or schedule word, or a question about time or progress; a bare topic never matches.
 */
export function isAboutMyStudies(text: string): boolean {
	const t = text.trim().toLowerCase();
	if (t.split(/\s+/).length < 3) return false;
	const mine = /\b(i|i'm|i've|i'd|my|me|we|our)\b/.test(t);
	const plan = /\b(miss(ed|ing)?|behind|ahead|catch(ing)? up|schedule|calendar|deadline|deadlines|exam|exams|due|week|today|tomorrow|yesterday|this month|plan|progress|on track|fall(en)? behind|skipp?ed|studying|studied|revise|revision|prioriti[sz]e|where (do|should) i)\b/.test(t);
	return plan && (mine || /\?\s*$/.test(t)) || (mine && /\b(what|how much|how far|should)\b.*\b(study|studied|do|done|left)\b/.test(t));
}

// ─── The calendar tool's answer ───────────────────────────────────────────

/** The calendar between two local dates (YYYY-MM-DD, inclusive): each block with how it went. At most 31 days. */
export function describeRange(input: Pick<CompanionInput, "blocks" | "studied" | "now" | "courseName">, from: string, to: string): string {
	const a = Date.parse(`${from}T00:00:00`), b = Date.parse(`${to}T00:00:00`);
	if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error("Dates must be YYYY-MM-DD.");
	if (b < a) throw new Error("`to` is before `from`.");
	if (b - a > 30 * DAY) throw new Error("At most 31 days at a time.");
	const t = input.now.getTime();
	const name = (c: string) => (input.courseName ? input.courseName(c) : c) || c;
	const rows = input.blocks.filter((x) => x.startMs >= a && x.startMs < b + DAY && x.kind !== "other").sort((x, y) => x.startMs - y.startMs);
	if (!rows.length) {
		const known = input.blocks.length ? `The calendar I can see covers ${ymd(Math.min(...input.blocks.map((x) => x.startMs)))} to ${ymd(Math.max(...input.blocks.map((x) => x.endMs)))}.` : "I have no calendar reading at all right now.";
		return `Nothing in ${from} to ${to}. ${known} A day outside it is unknown, not empty.`;
	}
	return rows.map((x) => {
		const state = x.kind === "study" ? (x.endMs >= t ? "planned" : isMissed(x, input.studied, input.now) ? "MISSED" : "done") : x.kind === "lecture" ? (x.endMs >= t ? "scheduled" : "took place (attendance is not tracked)") : x.kind === "event" ? "fixed: their own event, study blocks are planned around it" : x.kind;
		return `${whenLabel(x.startMs, x.endMs, input.now)} | ${x.kind} | ${name(x.course)} | ${x.title} | ${state} | ${x.kind === "event" ? "event" : "block"} ${x.id}`;
	}).join("\n");
}
