/** "Coming up in the course" for a lesson chat: the folder's next lessons, its StudyFlow deadlines and the exam. Reads only. */
import { buildTimeline, type TimelineItem } from "../core/lesson-map.ts";
import { upcomingDeadlines } from "../core/companion.ts";
import { getFolder } from "../store/folders.ts";
import { companionInput } from "./companion.ts";
import { conceptMap } from "./library.ts";
import { stores } from "./stores.ts";

export async function lessonTimeline(chatId: string, now = new Date()): Promise<{ items: TimelineItem[]; shaky: string[] }> {
	const chat = stores.chatStore.getChat(chatId);
	const folder = chat?.folder ? getFolder(chat.folder) : null;
	if (!chat || !folder) return { items: [], shaky: [] };
	const codes = [folder.studyflowCode, folder.studyflowCourse, folder.title].filter(Boolean).map((c) => c!.toUpperCase());
	let deadlines: ReturnType<typeof upcomingDeadlines> = [];
	try {
		deadlines = upcomingDeadlines(await companionInput(now), 60).filter((d) => codes.includes(d.course.toUpperCase()));
	} catch {
		// StudyFlow unreachable: the lessons and exam date still show.
	}
	const shaky = [...conceptMap().values()].filter((c) => c.state === "shaky" && (c.folders ?? []).includes(folder.slug)).map((c) => c.name);
	const items = buildTimeline({ lessons: folder.lessons, lessonId: chat.lesson, deadlines, ...(folder.examDate ? { examDate: folder.examDate } : {}), now });
	return { items, shaky };
}
