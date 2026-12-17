import { courseNameFromSections, titleIsOnlyCode } from "../core/course-name-infer.ts";
import { getFolder, setFolderName } from "../store/folders.ts";
import { docSections, studyDocs } from "../store/library.ts";

/**
 * A course StudyFlow names only by its code gets its full name from the course's own course PM / syllabus, stored as the folder's
 * display name. Local only: StudyFlow's title is never written. Nothing in the material names it -> the code stays. Returns the name stored.
 */
export function inferCourseName(slug: string): string | undefined {
	try {
		const f = getFolder(slug);
		if (!f || f.name?.trim() || !titleIsOnlyCode(f)) return undefined;
		for (const doc of studyDocs(slug).filter((d) => d.role === "course_pm")) {
			const name = courseNameFromSections(docSections(doc.id), f.title);
			if (name && setFolderName(slug, name)) return name;
		}
	} catch (e) {
		console.error("[inferCourseName]", slug, e);
	}
	return undefined;
}
