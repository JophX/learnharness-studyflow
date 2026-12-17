/**
 * What the lesson page header needs beyond the transcript (DESIGN 7.5): the course, the lesson, the course map and the
 * end of the study block. Read when the page opens; the minutes left are then counted down in the browser.
 */
import { shownCourseName } from "../core/course-name.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LessonPageOptions } from "../core/lesson-page.ts";
import { chatStore } from "../store/chats.ts";
import { getFolder } from "../store/folders.ts";
import { agendaFor } from "./agenda.ts";
import { studyflowToday } from "./studyflow.ts";

/** Does this session teach a lesson (so it opens as a page by default)? */
export function isLessonSession(record: Pick<ChatRecord, "folder" | "lesson" | "purpose" | "planner" | "kind" | "atLesson">): boolean {
	if (record.kind === "practice" || record.planner || record.atLesson) return false;
	return record.purpose === "lesson" || (Boolean(record.folder) && Boolean(record.lesson));
}

/** The lesson page facts for a chat record, or undefined when it is not a lesson session. Read by the page load and by GET /api/chats/[id],
 *  so a chat bound to a lesson mid-conversation (start_studying) shows the page without a reload. */
export async function lessonPageFor(record: Parameters<typeof lessonMetaFor>[0] & Parameters<typeof isLessonSession>[0]) {
	return isLessonSession(record) ? await lessonMetaFor(record) : undefined;
}

export async function lessonMetaFor(record: Pick<ChatRecord, "folder" | "lesson" | "studyflow" | "purpose" | "catchUp" | "kind" | "planner" | "title"> & { id?: string }, now: Date = new Date()): Promise<Omit<LessonPageOptions, "now" | "live">> {
	// U06: the agenda's frame line and time plan (read, never logged: the turn logs its own).
	let agenda: { frame: string; plan: string } | undefined;
	try {
		const view = await agendaFor(record, { ...(record.id ? { chatId: record.id } : {}), sessions: chatStore.listChats(), now, log: false });
		if (view) agenda = { frame: view.frame, plan: view.plan };
	} catch {
		// no agenda: the header just shows the lesson
	}
	const folder = record.folder ? getFolder(record.folder) : null;
	const lesson = folder?.lessons.find((l) => l.id === record.lesson);
	let blockEndMs: number | undefined;
	const blockId = record.studyflow?.blockId;
	if (blockId) {
		try {
			const today = await studyflowToday(false, now);
			if (today.ok) blockEndMs = today.blocks.find((b) => b.id === blockId)?.endMs;
		} catch {
			// StudyFlow offline: the page just shows no minutes.
		}
	}
	return {
		...(folder ? { course: shownCourseName(folder) } : {}),
		...(lesson ? { lessonId: lesson.id, lessonTitle: lesson.title } : {}),
		...(folder && folder.lessons.length ? { lessons: folder.lessons.map((l) => ({ id: l.id, title: l.title, status: l.status })) } : {}),
		...(agenda ? { agenda } : {}),
		...(blockEndMs !== undefined ? { blockEndMs } : {}),
	};
}
