/**
 * C03: what a document in a course folder is for. Heuristics from the file name first, then the text; a document
 * neither settles is "unsure" and left to a model (src/server/doc-roles.ts) or the learner. Pure, and never a guess:
 * a wrong role is worse than none.
 */
export const DOC_ROLES = ["course_pm", "lecture_notes", "lecture_slides", "exercise", "formula_sheet", "old_exam", "exam_solutions", "assignment_instructions", "reading", "web_page", "course_code", "own_work", "feedback", "other"] as const;
/**
 * The version of the role list. A document the model sorted under an older list is sorted again once (12 Nov: "own work",
 * "feedback" and "course code" were added; a folder sorted before had no way to say a file is the learner's own).
 */
export const ROLE_SET = 2;
/** The learner's own work and what was said about it: evidence about THEM, not material to teach from. */
export const OWN_ROLES: readonly DocRole[] = ["own_work", "feedback"];
export type DocRole = (typeof DOC_ROLES)[number];
/**
 * The roles that carry ideas worth putting in the knowledge graph (material lifecycle step 5): what is taught, what is practised,
 * what was asked, and the learner's own work and the feedback on it. Course code, admin, readings the course only points at,
 * web pages and "other" never go. The ONE place this is decided.
 */
export const GRAPH_ROLES: readonly DocRole[] = ["lecture_notes", "lecture_slides", "exercise", "old_exam", "exam_solutions", "assignment_instructions", "own_work", "feedback"];
export type RoleBy = "name" | "content" | "model" | "you";

export const ROLE_LABEL: Record<DocRole, string> = {
	course_pm: "Course PM", lecture_notes: "Lecture notes / course book", lecture_slides: "Lecture slides", exercise: "Exercises", formula_sheet: "Formula sheet",
	old_exam: "Old exam", exam_solutions: "Exam solutions", assignment_instructions: "Assignment / lab", reading: "Article / reading", web_page: "Web page", course_code: "Course code", own_work: "Your own work", feedback: "Feedback on your work", other: "Not for studying",
};

export interface RoleInput {
	title: string;
	fileName?: string;
	kind: string;
	sections: readonly { title: string; text: string }[];
}
export interface RoleGuess {
	role: DocRole | null;
	by: RoleBy | null;
	/** True when nothing settled it, and also when a name gave a role the model must still look at (an "assignment" file may be the brief or their hand-in). */
	unsure: boolean;
	reason: string;
}

/** Roles a file name can give but cannot settle: whose the file is, the brief or the learner's own answer to it, is in the text. */
const PROVISIONAL: readonly DocRole[] = ["assignment_instructions", "exercise"];
/** Program code: its name says nothing a lecture rule could read ("f1.m" is a function, not lecture 1). */
const CODE_FILE = /\.(m|py|r|jl|c|h|cpp|hpp|java|js|ts|sql|ipynb)$/i;

const EXAM = /(^|[^a-zåäö])(tenta|tentamen|omtenta|omtentamen|exam|examination|dugga|kontrollskrivning|midterm)([^a-zåäö]|$)/i;
const SOLUTION = /(lösning|losning|solution|facit|answer key)/i;

const byName = (name: string, kind: string, shape: Shape): [DocRole, string] | null => {
	const n = name.toLowerCase();
	if (SOLUTION.test(n) && EXAM.test(n)) return ["exam_solutions", "solutions word with an exam word in the name"];
	if (EXAM.test(n) && /(19|20)\d\d/.test(n)) return ["old_exam", "exam word and a year in the name"];
	if (kind === "html") return ["web_page", "a saved web page"];
	if (/course[ _-]*e?valuation|kursutv[äa]rdering|kursvärdering|kursvardering|utv[äa]rdering/.test(n)) return ["other", "a course evaluation by name"];
	if (/kurs-?pm|kursplan|kursinformation|syllabus|course (pm|plan|information)/.test(n)) return ["course_pm", "course PM in the name"];
	if (/formelsamling|formula sheet|cheat ?sheet|formulas|formelblad/.test(n)) return ["formula_sheet", "formula sheet in the name"];
	if (/laboration|laboratory|(^|[^a-zåäö])lab([^a-zåäö]|$)|inlämning|inlamning|assignment|projekt|project|hemuppgift/.test(n)) return ["assignment_instructions", "lab or assignment in the name"];
	if (/övning|ovning|exercise|problem ?set|räkneövning|problemlösning|tutorial/.test(n)) return ["exercise", "exercise in the name"];
	if (/kompendium|compendium|kursbok|course ?book|textbook|lärobok|larobok/.test(n)) return ["lecture_notes", "a course book or compendium by name"];
	if (kind === "pptx") return ["lecture_slides", "a PowerPoint file"];
	// "slides" in a file name is a claim about the file; long running prose is not slides, whatever it is called.
	if (/bilder|slides|presentation|slideshow/.test(n)) return shape.prose ? ["lecture_notes", "\"slides\" in the name, but the text is long running prose: lecture notes"] : ["lecture_slides", "slides in the name"];
	if (/(^|[^a-zåäö])(f|l|lec|föreläsning|lecture)\s?\d+([^\d]|$)|föreläsning|lecture|anteckningar|kapitel|chapter/.test(n)) return ["lecture_notes", "lecture number or notes in the name"];
	return null;
};

export interface Shape { sections: number; words: number; /** Words per section. */ density: number; /** Reads as a book or notes: long, and dense with running sentences. */ prose: boolean }

/** Slides carry about 30 to 120 words a page. A text with 30+ sections of 180+ words each, or 30 000+ words, is prose. */
export function shapeOf(sections: RoleInput["sections"]): Shape {
	const words = sections.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
	const density = sections.length ? words / sections.length : 0;
	return { sections: sections.length, words, density, prose: words >= BOOK_WORDS * 0.75 || (sections.length >= 30 && density >= 180) };
}

/** A single text this long (100+ sections, 40 000+ words) is a book, not one lecture's slides: course notes. */
export const BOOK_SECTIONS = 100;
export const BOOK_WORDS = 40_000;

const byContent = (sections: RoleInput["sections"], kind: string): [DocRole, string] | null => {
	const words = sections.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
	const flat = sections.map((s) => `${s.title}\n${s.text}`).join("\n").slice(0, 6000).replace(/\s+/g, " ");
	const points = (flat.match(/(^|\s)\d{1,2}[.)]\s*\(\s*\d+\s*(p|points?|poäng)\s*\)/gi) ?? []).length;
	const solutions = /(lösningsförslag|lösning|solutions?|facit)/i.test(flat.slice(0, 300));
	if (points >= 3 && solutions) return ["exam_solutions", "numbered questions with points under a solutions heading"];
	if (points >= 3 && /(tenta|tentamen|exam)/i.test(flat.slice(0, 300))) return ["old_exam", "numbered questions with points on an exam"];
	if (/(betyg|grade) \d (kräver|needs|requires) \d+ (poäng|points)/i.test(flat) && /(lärandemål|learning outcomes|kursinnehåll|course content|kursens mål|syllabus)/i.test(flat)) return ["course_pm", "grade limits and course aims"];
	if (kind === "html") return ["web_page", "a saved web page"];
	if (kind !== "pptx" && kind !== "html" && sections.length >= BOOK_SECTIONS && words >= BOOK_WORDS) return ["lecture_notes", "one long text, a course book"];
	return null;
};

export function guessRole(doc: RoleInput): RoleGuess {
	const shape = shapeOf(doc.sections);
	for (const n of CODE_FILE.test(doc.fileName ?? "") ? [] : [doc.fileName ?? "", doc.title]) {
		const hit = n ? byName(n, doc.kind, shape) : null;
		if (hit) return { role: hit[0], by: "name", unsure: PROVISIONAL.includes(hit[0]), reason: hit[1] };
	}
	const hit = byContent(doc.sections, doc.kind);
	if (hit) return { role: hit[0], by: "content", unsure: false, reason: hit[1] };
	return { role: null, by: null, unsure: true, reason: "neither the name nor the text says what it is" };
}

/**
 * A cheap second look at a role a model chose (src/server/doc-roles.ts): a sentence saying why it cannot be right, or null.
 * - slides that read as a long book are notes;
 * - the reason quotes the document ("..."), and every quote must really be in the title, file name or excerpt it was given.
 */
export function roleContradiction(role: DocRole, reason: string | undefined, doc: RoleInput, seen: string): string | null {
	const shape = shapeOf(doc.sections);
	if (role === "lecture_slides" && doc.kind !== "pptx" && shape.prose) return `called slides, but it is ${shape.sections} sections of ${Math.round(shape.density)} words each (${shape.words} words): running prose, not slides`;
	return unfoundQuote(reason, doc, seen);
}

/** Text compared by its letters and digits only: case, spacing, punctuation and a word broken over two lines ("Ran- dom") do not count. */
const squash = (t: string) => t.toLowerCase().replace(/(\p{L})-\s+(\p{L})/gu, "$1$2").replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A sentence naming a quote of the reason that is not in what the model was shown, or null. A quote may be cut with "..."
 * (each piece is looked for), and is matched the way a person reads it (squash above), so a real quote is never refused
 * for a hyphen at a line end or a curly quote. A reason with a made-up quote is false even when the role is right.
 */
export function unfoundQuote(reason: string | undefined, doc: Pick<RoleInput, "title" | "fileName">, seen: string): string | null {
	const hay = squash(`${doc.title}
${doc.fileName ?? ""}
${seen}`);
	for (const q of (reason ?? "").matchAll(/["“]([^"”]{3,200})["”]/g)) {
		for (const piece of q[1]!.split(/\.{2,}|…/)) {
			const p = squash(piece);
			if (p.length >= 3 && !hay.includes(p)) return `the reason quotes "${piece.trim()}", which is not in the document`;
		}
	}
	return null;
}
