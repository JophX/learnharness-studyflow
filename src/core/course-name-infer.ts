/**
 * A course's full name from its own material. StudyFlow sometimes knows a course only by its code ("MATRIS"); the course PM / syllabus
 * the learner gathered usually states the real name ("Matrix computation and applications"). Pure: the caller reads the documents
 * and stores the result as the folder's `name` (never in StudyFlow, whose title stays the link).
 */

/** A title that is only a course code: one token, and it is StudyFlow's code or written like one (upper case / digits). */
export function titleIsOnlyCode(f: { title: string; studyflowCode?: string; studyflowCourse?: string }): boolean {
	const t = f.title.replace(/^[\s·•∙‧*.\-–—]+/u, "").trim();
	if (!/^[A-Za-z0-9]{2,12}$/.test(t)) return false;
	const known = [f.studyflowCode, f.studyflowCourse].some((c) => c && c.trim().toLowerCase() === t.toLowerCase());
	return known || t === t.toUpperCase();
}

const NOT_A_NAME = /^(contents?|table of contents|innehåll|introduction|abstract|preface|overview|course (pm|plan|information|syllabus|description)|syllabus|kurs-?(pm|plan|information)|planning|planering|schedule|schema|assignments?|exam|tentamen)\b/i;
const CODE_PREFIX = /^(?:[A-Z]{1,4}\d{2,4}[A-Z]{0,2}\d{0,4}|\d[A-Z]{2}\d{3,4}\w*)\s*[:\-–—,]?\s+/;

function acceptable(raw: string, code: string): string | undefined {
	let s = raw.replace(/\\/g, " ").replace(/\(page \d+\)/i, "").replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim();
	s = s.replace(CODE_PREFIX, "").replace(/\s*[,:\-–—]\s*$/, "").trim();
	if (s.length < 4 || s.length > 80) return undefined;
	if ((s.match(/\p{L}/gu) ?? []).length < 4 || !/\s|^\p{L}{5,}$/u.test(s)) return undefined;
	if (NOT_A_NAME.test(s) || s.toLowerCase() === code.toLowerCase() || /^\d/.test(s)) return undefined;
	return s;
}

/** The name the sections state: an explicit "Course name:" line first, then the first page's heading. Undefined when nothing names it. */
export function courseNameFromSections(sections: readonly { title?: string; page?: number; text: string }[], code: string): string | undefined {
	for (const sec of sections.slice(0, 3)) {
		const m = /^\s*(?:course (?:name|title)|kursnamn|kurs)\s*[:\-–]\s*(.+)$/im.exec(sec.text);
		const named = m?.[1] ? acceptable(m[1], code) : undefined;
		if (named) return named;
	}
	const first = sections[0];
	if (first && (first.page ?? 1) <= 1 && first.title) return acceptable(first.title, code);
	return undefined;
}
