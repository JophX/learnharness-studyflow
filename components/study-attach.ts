import type { SfToday } from "@/components/studyflow-panel";

/** One StudyFlow block or piece of open work that a timer without StudyFlow work can be attached to. */
export interface AttachChoice {
	key: string;
	label: string;
	studyflow: { course: string; taskId?: string; blockId?: string; step?: { courseId: string; nodeId: string; label?: string } };
}

/**
 * What a finished timer can be recorded against: today's blocks first, then open work, those of the
 * timer's own course folder before the rest. The first choice of the timer's own course is the likely one.
 */
export function attachChoices(data: Pick<SfToday, "blocks" | "work"> | null | undefined, folder?: string): { choices: AttachChoice[]; likely: string | null } {
	if (!data) return { choices: [], likely: null };
	const items: (AttachChoice & { mine: boolean; rank: number })[] = [];
	for (const b of data.blocks) {
		if (b.done || (b.kind !== "study" && b.kind !== "other")) continue;
		items.push({ key: `b:${b.id}`, label: b.title, mine: Boolean(folder && b.folder === folder), rank: b.isActive ? 0 : b.isPast ? 2 : 1, studyflow: { course: b.course, blockId: b.id, ...(b.taskId ? { taskId: b.taskId } : {}) } });
	}
	const workRank = new Map(data.work.map((w) => [w.taskId, w.daysLeft ?? 999]));
	for (const w of data.work) {
		items.push({ key: `w:${w.taskId}`, label: w.title, mine: Boolean(folder && w.folder === folder), rank: 3 + Math.min(workRank.get(w.taskId) ?? 999, 999) / 1000, studyflow: { course: w.course, taskId: w.taskId, ...(w.passport ? { step: w.passport } : {}) } });
	}
	items.sort((a, b) => Number(b.mine) - Number(a.mine) || a.rank - b.rank);
	const choices = items.map(({ key, label, studyflow }) => ({ key, label, studyflow }));
	return { choices, likely: items[0]?.mine ? items[0].key : null };
}
