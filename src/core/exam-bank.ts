/**
 * C06: the exam bank's shapes and the checks that need no model (DESIGN 5.2). An old exam becomes items: question
 * number, sub-part, points, text, type, and a reference to the solution when the folder has one. What the exam states
 * about itself (its total, its grade limits, the points in each question heading) is read by code, and a parse is
 * checked against what code could read. What code cannot read is never held against the parse: the exam is then
 * "unverified", not "wrong". Pure.
 */

export const EXAM_TYPES = ["compute", "derive", "explain", "prove", "code", "other"] as const;
export type ExamType = (typeof EXAM_TYPES)[number];

export interface ParsedPart {
	part: string;
	points: number;
	text: string;
	type?: ExamType;
}
/** What a model submits for one question. */
export interface ParsedQuestion {
	n: number;
	points: number;
	/** The question's own text, before its parts. */
	stem: string;
	type: ExamType | string;
	parts: ParsedPart[];
}

export interface SolutionRef {
	docId: string;
	title: string;
	text: string;
}
export interface ExamItem {
	/** "<date>:<n><part>", for example "2024-01-12:3b". */
	id: string;
	n: number;
	part?: string;
	points: number;
	stem: string;
	text: string;
	type: ExamType;
	solution?: SolutionRef;
	/** Skill ids from the course's skill map (C07). */
	skills?: string[];
}

/** verified: the points agree with everything the exam states. unverified: nothing is wrong, but the exam's total or headings could not be read. wrong: they disagree. */
export type CheckStatus = "verified" | "unverified" | "wrong";

export interface ExamEntry {
	docId: string;
	/** Which exam of the document, when one document holds several. */
	segment?: number;
	file: string;
	title: string;
	/** "YYYY-MM-DD", from the file name or the text. */
	date?: string;
	year?: number;
	language?: string;
	/** The total the exam states about itself. */
	totalStated?: number;
	/** Grade -> points needed, as the exam states them. */
	thresholds?: Record<string, number>;
	items: ExamItem[];
	solutionDocId?: string;
	check: { sum: number; stated?: number; ok: boolean; status: CheckStatus; problems: string[]; unverified: string[] };
	/** The model was sent the difference once. */
	retried: boolean;
	parsedAt: string;
}

export interface ExamBank {
	version: 1;
	folder: string;
	exams: ExamEntry[];
	updatedAt: string;
}

// ─── What the exam says about itself ─────────────────────────────────────

const num = (s: string) => Number(s.replace(",", "."));
const UNIT = "(?:poäng|poang|points?|marks?|pts|p)(?![a-zåäö])";
const N = "(\\d+(?:[.,]\\d+)?)";
const TOTAL_WORDS = "(?:total(?:t|en)?(?:\\s+antal)?|maximalt|maximum|maximal|max\\.?|tentamen ger|exam gives|skrivningen ger)";

/** The total points the exam states, or null when it states none or says two different things. */
export function statedTotal(text: string): number | null {
	const found = new Set<number>();
	const forms = [
		new RegExp(`(?<![a-zåäö])${TOTAL_WORDS}\\s+${N}\\s*${UNIT}`, "gi"),
		new RegExp(`(?<![a-zåäö])${TOTAL_WORDS}\\s+(?:marks|points|poäng|score)\\s*[:=]?\\s*${N}`, "gi"),
		new RegExp(`(?:omfattar|består av|worth)\\s+${N}\\s*${UNIT}`, "gi"),
		new RegExp(`${N}\\s*${UNIT}\\s+(?:totalt|in total|sammanlagt)`, "gi"),
	];
	for (const re of forms) for (const m of text.matchAll(re)) found.add(num(m[1]!));
	return found.size === 1 ? [...found][0]! : null;
}

/** "Betyg 3 kräver 50 poäng", "Grade 4 needs 70 points": grade -> points. */
export function parseThresholds(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	const re = new RegExp(`(?:betyg|grade)\\s+(\\d)\\s*(?:kräver|krävs|needs?|requires?|:|=|från|från och med)?\\s*${N}\\s*${UNIT}`, "gi");
	for (const m of text.matchAll(re)) out[m[1]!] ??= num(m[2]!);
	return out;
}

const MONTHS: Record<string, number> = {
	januari: 1, februari: 2, mars: 3, april: 4, maj: 5, juni: 6, juli: 7, augusti: 8, september: 9, oktober: 10, november: 11, december: 12,
	january: 1, february: 2, march: 3, may: 5, june: 6, july: 7, august: 8, october: 10,
};
const pad = (n: number) => String(n).padStart(2, "0");

/** The first date in the names given (file name first, then the text): "YYYY-MM-DD", or "14 januari 2023" / "3 June 2022" written out. */
export function examDate(...names: string[]): string | null {
	for (const n of names) {
		const iso = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(n);
		if (iso) return iso[0];
		const w = new RegExp(`(?<!\\d)(\\d{1,2})\\.?\\s+(${Object.keys(MONTHS).join("|")})\\s+(\\d{4})`, "i").exec(n);
		if (w) return `${w[3]}-${pad(MONTHS[w[2]!.toLowerCase()]!)}-${pad(Number(w[1]))}`;
	}
	return null;
}

const KEYWORD = "(?:uppgift|uppg\\.?|problem|fråga|question|task|exercise|assignment)";
const BRACKETED = `[\\(\\[]\\s*${N}\\s*${UNIT}\\s*[\\)\\]]`;
/** Question headings: "3. (15 p)", "Uppgift 1 (10p)", "Problem 3 [10 p]", "Fråga 5: 8 poäng". A part line ("a) 4p") is not one. */
const headingRe = () =>
	new RegExp(`^[ \\t]*(?:(?:${KEYWORD}[ \\t]*)?(\\d+)[.:]?[ \\t]*${BRACKETED}|${KEYWORD}[ \\t]*(\\d+)[.:]?[ \\t]*${N}[ \\t]*${UNIT})`, "gim");
const headingOf = (m: RegExpMatchArray) => (m[1] !== undefined ? { n: Number(m[1]), points: num(m[2]!) } : { n: Number(m[3]), points: num(m[4]!) });

/** The question headings of the exam, number and points, each number once. */
export function headingPoints(text: string): { n: number; points: number }[] {
	const seen = new Set<number>();
	const out: { n: number; points: number }[] = [];
	for (const m of text.matchAll(headingRe())) {
		const h = headingOf(m);
		if (seen.has(h.n)) continue;
		seen.add(h.n);
		out.push(h);
	}
	return out;
}

/** Headings are trusted only when they are questions 1 to k in a row, at least two: a gap means the reading was incomplete. */
export function reliableHeadings<H extends { n: number }>(headings: readonly H[]): boolean {
	if (headings.length < 2) return false;
	const ns = headings.map((h) => h.n).sort((a, b) => a - b);
	return ns.every((n, i) => n === i + 1);
}

/** A solutions document cut at its question headings: question number -> its text. */
export function solutionsByQuestion(text: string): Map<number, string> {
	const marks = [...text.matchAll(headingRe())].map((m) => ({ n: headingOf(m).n, at: m.index!, end: m.index! + m[0].length }));
	const out = new Map<number, string>();
	marks.forEach((m, i) => {
		if (out.has(m.n)) return;
		out.set(m.n, text.slice(m.end, marks[i + 1]?.at ?? text.length).trim());
	});
	return out;
}

/**
 * One document holding several exams (a sitting and its re-sit in one PDF): cut where a line that opens like a title
 * ("Omtentamen i ..., 2019-04-13") carries a different date than the exam before it. A page footer repeating the
 * date does not cut. One exam comes back whole.
 */
export function splitExams(text: string): string[] {
	const title = /^[ \t]*(?:omtentamen|omtenta|tentamen|tenta|re-?exam|resit|exam)\b[^\n]*?(\d{4}-\d{2}-\d{2})/gim;
	const cuts: number[] = [];
	let current: string | undefined;
	for (const m of text.matchAll(title)) {
		if (current !== undefined && m[1] !== current) cuts.push(m.index!);
		current = m[1];
	}
	if (!cuts.length) return [text];
	return [0, ...cuts].map((at, i) => text.slice(at, cuts[i] ?? text.length));
}

// ─── The points check ────────────────────────────────────────────────────

const pts = (n: number) => `${n} point${n === 1 ? "" : "s"}`;

interface Known {
	stated?: number | null;
	headings?: readonly { n: number; points: number }[];
}

/**
 * What is wrong with a parse's points, as sentences a model can fix its answer from. Empty means nothing wrong was
 * found. Only what code could read is checked: the total when stated, the headings when they read as questions 1..k,
 * and always each question's parts against the question.
 */
export function checkExam(questions: readonly ParsedQuestion[], known: Known): string[] {
	const problems: string[] = [];
	const sum = questions.reduce((a, q) => a + q.points, 0);
	if (known.stated != null && sum !== known.stated) {
		const d = known.stated - sum;
		problems.push(`The questions add up to ${sum} points but the exam states ${known.stated}: ${d > 0 ? `${pts(d)} short` : `${pts(-d)} over`}.`);
	}
	for (const q of questions) {
		if (!q.parts.length) continue;
		const ps = q.parts.reduce((a, p) => a + p.points, 0);
		if (ps !== q.points) problems.push(`question ${q.n}: its parts add up to ${pts(ps)}, you wrote ${q.points} for the question.`);
	}
	const heads = reliableHeadings(known.headings ?? []) ? known.headings! : [];
	for (const h of heads) {
		const q = questions.find((x) => x.n === h.n);
		if (!q) problems.push(`the exam has a heading for question ${h.n} (${pts(h.points)}) that you did not parse.`);
		else if (q.points !== h.points) problems.push(`the exam's heading for question ${h.n} says ${pts(h.points)}, you wrote ${q.points}.`);
	}
	if (heads.length) for (const q of questions) if (!heads.some((h) => h.n === q.n)) problems.push(`question ${q.n} has no heading in the exam.`);
	return problems;
}

/** What code could not read, so that the check could not cover it. */
export function unverifiedOf(known: Known): string[] {
	const out: string[] = [];
	if (known.stated == null) out.push("the exam's total points could not be read");
	if (!reliableHeadings(known.headings ?? [])) out.push("the question headings with points could not be read");
	return out;
}

export function statusOf(problems: readonly string[], unverified: readonly string[]): CheckStatus {
	return problems.length ? "wrong" : unverified.length ? "unverified" : "verified";
}

const asType = (t: string | undefined, fallback: ExamType): ExamType => ((EXAM_TYPES as readonly string[]).includes(t ?? "") ? (t as ExamType) : fallback);

/** One bank item per sub-part (or per question without parts), in exam order. */
export function flattenQuestions(date: string | undefined, questions: readonly ParsedQuestion[]): ExamItem[] {
	const id = date ?? "exam";
	return [...questions].sort((a, b) => a.n - b.n).flatMap((q): ExamItem[] => {
		const qType = asType(q.type, "other");
		if (!q.parts.length) return [{ id: `${id}:${q.n}`, n: q.n, points: q.points, stem: q.stem, text: q.stem, type: qType }];
		return q.parts.map((p) => ({ id: `${id}:${q.n}${p.part}`, n: q.n, part: p.part, points: p.points, stem: q.stem, text: p.text, type: asType(p.type, qType) }));
	});
}
