/**
 * The task tree of one chat, for the side panel: the engine's lesson tree joined to StudyFlow's open work, drawn by
 * src/core/task-tree.ts. Also the one write a finished part queues: when the last step of a part closes, the part's
 * sub-task is ticked in StudyFlow, once, through the outbox (an ordinary `update_task`, the same relay a finished task uses).
 */
import { subTaskOf } from "../core/block-title.ts";
import { taskTreeView, type TaskTreeView, type TreeWork } from "../core/task-tree.ts";
import { chatStore } from "../store/chats.ts";
import { enqueueOutbox, flushOutbox, studyflowQuick } from "./studyflow.ts";
import { getLessonTree, type LessonTree } from "./lesson-tree.ts";

const openWork = (): TreeWork[] => (studyflowQuick().value?.work ?? []).map((w) => ({ taskId: w.taskId, course: w.course, title: w.title, dueAtMs: w.dueAtMs }));

/** The view of a chat's lesson, or undefined when the chat has no lesson plan. Never throws. */
export function taskTreeFor(chatId: string): TaskTreeView | undefined {
	try {
		const tree = getLessonTree(chatId);
		if (!tree) return undefined;
		const detours = chatStore.getChat(chatId)?.runbook?.detours ?? [];
		return taskTreeView({ lesson: tree, work: openWork(), detours });
	} catch {
		return undefined;
	}
}

/** A part that ends in handing something in is closed by the learner's word, never by the last step closing. */
export const HAND_IN = /\b(hand(ing)?[ -]?in|submit|submission|present(ation)?|upload|email|e-mail)\b/i;

/** Pure: the one write a finished part is owed, or null (steps still open, no sub-task, or a hand-in part). */
export function partDoneItem(tree: { nodes: readonly { status: string }[]; stage: string; studyflow?: { taskId?: string } }, chatId: string, work: readonly TreeWork[]): { id: string; action: "update_task"; group: string; label: string; params: { taskId: string; completed: true } } | null {
	const taskId = tree.studyflow?.taskId;
	if (!taskId) return null;
	const live = tree.nodes.filter((n) => n.status !== "skipped");
	if (live.length === 0 || tree.stage !== "full" || live.some((n) => n.status !== "done")) return null;
	const task = work.find((w) => w.taskId === taskId);
	const sub = task ? subTaskOf(task, [...work]) : null;
	if (!task || !sub || HAND_IN.test(sub.step)) return null;
	return { id: `part-${taskId}`, action: "update_task", group: `part-${chatId}`, label: `${sub.step}: finished`, params: { taskId, completed: true } };
}

/**
 * Queue ONE write when every step of the chat's lesson is closed and the chat serves a part of a bigger StudyFlow task.
 * The id is per sub-task, so asking again changes nothing. Returns true when it queued. Never throws.
 */
export function relayPartDone(chatId: string): boolean {
	try {
		const tree = getLessonTree(chatId);
		const item = tree ? partDoneItem(tree, chatId, openWork()) : null;
		if (!item) return false;
		const ok = enqueueOutbox(item);
		if (ok) void flushOutbox().catch(() => undefined);
		return ok;
	} catch {
		return false;
	}
}
