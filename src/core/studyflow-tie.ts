/**
 * Which StudyFlow items belong to a folder. StudyFlow's items carry the course CODE ("MB"); a folder may have been tied by
 * code (`studyflowCode`), by the calendar name it was first stamped with (`studyflowCourse`, "MR" for Mobile Robotics, whose
 * code is "MB"), or only by name. Every comparison between a folder and a StudyFlow item goes through here, never
 * `item.course === folder.studyflowCourse`.
 */
export interface TieFolder { slug?: string; title?: string; name?: string; studyflowCode?: string; studyflowCourse?: string }
export interface TiedItem { course?: string; folder?: string }

const up = (s: string | undefined) => (s ?? "").trim().toUpperCase();

/** The folder's StudyFlow code: the one items carry. Falls back to the first tie it has. */
export function studyflowCodeOf(f: TieFolder | undefined | null, courseFolders?: Readonly<Record<string, string>>): string | undefined {
	if (!f) return undefined;
	const mapped = f.slug && courseFolders ? Object.entries(courseFolders).find(([, slug]) => slug === f.slug)?.[0] : undefined;
	return f.studyflowCode || mapped || f.studyflowCourse || undefined;
}

/** Every course label an item of this folder may carry: code, calendar name, and (as aliases) the title and full name. */
export function folderAliases(f: TieFolder | undefined | null, courseFolders?: Readonly<Record<string, string>>): Set<string> {
	const out = new Set<string>();
	if (!f) return out;
	for (const v of [studyflowCodeOf(f, courseFolders), f.studyflowCode, f.studyflowCourse, f.title, f.name]) if (v?.trim()) out.add(up(v));
	return out;
}

/** Does this StudyFlow item (block, work or exam) belong to the folder? The server's own folder stamp wins; else the course label against the folder's code, calendar name, title or name. */
export function itemBelongsToFolder(item: TiedItem, f: TieFolder | undefined | null, courseFolders?: Readonly<Record<string, string>>): boolean {
	if (!f) return false;
	if (item.folder && f.slug) return item.folder === f.slug;
	if (!item.course) return false;
	if (courseFolders && f.slug) { const mapped = courseFolders[item.course] ?? Object.entries(courseFolders).find(([c]) => up(c) === up(item.course))?.[1]; if (mapped) return mapped === f.slug; }
	return folderAliases(f, courseFolders).has(up(item.course));
}

/** A folder's items from a list of StudyFlow items. */
export function itemsOfFolder<T extends TiedItem>(items: readonly T[], f: TieFolder | undefined | null, courseFolders?: Readonly<Record<string, string>>): T[] {
	return items.filter((i) => itemBelongsToFolder(i, f, courseFolders));
}
