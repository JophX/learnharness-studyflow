import { shownCourseName } from "./course-name.ts";

/** The browser tab's title for a chat: the chat title as a person reads it (no kind prefix) plus the app name. Shared by the
 *  server's page metadata and the chat view, which keeps the tab in step when the title changes (a bind retitles the chat). */
export const tabTitleOf = (title: string | undefined): string => {
	const t = (title ?? "").replace(/^(Concept|Path|Practice|Catch-up):\s*/, "").trim();
	return `${t || "Session"} · Learning Harness`;
};

/** The tab of a folder's page: the folder as the learner reads it ("Mobile Robotics", not StudyFlow's "MR"). */
export const folderTabTitle = (f: { title: string; name?: string } | null | undefined): string => `${f ? shownCourseName(f) : "Folder"} · Learning Harness`;
