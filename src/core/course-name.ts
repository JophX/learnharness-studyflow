/**
 * A folder's name as the learner reads it. `title` is the name StudyFlow knows a linked course by (often its code: "PRESTANDA");
 * `name` is the course's full name when the folder holds one ("Performance Programming"). A calendar name can carry a leading
 * mark ("· Sleep"): it is not part of the name and is never shown.
 */
export function shownCourseName(f: { title: string; name?: string }): string {
	const clean = (s: string | undefined) => (s ?? "").replace(/^[\s·•∙‧*.\-–—]+/u, "").trim();
	return clean(f.name) || clean(f.title) || f.title;
}

/** The code to show beside the full name, when the folder has both and they differ ("PRESTANDA" beside "Performance Programming"). */
export function shownCourseCode(f: { title: string; name?: string; studyflowCode?: string }): string | undefined {
	const name = shownCourseName(f);
	const code = (f.studyflowCode ?? f.title).trim();
	return f.name && code && code.toUpperCase() !== name.toUpperCase() ? code : undefined;
}

/**
 * A course as StudyFlow names it (its code, "MB") -> the name the learner reads ("Mobile Robotics"), through the folder the course
 * lives in: the folder given, else the one StudyFlow's code maps to. A code with no folder is shown as it is (without a leading mark).
 */
export function courseNamer(folders: readonly { slug: string; title: string; name?: string }[], courseFolders: Readonly<Record<string, string>> | undefined): (code: string, folder?: string) => string {
	const bySlug = new Map(folders.map((f) => [f.slug, f]));
	const upper = new Map(Object.entries(courseFolders ?? {}).map(([c, slug]) => [c.toUpperCase(), slug]));
	return (code, folder) => {
		const f = bySlug.get(folder ?? courseFolders?.[code] ?? upper.get(code.toUpperCase()) ?? "") ?? folders.find((x) => x.title.toUpperCase() === code.toUpperCase());
		return f ? shownCourseName(f) : shownCourseName({ title: code });
	};
}

/** A course code and the name it stands for. */
export interface CodeRule { code: string; name: string }

const MARK = /^[\s·•∙‧*.\-–—]+/u;
/** The codes a folder is known by (StudyFlow's code, its calendar name, a code-only title) mapped to the course's name; only for folders that HAVE a name. */
export function courseCodeRules(folders: readonly { title: string; name?: string; studyflowCode?: string; studyflowCourse?: string }[]): CodeRule[] {
	const out = new Map<string, string>();
	for (const f of folders) {
		if (!f.name?.trim()) continue;
		const name = shownCourseName(f);
		for (const raw of [f.studyflowCode, f.studyflowCourse, f.title]) {
			const code = (raw ?? "").replace(MARK, "").trim();
			if (code.length >= 2 && /^[A-Z][A-Z0-9]*$/.test(code) && code !== name && !out.has(code)) out.set(code, name);
		}
	}
	return [...out].map(([code, name]) => ({ code, name }));
}

/**
 * Display only (never stored): a whole-word, case-sensitive course code in a text becomes the course's name ("the MB course" ->
 * "the Mobile Robotics course"). Left alone: a code inside a path or URL ("mb/Slides", "MB.pdf", "x.com/MB"), a unit ("5 MB"), a longer word ("MBA").
 */
const escapeRe = (c: string) => c.replace(/[^A-Za-z0-9]/g, (ch) => `\\${ch}`);
export function nameCourseCodes(text: string, rules: readonly CodeRule[]): string {
	if (!text || !rules.length) return text;
	const by = new Map(rules.map((r) => [r.code, r.name]));
	const alt = [...by.keys()].sort((x, y) => y.length - x.length).map(escapeRe).join("|");
	const re = new RegExp("(?<![\\w/\\\\.:@#-])(?<!\\d\\s?)(" + alt + ")(?![\\w/\\\\@-]|\\.\\w)", "g");
	return text.replace(re, (m) => by.get(m) ?? m);
}
