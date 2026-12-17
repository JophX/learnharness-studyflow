/**
 * Opening a catch-up session (D02): find the course folder by its StudyFlow name (or create it), then create the
 * session for the missed item (any kind) or resume the one already going for it. Works with an empty folder: no documents
 * and no lessons are needed. The first turn starts by itself and, when no document matches the item, asks for it.
 */
import { blockLabel } from "../core/block-title.ts";
import { catchUpItemOf, catchUpStartText, catchUpWrapUpText, normalizeCatchUpRecord, type CatchUp, type StoredCatchUp } from "../core/catch-up.ts";
import { buildLessonStartSteer } from "../core/contracts/jobs.ts";
import { newCatchUpWrapUpMessage } from "../core/native-messages.ts";
import { resolveSessionRole } from "../core/settings-resolution.ts";
import { chatStore } from "../store/chats.ts";
import { ensureFolder, folderSlug, getFolder, listFolders, updateFolderMeta } from "../store/folders.ts";
import { listDocs } from "../store/library.ts";
import { readSettings } from "../store/settings.ts";
import { deliverJobResult } from "./jobs.ts";
import { itemMaterial } from "./session-brief.ts";

/** The folder for a StudyFlow course name: its studyflowCourse, its title or its slug (any case); else a new one. */
export function folderForCourse(course: string): string {
	const want = course.trim().toLowerCase();
	const hit = listFolders().find((f) => f.studyflowCourse?.toLowerCase() === want)
		?? listFolders().find((f) => f.title.toLowerCase() === want || f.slug === folderSlug(course));
	if (hit) {
		if (!hit.studyflowCourse) updateFolderMeta(hit.slug, { studyflowCourse: course });
		return hit.slug;
	}
	const slug = ensureFolder(course);
	updateFolderMeta(slug, { studyflowCourse: course });
	return slug;
}

export function startCatchUp(link: CatchUp, queue: (steer: ReturnType<typeof buildLessonStartSteer>) => void = (s) => void deliverJobResult(s).catch((err) => console.error("[catch-up] start queueing failed:", err))): { id: string; title: string; folder: string; resumed?: true } {
	const slug = folderForCourse(link.course);
	const studyflow = { course: link.course, ...(link.block ? { blockId: link.block } : {}) };
	const mine = chatStore.listChats().find((c) => {
		const cu = (c as unknown as { catchUp?: StoredCatchUp }).catchUp;
		return c.folder === slug && cu !== undefined && catchUpItemOf(cu).id === link.item.id;
	});
	if (mine) {
		const rec = chatStore.getChat(mine.id)!;
		chatStore.patchChat(mine.id, { catchUp: { ...normalizeCatchUpRecord(rec.catchUp as StoredCatchUp), item: link.item, minutes: link.minutes, ...(link.next ? { next: link.next } : {}) }, studyflow });
		return { id: mine.id, title: mine.title, folder: slug, resumed: true };
	}
	const chat = chatStore.createChat(`Catch-up: ${blockLabel(link.item.title, link.course).title}`.slice(0, 120));
	const stamp = resolveSessionRole("teacher", readSettings());
	if (stamp) chatStore.saveSettings(chat.id, stamp);
	bindCatchUp(chat.id, link, queue);
	return { id: chat.id, title: chat.title, folder: slug };
}

/** Make an existing session the catch-up session for this item: filed in the course folder (the teacher's from turn one), the
 *  teacher's start queued. startCatchUp uses it for a new session; the companion's start_studying for the open one,
 *  with the learner's last words (`carryIn`) so the start reads what they meant. */
export function bindCatchUp(chatId: string, link: CatchUp, queue: (steer: ReturnType<typeof buildLessonStartSteer>) => void = (s) => void deliverJobResult(s).catch((err) => console.error("[catch-up] start queueing failed:", err)), carryIn?: string): string {
	const slug = folderForCourse(link.course);
	const studyflow = { course: link.course, ...(link.block ? { blockId: link.block } : {}) };
	chatStore.setFolder(chatId, slug);
	// The missed item is a scheduling fact, never the lesson's frame (10 Nov): the teacher reads it as what the time is for, from the
	// session brief. No synthetic probe_done: the record makes this the teacher's chat (core/chat-role.ts).
	chatStore.patchChat(chatId, { purpose: "catch-up", catchUp: { item: link.item, minutes: link.minutes, ...(link.next ? { next: link.next } : {}) }, studyflow });
	queue(buildLessonStartSteer(chatId, catchUpStartText(link, itemMaterial(slug, link.item).length > 0, { folder: slug, docs: listDocs(slug).filter((d) => d.kind !== "note").length }, carryIn)));
	return slug;
}

/**
 * The safety net for the still-to-do list: when the minutes run out, or Finish is pressed, and no list is stored,
 * wake the teacher once (the lesson-start wake path; it waits for a running turn to end). Never blocks the caller.
 */
export async function nudgeCatchUpWrapUp(chatId: string, queue: (steer: ReturnType<typeof newCatchUpWrapUpMessage>) => void = (s) => void deliverJobResult(s).catch((err) => console.error("[catch-up] wrap-up queueing failed:", err))): Promise<"queued" | "already" | "has-list" | "not-catch-up"> {
	const rec = chatStore.getChat(chatId);
	if (!rec?.catchUp) return "not-catch-up";
	if (rec.catchUp.stillToDo || rec.catchUp.stillToDoAt) return "has-list";
	const steer = newCatchUpWrapUpMessage(chatId, catchUpWrapUpText(catchUpItemOf(rec.catchUp as StoredCatchUp).kind));
	if (rec.messages.some((m) => (m as { id?: string }).id === steer.id) || nudged.has(chatId)) return "already";
	nudged.add(chatId);
	queue(steer);
	return "queued";
}
const nudged = new Set<string>();
