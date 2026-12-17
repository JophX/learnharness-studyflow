import { fmtDue, fmtHours, fmtTime, isSatExam } from "@/src/core/when";
import { courseCodeRules, courseNamer, nameCourseCodes, shownCourseName } from "@/src/core/course-name";
import type { FolderSummary } from "@/src/core";
import type { SfToday } from "@/components/studyflow-panel";
import { targetFor } from "@/components/study-target";
import { blockLabel, hasSubTasks, subTaskOf, taskTitle } from "@/src/core/block-title";
import type { StudyTarget } from "@/components/study-timer";

/** The one thing Today offers to carry on with: a target for the timer, where it lands, and why it is the pick. */
export interface Continue {
	target: StudyTarget; to: string; hasDoc: boolean; title: string; why: string; /** The StudyFlow block it is, so the plan below does not list it a second time. */ blockId?: string;
	/** What in StudyFlow it was picked from, for a page that words it itself (a course page: pickCourseNext). */
	from?: { kind: "block"; when: "now" | "planned" | "missed"; context: string; block: SfToday["blocks"][number] } | { kind: "work"; work: SfToday["work"][number] };
}

const clock = fmtTime;
const daysTo = (iso: string, now: number) => Math.round((new Date(`${iso}T00:00:00`).getTime() - new Date(new Date(now).setHours(0, 0, 0, 0)).getTime()) / 86_400_000);

/**
 * What to study next, judged from what the app already knows (the person is not asked): the block on now, else the next
 * planned block, then the open work due soonest, then a missed block, then the course with the nearest exam that has a next
 * lesson. Only things that can open somewhere (a document or a course here) count. Null when there is nothing at all.
 */
export function pickContinue(data: SfToday | null | undefined, folders: FolderSummary[], now: number): Continue | null {
	const planned = pickPlanned(data, folders, now);
	if (planned) return planned;
	// Without StudyFlow's plan: the course whose exam is nearest, else the first with a lesson to teach.
	const courses = folders.filter((f) => f.kind === "course" && f.next);
	const dated = courses.filter((f) => f.examDate && daysTo(f.examDate, now) >= 0).sort((a, b) => daysTo(a.examDate!, now) - daysTo(b.examDate!, now));
	const f = dated[0] ?? courses[0];
	if (!f) return null;
	const lesson = f.lessons.find((l) => l.id === f.next);
	const days = f.examDate ? daysTo(f.examDate, now) : undefined;
	return { target: { label: lesson ? `${f.title}: ${lesson.title}` : f.title, folder: f.slug }, to: `/folder/${f.slug}`, hasDoc: false, title: lesson?.title ?? shownCourseName(f), why: `${shownCourseName(f)}${days !== undefined && days >= 0 ? ` · exam ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} d`}` : ""}` };
}

/**
 * The StudyFlow half of the pick, in its one order: the block on now, the next planned block, the open work due soonest, a
 * missed block. `only` (a folder slug) keeps it to one course: a course page leads with the same thing Today would name for it.
 */
export function pickPlanned(data: SfToday | null | undefined, folders: FolderSummary[], now: number, only?: string): Continue | null {
	const folderOf = (course: string, own?: string) => own ?? data?.courseFolders[course];
	/** Courses are said by name ("Mobile Robotics"), never by StudyFlow's code, wherever the folder holds the name. */
	const nameOf = courseNamer(folders, data?.courseFolders);
	const open = (folder: string | undefined, doc: { id: string } | undefined) => (doc ? `/doc/${encodeURIComponent(doc.id)}` : folder ? `/folder/${folder}` : null);
	const workOf = new Map((data?.work ?? []).map((w) => [w.taskId, w]));
	const fromBlock = (b: SfToday["blocks"][number], why: string): Continue | null => {
		const folder = folderOf(b.course, b.folder);
		const to = open(folder, b.doc);
		if (!to) return null;
		const work = b.taskId ? workOf.get(b.taskId) : undefined;
		const target = targetFor({ ...b, title: `${b.title} (${clock(b.startMs)})`, ...(folder ? { folder } : {}), ...(b.taskId ? { taskId: b.taskId } : {}) }, work);
		const lab = blockLabel(b.title, b.course);
		return { target, to, hasDoc: Boolean(b.doc), title: lab.title, why: lab.context ? why.replace(`${nameOf(b.course, b.folder)} · `, `${lab.context} · ${nameOf(b.course, b.folder)} · `) : why, blockId: b.id, from: { kind: "block", when: b.isActive ? "now" : b.isPast ? "missed" : "planned", context: lab.context, block: b } };
	};
	const mine = (x: { course: string; folder?: string }) => !only || folderOf(x.course, x.folder) === only;
	const study = (data?.blocks ?? []).filter((b) => !b.done && (b.kind === "study" || b.kind === "other") && mine(b));
	for (const b of study.filter((x) => x.isActive)) { const c = fromBlock(b, `${nameOf(b.course, b.folder)} · on now until ${clock(b.endMs)}`); if (c) return c; }
	for (const b of study.filter((x) => !x.isPast && !x.isActive).sort((a, c) => a.startMs - c.startMs)) { const c = fromBlock(b, `${nameOf(b.course, b.folder)} · planned ${clock(b.startMs)}`); if (c) return c; }
	for (const w of [...(data?.work ?? [])].filter((x) => !isSatExam(x, now) && mine(x)).sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999))) {
		const folder = folderOf(w.course, w.folder);
		const to = open(folder, w.doc);
		if (!to) continue;
		return { target: targetFor({ ...w, ...(folder ? { folder } : {}) }, w), to, hasDoc: Boolean(w.doc), title: w.title, why: `${nameOf(w.course, w.folder)}${fmtDue(w.dueAtMs, w.daysLeft) ? ` · ${fmtDue(w.dueAtMs, w.daysLeft)}` : ""}${fmtHours(w.remainingHours) ? ` · ${fmtHours(w.remainingHours)} to do` : ""}`, from: { kind: "work", work: w } };
	}
	for (const b of study.filter((x) => x.isPast).sort((a, c) => c.startMs - a.startMs)) { const c = fromBlock(b, `${nameOf(b.course, b.folder)} · planned ${clock(b.startMs)}, not done`); if (c) return c; }
	return null;
}

/** A StudyFlow task's title as a person reads it: its dash set properly, its points left out ("Assignment 2 – Scientific papers"). */
export const readableTask = (t: string): string => taskTitle(t).replace(/\s*\(?\d+\s*p\)\s*$/, "");

/** A name short enough for a button: whole when it fits, else its own name before the dash ("Assignment 3"), else cut. */
function buttonName(full: string, max = 38): string {
	if (full.length <= max) return full;
	const head = full.split(/\s+[–-]\s+/)[0]!.trim();
	return head && head.length <= max && head.length < full.length ? head : `${full.slice(0, max - 1).trimEnd()}…`;
}

/** What a course page leads with when StudyFlow has something of the course that comes before its exam: the words for the button, the line under it, and the pick it opens. */
export interface CourseNext { label: string; detail: string; pick: Continue; /** The deadline (ms) when it is work with one; undefined for a planned block. */ dueAtMs?: number; workHours?: number }

/**
 * A course's real next thing (user, 12 Nov: "does it make sense that the default button is study for the exam?"): the same pick Today
 * makes (pickPlanned), kept to this course. Null when StudyFlow has nothing of the course, or when the next thing IS the exam:
 * then the course page's own exam step leads (core/course-state.ts).
 */
export function pickCourseNext(data: SfToday | null | undefined, folder: FolderSummary, now: number): CourseNext | null {
	const pick = pickPlanned(data, [folder], now, folder.slug);
	if (!pick?.from) return null;
	/** The real due time of a task (else its days left), so the page can tell what is due soon. */
	const dueOf = (w: SfToday["work"][number] | undefined) => (w?.dueAtMs && Number.isFinite(w.dueAtMs) ? w.dueAtMs : w?.daysLeft !== undefined && Number.isFinite(w.daysLeft) ? new Date(now).setHours(0, 0, 0, 0) + Math.round(w.daysLeft) * 86_400_000 : undefined);
	const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
	if (pick.from.kind === "block") {
		const { when, context, block } = pick.from;
		const time = when === "now" ? `on now until ${clock(block.endMs)}` : when === "planned" ? `planned ${clock(block.startMs)}` : `planned ${clock(block.startMs)}, not done`;
		const rules = courseCodeRules([folder]);
		const ptitle = nameCourseCodes(pick.title, rules);
		const name = buttonName(ptitle);
		const bw = block.taskId ? (data?.work ?? []).find((x) => x.taskId === block.taskId) : undefined;
		const bdue = dueOf(bw);
		return { label: `Continue: ${name}`, detail: cap([...(name !== ptitle ? [ptitle] : []), ...(context ? [context] : []), time].join(" · ")), pick, ...(bdue !== undefined ? { dueAtMs: bdue } : {}), ...(bw?.remainingHours ? { workHours: bw.remainingHours } : {}) };
	}
	const w = pick.from.work;
	if (w.kind === "exam") return null;
	const all = data?.work ?? [];
	const sub = subTaskOf(w, all);
	const full = nameCourseCodes(sub ? readableTask(sub.step) : readableTask(w.title), courseCodeRules([folder]));
	const name = buttonName(full);
	const due = fmtDue(w.dueAtMs, w.daysLeft, now);
	const hours = fmtHours(w.remainingHours);
	return { label: `Work on ${name}`, detail: cap([...(name !== full ? [full] : []), ...(sub ? [`part of ${readableTask(sub.parent.title)}`] : []), ...(due ? [due] : []), ...(hours ? [`${hours} to do`] : [])].join(" · ")), pick, ...(dueOf(w) !== undefined ? { dueAtMs: dueOf(w)! } : {}), ...(w.remainingHours ? { workHours: w.remainingHours } : {}) };
}

/** The nearest deadline or exam still ahead: from the open work (real due time, else days left) and the calendar's exam and deadline blocks. Null when nothing is dated. */
export function pickNextDue(data: SfToday | null | undefined, now: number): { title: string; label: string; course: string; dueAtMs: number | undefined; daysLeft: number | undefined; taskId?: string } | null {
	if (!data) return null;
	const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
	const today = startOfDay(now);
	const readable = (t: string) => taskTitle(t).replace(/\s*\(\d+\s*p\)\s*$/, "");
	const rows: { at: number; title: string; label: string; course: string; dueAtMs: number | undefined; daysLeft: number | undefined; taskId?: string }[] = [];
	for (const w of data.work) {
		const real = w.dueAtMs !== undefined && Number.isFinite(w.dueAtMs) && w.dueAtMs > 0;
		const at = real ? w.dueAtMs! : w.daysLeft !== undefined && Number.isFinite(w.daysLeft) ? today + Math.round(w.daysLeft) * 86_400_000 : NaN;
		if (Number.isFinite(at) && startOfDay(at) >= today) rows.push({ at, title: w.title, label: subTaskOf(w, data.work) ? `${readable(subTaskOf(w, data.work)!.step)} (part of ${readable(subTaskOf(w, data.work)!.parent.title)})` : hasSubTasks(w, data.work) ? `${readable(w.title)} hand-in` : readable(w.title), course: w.course, dueAtMs: w.dueAtMs, daysLeft: w.daysLeft, taskId: w.taskId });
	}
	for (const b of [...data.blocks, ...data.exams]) {
		if ((b.kind === "exam" || b.kind === "deadline") && !b.done && startOfDay(b.startMs) >= today) rows.push({ at: b.startMs, title: b.title, label: readable(b.title), course: b.course, dueAtMs: b.startMs, daysLeft: undefined });
	}
	rows.sort((a, b) => a.at - b.at);
	return rows[0] ?? null;
}
