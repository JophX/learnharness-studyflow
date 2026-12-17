/**
 * The companion's (and the teacher's) one way to look something up before saying "I don't know". The question is whatever the
 * learner asked about their courses or their past; the tool does not guess what kind it is. One query searches every source
 * the app holds on the learner, each capped: the course's documents (slides, briefs, old exams: best pages with their text),
 * earlier sessions and what they told us (the same recall the memory uses), and StudyFlow's task titles. It says where each
 * thing was found, and when there is nothing it says what was looked in. A document page can be read whole. Read-only.
 * The class it fixes: an assistant saying "I can't see it / I don't know" with the answer sitting in the learner's own files.
 */
import { listFolders } from "../store/folders.ts";
import { docSections, listDocs } from "../store/library.ts";
import type { LibraryDoc } from "../core/contracts.ts";
import { plannedHours, PLANNED_HOURS_NOTE, ymd, type CompanionInput } from "../core/companion.ts";
import { dateLabel } from "../core/when.ts";
import { searchLibrary } from "./library-search.ts";
import { NOTES_CAVEAT } from "../core/learner-recall.ts";

export interface LookUpAsk { query?: string; course?: string; doc?: string; page?: number }

const OUT_CAP = 3200;
const PAGE_CAP = 1800;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const tidy = (s: string) => s.replace(/\r/g, "").replace(/\n{2,}/g, "\n").replace(/[ \t]+/g, " ").trim();

const ROLE_WORD: Record<string, string> = { lecture_slides: "lecture slides", old_exam: "old exam" };
const roleOf = (d: LibraryDoc) => ROLE_WORD[d.role ?? ""] ?? (d.role ?? "").replace(/_/g, " ");

/** "13 documents: 12 lecture slides, 1 old exam"; empty when the folder holds none. */
export function materialsSummary(folder: string): string {
	const docs = listDocs(folder);
	if (!docs.length) return "";
	const by = new Map<string, number>();
	for (const d of docs) { const r = roleOf(d) || "other"; by.set(r, (by.get(r) ?? 0) + 1); }
	return `${docs.length} documents: ${[...by].map(([r, n]) => `${n} ${r}`).join(", ")}; search them with look_up`;
}

/** For course_info: where the course's own material is, so the assistant knows there is something to look in. */
export function materialsLine(folder: string): string {
	const s = materialsSummary(folder);
	return s ? `Materials in this course's folder: ${s}.` : "";
}

/** A document of the library by id, or by (part of) its title; the folder's own first. */
function findDoc(ref: string, folder: string | undefined): { doc?: LibraryDoc; choices?: LibraryDoc[] } {
	const all = listDocs();
	const byId = all.find((d) => d.id === ref);
	if (byId) return { doc: byId };
	const n = norm(ref);
	if (!n) return {};
	const mine = (d: LibraryDoc) => !folder || d.folder === folder;
	const exact = all.filter((d) => norm(d.title) === n);
	const part = all.filter((d) => norm(d.title).includes(n));
	const pool = [...exact, ...part].filter((d, i, a) => a.indexOf(d) === i);
	const here = pool.filter(mine);
	const pick = here.length ? here : pool;
	if (pick.length === 1 || (pick[0] && exact.includes(pick[0]) && exact.filter(mine).length <= 1)) return { doc: pick[0]! };
	return pick.length ? { choices: pick.slice(0, 8) } : {};
}

function readPage(ref: string, page: number | undefined, folder: string | undefined): string {
	const f = findDoc(ref, folder);
	if (!f.doc) return f.choices ? `Several documents match "${ref}": ${f.choices.map((d) => `"${d.title}" [doc ${d.id}]`).join("; ")}. Name one by its title or id.` : `No document matches "${ref}".`;
	const secs = docSections(f.doc.id);
	if (!secs.length) return `"${f.doc.title}" has no readable text.`;
	const pick = page === undefined ? secs[0]! : secs.find((s) => s.page === page) ?? secs.find((s) => s.id === `s${page}`);
	if (!pick) return `"${f.doc.title}" has ${secs.length} sections${secs.some((s) => s.page !== undefined) ? ` (pages ${secs.find((s) => s.page !== undefined)?.page} to ${[...secs].reverse().find((s) => s.page !== undefined)?.page})` : ""}; none is page ${page}.`;
	return `"${f.doc.title}"${pick.page !== undefined ? `, page ${pick.page}` : ""} (${pick.title}):\n${clip(tidy(pick.text), PAGE_CAP)}\n[doc ${f.doc.id}]`;
}

/** The answer to one look_up call. `folder` is the resolved course folder (slug) when the asker named a course. */
export function lookUpText(ask: LookUpAsk, folder: string | undefined, input?: Pick<CompanionInput, "work"> & Partial<Pick<CompanionInput, "now">>, recall?: (query: string) => string): string {
	const where = folder ? listFolders().find((f) => f.slug === folder)?.title ?? folder : "all the learner's documents";
	if (ask.doc) return readPage(ask.doc, ask.page, folder);
	const q = (ask.query ?? "").trim();
	if (!q) {
		const docs = listDocs(folder);
		return docs.length ? `${docs.length} documents in ${where}:\n${docs.slice(0, 30).map((d) => `- ${d.title}${roleOf(d) ? ` (${roleOf(d)})` : ""}, ${d.sections} pages [doc ${d.id}]`).join("\n")}\nAsk with a query, or read one with doc and page.` : `${where} holds no documents yet.`;
	}
	const L: string[] = [];
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const found = searchLibrary(q, 24, folder ? { folder } : {});
	// The same page in last year's deck and this year's: shown once.
	const seen = new Set<string>();
	const hits = found.hits.filter((h) => { const k = `${norm(h.sectionTitle)}|${norm(h.snippet)}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 5);
	if (hits.length) {
		L.push(`In ${where}, for "${q}"${hits[0]?.missing?.length ? ` (no single page has all the words; these have the most. Missing: ${hits[0].missing.join(", ")})` : ""}:`);
		hits.forEach((h, i) => {
			const text = i < 2 ? docSections(h.doc).find((s) => s.id === h.section)?.text : undefined;
			const d = docs.get(h.doc);
			L.push(`${i + 1}. ${h.docTitle}${d && roleOf(d) ? ` (${roleOf(d)})` : ""}${h.page !== undefined ? `, page ${h.page}` : ""}, ${h.sectionTitle} [doc ${h.doc}]\n${text ? clip(tidy(text), 700) : clip(h.snippet, 240)}`);
		});
		L.push(`Read a whole page with look_up doc + page. When you use any of this, say which document and page it came from.`);
	}
	// Earlier sessions and what the learner told us, by the same recall the memory uses.
	const said = recall?.(q) ?? "";
	if (said) L.push(`From earlier sessions and notes (${NOTES_CAVEAT}):\n${clip(said, 900)}`);
	// StudyFlow's own words: task titles with due dates and hours (it keeps no brief).
	const words = norm(q).split(" ").filter((w) => w.length > 3);
	const code = folder ? (listFolders().find((f) => f.slug === folder)?.studyflowCode ?? listFolders().find((f) => f.slug === folder)?.studyflowCourse) : undefined;
	const work = (input?.work ?? []).filter((w) => (!code || w.course.toUpperCase() === code.toUpperCase()) && words.some((x) => norm(w.title).includes(x))).slice(0, 3);
	if (work.length) L.push(`In StudyFlow (titles, due dates and planned hours only; it keeps no brief): ` + work.map((w) => `${w.title}${w.dueAtMs ? `, due ${dateLabel(ymd(w.dueAtMs), input?.now ?? new Date())}` : w.daysLeft !== undefined ? `, ${Math.round(w.daysLeft)} days left` : ""}${w.remainingHours !== undefined ? plannedHours(w.remainingHours) : ""}`).join("; ") + (work.some((w) => w.remainingHours !== undefined) ? `\n${PLANNED_HOURS_NOTE}` : ""));
	if (!hits.length && !said && !work.length) {
		const have = listDocs(folder);
		return `Nothing found for "${q}". Looked in: ${where} (${have.length} documents${have.length ? `, e.g. ${have.slice(0, 8).map((d) => `"${d.title}"`).join("; ")}` : ""}), earlier sessions and notes, StudyFlow's task titles${found.unknown?.length ? `. No document uses: ${found.unknown.join(", ")}` : ""}. Try other words once, then say you could not find it and where you looked.`;
	}
	return clip(L.join("\n"), OUT_CAP);
}

/** Document roles that say what a piece of work is: the brief (assignment or lab instructions) and the course PM. */
const BRIEF_ROLES = new Set(["assignment_instructions", "course_pm"]);

/** Course files that never say what a piece of work is (past exams, feedback forms): skipped when looking for the brief. */
const NOT_BRIEF_ROLES = new Set(["old_exam", "exam_solutions"]);
const NOT_BRIEF_TITLE = /course.?(valuation|evaluation)|kursutv/i;
/** The most a deliverable's excerpt carries into a context. */
export const DELIVERABLE_NOTE_CHARS = 400;

/** The ways one item's name can be asked: StudyFlow titles are "Assignment 2- Scientific papers (10p): Paper selection", the brief says "Scientific papers (10p)". */
export function deliverableQueries(title: string, parent?: string): string[] {
	const clean = (x: string) => x.replace(/^.*\s·\s/, "").replace(/(deep work|study|lab)\s*[:·-]?/gi, " ").replace(/\s+/g, " ").trim();
	const out: string[] = [];
	const add = (x?: string) => { const v = x ? clean(x) : ""; if (v.length > 2 && !out.includes(v)) out.push(v); };
	add(title); add(parent);
	for (const base of [title, parent]) {
		if (!base) continue;
		const parts = base.split(/\s*:\s*/);
		if (parts.length > 1) { for (const part of parts) add(part); add(parts.slice(0, -1).join(" ")); }
		// "Assignment 2- Scientific papers (10p)": the words after the dash are what the brief calls it.
		const dash = base.split(/\s*[-–]\s+|(?<=\d)-\s*/);
		if (dash.length > 1) add(dash.slice(1).join(" ").split(/\s*:\s*/)[0]);
	}
	return out;
}

/**
 * What one upcoming piece of work IS, in the course's own files: the best page of any course document (the brief, the PM, or the
 * lecture slides that announce the assignment) that carries every word of the item's name (then of its parent's, then of its parts),
 * with the document and page. Undefined when the files do not hold it, so the context can say so and the model looks instead of
 * asking the learner. `code` is the StudyFlow course code.
 */
export function deliverableNote(code: string, title: string, parent?: string): string | undefined {
	const folder = listFolders().find((f) => [f.studyflowCode, f.studyflowCourse].some((c) => c && c.toUpperCase() === code.toUpperCase()));
	if (!folder) return undefined;
	const docs = new Map(listDocs(folder.slug).filter((d) => !(d.role && NOT_BRIEF_ROLES.has(d.role)) && !NOT_BRIEF_TITLE.test(d.title)).map((d) => [d.id, d]));
	if (!docs.size) return undefined;
	for (const q of deliverableQueries(title, parent)) {
		const hits = searchLibrary(q, 12, { folder: folder.slug }).hits.filter((h) => docs.has(h.doc) && !h.missing?.length);
		// A real brief or PM first, then the slides; the nearest page of the newest deck wins ties (hits arrive best first).
		const hit = hits.find((h) => docs.get(h.doc)?.role && BRIEF_ROLES.has(docs.get(h.doc)!.role!)) ?? hits[0];
		if (!hit) continue;
		const body = docSections(hit.doc).find((s) => s.id === hit.section)?.text ?? hit.snippet;
		return `"${clip(tidy(body).replace(/\s+/g, " "), DELIVERABLE_NOTE_CHARS)}" (${hit.docTitle}${hit.page !== undefined ? `, page ${hit.page}` : ""})`;
	}
	return undefined;
}
