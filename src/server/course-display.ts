import { shownCourseName } from "../core/course-name.ts";
import { listFolders } from "../store/folders.ts";

/**
 * The name the learner (and the model) should use for a course, given its folder slug, its StudyFlow code ("MB"), its calendar name or its title.
 * "Mobile Robotics", never "MB" / "MR". Unknown input is returned as it is.
 */
export function courseDisplayName(folderOrCode: string | undefined | null): string {
	const q = (folderOrCode ?? "").trim();
	if (!q) return "";
	const up = q.toUpperCase();
	const f = listFolders().find((x) => x.slug === q) ?? listFolders().find((x) => [x.studyflowCode, x.studyflowCourse, x.title, x.name].some((c) => c && c.toUpperCase() === up));
	return f ? shownCourseName(f) : q;
}
