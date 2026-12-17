import type { StudyTarget } from "@/components/study-timer";
import type { SfWork } from "@/components/studyflow-panel";

/** The StudyFlow target for a block or a piece of work: the timer carries it to Finish. */
export function targetFor(item: { title: string; course: string; folder?: string; taskId?: string; id?: string; doc?: { id: string } }, work?: SfWork): StudyTarget {
	const step = work?.passport;
	return {
		label: item.title,
		...(item.folder ? { folder: item.folder } : {}),
		...(item.doc ? { doc: item.doc.id } : {}),
		studyflow: { course: item.course, ...(item.taskId ? { taskId: item.taskId } : {}), ...(item.id ? { blockId: item.id } : {}), ...(step ? { step } : {}) },
	};
}
