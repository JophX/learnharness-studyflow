/**
 * The IO side of the session brief (DESIGN 9.6): reads StudyFlow's day (cached in studyflowToday)
 * and the chat's StudyFlow target, and hands the pure formatter its input.
 */
import { shownCourseName } from "../core/course-name.ts";
import * as fs from "node:fs";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { isLessonSession } from "../core/lesson-logistics.ts";
import { assignmentLabel, findAssignmentText, servedWork, sessionBrief, type SessionBriefInput } from "../core/session-brief.ts";
import { catchUpItemOf, catchUpNextOf, matchItemDocs, type CatchUpItem } from "../core/catch-up.ts";
import { firstContact, hasOpening, type HeldElsewhere } from "../core/first-contact.ts";
import { conceptName, type ConceptSession } from "../store/concepts.ts";
import { getFolder, getPlan, isCourseFolder, lessonPrerequisites } from "../store/folders.ts";
import { docTextPath, folderTitle, libraryConcepts, listDocs } from "../store/library.ts";
import { sessionConcepts } from "../store/pack-input.ts";
import { conceptIndex, learnerModel } from "./learner-model.ts";
import { studyflowToday, type StudyflowToday } from "./studyflow.ts";
import { studyflowCodeOf } from "../core/studyflow-tie.ts";
import { stores } from "./stores.ts";

type Reader = (now: Date) => Promise<StudyflowToday>;
let reader: Reader | null = null;
/** Test seam: a fake StudyFlow reader (null restores the real one). */
export function setStudyflowReader(next: Reader | null): void {
	reader = next;
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The folder's documents that belong to a missed item: matched by number, date or title words in names and the text's head. */
export function itemMaterial(folder: string | undefined, item: CatchUpItem) {
	if (!folder) return [];
	const head = (id: string) => { try { return fs.readFileSync(docTextPath(id), "utf8").slice(0, 2000); } catch { return ""; } };
	return matchItemDocs(listDocs(folder).map((d) => ({ ...d, text: head(d.id) })), item);
}

type OpeningRecord = Pick<ChatRecord, "folder" | "studyflow" | "catchUp" | "lesson" | "concepts" | "purpose" | "kind" | "planner" | "title" | "atLesson" | "messages">;
/** The sessions the first-contact test looks at: the store's list, and which of them is this one. */
export interface BriefSessions { sessions: readonly (ConceptSession & { messageCount?: number })[]; chatId?: string }

/** U00: does the app know this session's units? Fewer than two observations on them and their prerequisites, and no earlier session in the folder. */
export function isFirstContact(record: OpeningRecord, ctx: BriefSessions): { firstContact: boolean; held: HeldElsewhere[] } {
	const empty = { firstContact: false, held: [] as HeldElsewhere[] };
	if (record.planner || record.kind === "practice" || !hasOpening(record.purpose)) return empty;
	// A loose chat with no course, item or planner target has nothing to open on.
	if (!record.folder && !record.catchUp && !record.studyflow && !record.lesson) return empty;
	const cuItem = record.catchUp ? catchUpItemOf(record.catchUp) : undefined;
	const matched = cuItem ? new Set(itemMaterial(record.folder, cuItem).map((d) => d.id)) : new Set<string>();
	const names = new Set([
		...sessionConcepts(record),
		...(record.folder && record.lesson ? lessonPrerequisites(record.folder, record.lesson).map(conceptName) : []),
		...(matched.size ? libraryConcepts().concepts.filter((c) => c.docs.some((d) => matched.has(d.doc))).map((c) => c.name) : []),
	]);
	const index = conceptIndex(ctx.sessions);
	const model = learnerModel({ sessions: ctx.sessions });
	let observations = 0;
	for (const n of names) { const c = index.get(n); if (c) observations += c.notes.length + (c.review ? 1 : 0); }
	// This course's own judged answers (a claim is not an observation; what another course showed is told below, as held elsewhere).
	if (record.folder) {
		const plan = getPlan(record.folder);
		const ids = new Set([...(plan ? plan.modules.flatMap((m) => m.skills.flatMap((s) => [s.id, ...(s.map ?? [])])) : []), ...model.course(record.folder).map((k) => k.id)]);
		for (const id of ids) observations += model.record(record.folder, id)?.evidence.length ?? 0;
	}
	const earlierSessions = record.folder ? ctx.sessions.filter((s) => s.folder === record.folder && s.id !== ctx.chatId && !s.planner && (s.messageCount ?? 99) > 2).length : 0;
	if (!firstContact({ observations, earlierSessions })) return empty;
	// What they hold from other courses: the session's concepts and their neighbours that judged answers elsewhere SHOWED (solid or
	// familiar in the learner model), never a topic that only came up in another course's lesson list (gap 9).
	const near = new Set<string>(names);
	for (const n of names) for (const l of index.get(n)?.links ?? []) near.add(conceptName(l.other));
	const held: HeldElsewhere[] = [];
	for (const k of model.about([...near], record.folder)) {
		if ((k.level !== "solid" && k.level !== "familiar") || !k.shown?.course || k.shown.partial || k.shown.course === record.folder) continue;
		held.push({ concept: k.name, course: folderTitle(k.shown.course) });
	}
	return { firstContact: true, held };
}

/** The brief for a session with a folder or a StudyFlow target; undefined when there is nothing to tell. */
export async function sessionBriefFor(record: OpeningRecord, now: Date = new Date(), opening?: { firstContact: boolean; held: HeldElsewhere[] }): Promise<string | undefined> {
	const target = record.studyflow;
	if (!target && !record.folder && !record.catchUp) return undefined;
	const cuItem = record.catchUp ? catchUpItemOf(record.catchUp) : undefined;
	const cuNext = record.catchUp ? catchUpNextOf(record.catchUp) : undefined;
	const catchUp = record.catchUp && cuItem ? { item: cuItem, minutes: record.catchUp.minutes, ...(cuNext ? { next: cuNext } : {}), material: itemMaterial(record.folder, cuItem).map((d) => d.title) } : undefined;
	try {
		const folder = record.folder ? getFolder(record.folder) : null;
		const today = await (reader ?? ((n) => studyflowToday(false, n)))(now);
		const ok = today.ok;
		const block = ok ? (target?.blockId ? today.blocks.find((b) => b.id === target.blockId) : undefined) : undefined;
		const taskId = target?.taskId ?? block?.taskId;
		const work = ok && taskId ? today.work.find((w) => w.taskId === taskId) : undefined;
		const code = target?.course ?? work?.course ?? block?.course ?? studyflowCodeOf(folder);
		const exam = ok && code ? today.exams.find((e) => e.course === code) : undefined;
		const examDate = exam ? isoDay(new Date(exam.startMs)) : folder?.examDate;
		const scoped = ok ? today.work.filter((w) => w.daysLeft !== undefined && (!code || w.course === code)) : [];
		const taskTitle = [block?.title, work?.title, record.title].find((t) => t && assignmentLabel(t));
		const sheet = taskTitle && record.folder && target
			? findAssignmentText(
				listDocs(record.folder).filter((d) => d.kind !== "note").sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map((d) => ({ title: d.title, text: (() => { try { return fs.readFileSync(docTextPath(d.id), "utf8"); } catch { return ""; } })() })),
				taskTitle)
			: undefined;
		// A claimed concept is checked only when it matters: this is a course session, or the topic keeps coming up (two or
		// more sessions). A one-off curiosity keeps its claim on record and is never quizzed (8 Nov 2026, the user).
		const courseSession = Boolean(record.folder && ((f) => f && isCourseFolder(f))(getFolder(record.folder)));
		const seen = new Map<string, number>();
		for (const c of stores.chatStore.listChats()) for (const n of new Set((c.concepts ?? []).map(conceptName))) seen.set(n, (seen.get(n) ?? 0) + 1);
		const claimed = learnerModel().claimedNotShown({ ...(record.folder ? { folder: record.folder } : {}), concepts: [...sessionConcepts(record), ...(record.folder && record.lesson ? lessonPrerequisites(record.folder, record.lesson) : [])] }, 3, (u) => courseSession || (seen.get(u) ?? 0) >= 2);
		// Who does the work (docs/LESSON_ARCHITECTURE.md 14): the dated work this session serves. Its own task when it has
		// one; else the course's work that the session's names point at; else, for a session in the course, its exam.
		const lessonTitle = record.folder && record.lesson ? folder?.lessons.find((l) => l.id === record.lesson)?.title : undefined;
		const ownDue = work ? (work.dueAtMs ?? (work.daysLeft !== undefined ? now.getTime() + work.daysLeft * 86_400_000 : undefined)) : undefined;
		const serves = work && ownDue !== undefined
			? { title: work.title, dueAtMs: ownDue }
			: servedWork(ok ? today.work.filter((w) => !code || w.course === code) : [], [record.title, block?.title, work?.title, lessonTitle, cuItem?.title], now.getTime())
				?? (exam ? { title: exam.title, dueAtMs: exam.startMs } : undefined);
		const input: SessionBriefInput = {
			...(isLessonSession(record) ? { lesson: true } : {}),
			...(taskTitle && record.folder && target ? { assignment: { label: assignmentLabel(taskTitle)!.label, ...(sheet ? { doc: sheet.doc, text: sheet.text } : {}) } } : {}),
			...(block ? { block: { title: block.title, startMs: block.startMs, endMs: block.endMs } } : {}),
			...(work ? { work: { taskId: work.taskId, title: work.title, ...(work.daysLeft !== undefined ? { daysLeft: work.daysLeft } : {}) } } : {}),
			...((folder ? shownCourseName(folder) : code) || examDate ? { course: { ...((folder ? shownCourseName(folder) : code) ? { name: folder ? shownCourseName(folder) : code } : {}), ...(examDate ? { examDate } : {}) } } : {}),
			...(catchUp ? { catchUp } : {}),
			...(claimed.length ? { claimed } : {}),
			...(opening?.firstContact ? { opening } : {}),
			...(record.folder ? { setup: { folder: record.folder, docs: listDocs(record.folder).filter((d) => d.kind !== "note").length } } : {}),
			...(serves ? { serves } : {}),
			deadlines: scoped.map((w) => ({ title: w.title, date: isoDay(w.dueAtMs ? new Date(w.dueAtMs) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.round(w.daysLeft!))) })),
		};
		return sessionBrief(input, now) || undefined;
	} catch {
		return catchUp ? sessionBrief({ catchUp, ...(opening?.firstContact ? { opening } : {}) }, now) : undefined;
	}
}
