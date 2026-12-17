/**
 * What a folder IS, decided in one place (11 Nov: "you're mixing up different pages ... if I go into a folder of a class, I see
 * whatever is loaded in there"). Every list and page asks this instead of guessing from which fields happen to be filled:
 *
 *   course    a course the learner takes: it has a lesson plan here, or it is a StudyFlow course
 *   review    the generated mixed-review bucket (questions across courses)
 *   calendar  a StudyFlow calendar label that is not a course ("· Sleep", a meeting): never listed, never a course page
 *   own       anything else the learner made: a topic of their own with its chats and files
 */
export type FolderRole = "course" | "review" | "calendar" | "own";

export const REVIEW_FOLDER = "mixed-review";

type RoleFields = { slug?: string; kind: "course" | "topic"; studyflowCode?: string; studyflowCourse?: string };

/** StudyFlow marks its own non-course calendars with a leading mark ("· Sleep"); a course code or name starts with a letter or digit. */
export function isCalendarLabel(name: string | undefined): boolean {
	return Boolean(name) && !/^[\p{L}\p{N}]/u.test(name!.trim());
}

export function folderRole(f: RoleFields): FolderRole {
	if (f.slug === REVIEW_FOLDER) return "review";
	if (f.kind === "course") return "course";
	const sf = f.studyflowCode ?? f.studyflowCourse;
	if (!sf) return "own";
	// Either name being a calendar label makes it a calendar, however the tie was stamped.
	return isCalendarLabel(f.studyflowCourse) || isCalendarLabel(f.studyflowCode) ? "calendar" : "course";
}

/** The folders a list shows, in the order it shows them: courses, then the learner's own, then the review bucket. Calendar labels are left out. */
export function groupFolders<T extends RoleFields>(folders: readonly T[]): { courses: T[]; own: T[]; review: T[] } {
	const out = { courses: [] as T[], own: [] as T[], review: [] as T[] };
	for (const f of folders) {
		const role = folderRole(f);
		if (role === "course") out.courses.push(f);
		else if (role === "own") out.own.push(f);
		else if (role === "review") out.review.push(f);
	}
	return out;
}
