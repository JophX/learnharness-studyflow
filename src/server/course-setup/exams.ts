/**
 * C06: the exam bank. Each old exam of a course folder is read by a model (one call per exam, a background job's work)
 * into questions and sub-parts; code checks the points against what the exam states and sends a parse back once with
 * the difference; the solution file's answers are tied to the questions by number. The bank is saved as
 * data/exams/<folder>/bank.json (DESIGN 5.2, 9). A parse that is still wrong after the one send-back is kept and
 * flagged, never silently trusted.
 */
import { setupPrompt } from "../../agent/setup-prompts.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type, type Static } from "typebox";
import { PATHS } from "../../../config.ts";
import {
	EXAM_TYPES, checkExam, examDate, flattenQuestions, headingPoints, parseThresholds, reliableHeadings, solutionsByQuestion, splitExams, statedTotal, statusOf, unverifiedOf,
	type ExamBank, type ExamEntry, type ParsedQuestion,
} from "../../core/exam-bank.ts";
import { runSubmitAgent } from "../../agent/subagents/submit-agent.ts";
import type { PiEngine } from "../../agent/models.ts";
import { docSections, getDoc, listDocs, studyDocs } from "../../store/library.ts";
import { engineForRole } from "../chat-handler.ts";

const MAX_CHARS = 40_000;
const MAX_SOLUTION_CHARS = 4_000;

const type = Type.Union(EXAM_TYPES.map((t) => Type.Literal(t)));
const schema = Type.Object({
	language: Type.String(),
	questions: Type.Array(Type.Object({
		n: Type.Integer(),
		points: Type.Number(),
		stem: Type.String(),
		type,
		parts: Type.Array(Type.Object({ part: Type.String(), points: Type.Number(), text: Type.String(), type: Type.Optional(type) })),
	})),
});
type Answer = Static<typeof schema>;

export const examParsePrompt = (): string => setupPrompt("exam-parse.md");

export const bankPath = (folder: string): string => path.join(PATHS.data, "exams", folder, "bank.json");

export function readBank(folder: string): ExamBank | null {
	try {
		const b = JSON.parse(fs.readFileSync(bankPath(folder), "utf8")) as ExamBank;
		return b.version === 1 && Array.isArray(b.exams) ? b : null;
	} catch {
		return null;
	}
}

export function writeBank(bank: ExamBank): void {
	const file = bankPath(bank.folder);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(bank, null, 1) + "\n");
	fs.renameSync(tmp, file);
}

/** A document's whole text, headings and body in reading order. */
export function examText(docId: string): string {
	return docSections(docId).map((s) => (s.title ? `${s.title}\n` : "") + s.text).join("\n\n");
}

/** Ties each question's solution, from the folder's solutions file of the same date, to its items. */
export function attachSolutions(entry: ExamEntry): void {
	const doc = getDoc(entry.docId);
	if (!doc || !entry.date) return;
	const docs = studyDocs(doc.folder);
	// The folder's solutions file of that date; a solutions file that is itself the exam (questions with answers) answers itself.
	const sol = docs.find((d) => d.role === "exam_solutions" && examDate(d.fileName ?? "", d.title, examText(d.id)) === entry.date) ?? (doc.role === "exam_solutions" ? doc : undefined);
	if (!sol) return;
	const byQuestion = solutionsByQuestion(examText(sol.id));
	entry.solutionDocId = sol.id;
	for (const item of entry.items) {
		const text = byQuestion.get(item.n);
		if (text) item.solution = { docId: sol.id, title: `${sol.title}, question ${item.n}`, text: text.slice(0, MAX_SOLUTION_CHARS) };
	}
}

/** One exam document into its bank entry. The model is sent the points' difference once. */
export async function parseExamDoc(docId: string, engine: PiEngine | undefined = engineForRole("extractor"), segment?: { index: number; of: number }): Promise<ExamEntry> {
	const doc = getDoc(docId);
	if (!doc) throw new Error("That document is gone (deleted?). Reload the folder page.");
	if (!engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
	const whole = examText(docId);
	const text = (segment && segment.of > 1 ? splitExams(whole)[segment.index] ?? whole : whole).slice(0, MAX_CHARS);
	const headings = headingPoints(text);
	// Only what code could read is held against the parse; headings that do not read as questions 1..k are left out.
	const known = { stated: statedTotal(text), headings: reliableHeadings(headings) ? headings : [] };
	let sentBack = 0;
	const answer = await runSubmitAgent<Answer>({
		role: "extractor",
		toolName: "submit_exam",
		toolDescription: "Submit the exam's questions with their parts and points, once.",
		parameters: schema,
		fill: (input) => ({ language: input.language ?? "", questions: input.questions ?? [] }),
		systemPrompt: examParsePrompt(),
		prompt: `=== ${doc.title}\n${text}`,
		engine,
		signal: undefined,
		onStep: () => {},
		neverSubmitted: "The model did not submit the exam.",
		maxTurns: 4,
		validate: (a) => {
			if (sentBack >= 1) return null;
			const problems = checkExam(a.questions as ParsedQuestion[], known);
			if (!problems.length) return null;
			sentBack++;
			return `The points do not add up. Fix these and submit again:\n${problems.map((p) => `- ${p}`).join("\n")}`;
		},
	});
	const questions = answer.questions as ParsedQuestion[];
	const problems = checkExam(questions, known);
	const date = (segment && segment.of > 1 ? examDate(text) : examDate(doc.fileName ?? "", doc.title, text)) ?? undefined;
	const unverified = unverifiedOf(known);
	const thresholds = parseThresholds(text);
	const entry: ExamEntry = {
		docId,
		...(segment && segment.of > 1 ? { segment: segment.index } : {}),
		file: doc.fileName ?? doc.title,
		title: doc.title,
		...(date ? { date, year: Number(date.slice(0, 4)) } : {}),
		...(answer.language ? { language: answer.language } : {}),
		...(known.stated != null ? { totalStated: known.stated } : {}),
		...(Object.keys(thresholds).length ? { thresholds } : {}),
		items: flattenQuestions(date, questions),
		check: { sum: questions.reduce((a, q) => a + q.points, 0), ...(known.stated != null ? { stated: known.stated } : {}), ok: problems.length === 0, status: statusOf(problems, unverified), problems, unverified },
		retried: sentBack > 0,
		parsedAt: new Date().toISOString(),
	};
	attachSolutions(entry);
	return entry;
}

export interface BuildOptions {
	/** Parse again even the exams already in the bank. */
	force?: boolean;
	/** Only these documents (by id) are parsed again; the rest stay as they are. */
	only?: string[];
	onProgress?: (done: number, total: number, title: string) => void;
}

/**
 * The documents that feed a folder's exam bank: every old_exam, plus every exam_solutions file whose exam is not in the folder
 * (a solutions file carries the questions with their answers, so it is the exam). A solutions file next to its exam only adds answers.
 */
export function examDocs(folder: string): ReturnType<typeof listDocs> {
	const docs = studyDocs(folder);
	const exams = docs.filter((d) => d.role === "old_exam");
	const dated = new Set(exams.map((d) => examDate(d.fileName ?? "", d.title, examText(d.id))).filter(Boolean));
	const alone = docs.filter((d) => {
		if (d.role !== "exam_solutions") return false;
		const date = examDate(d.fileName ?? "", d.title, examText(d.id));
		return date ? !dated.has(date) : exams.length === 0;
	});
	return [...exams, ...alone];
}

/** The bank of a folder: every exam document (see examDocs), parsed once and kept. */
export async function buildExamBank(folder: string, engine: PiEngine | undefined = engineForRole("extractor"), opts: BuildOptions = {}): Promise<ExamBank & { failed: { docId: string; title: string; error: string }[] }> {
	const docs = examDocs(folder);
	if (!docs.length) throw new Error("No old exams in this folder yet.");
	const existing = new Map((readBank(folder)?.exams ?? []).map((e) => [`${e.docId}#${e.segment ?? 0}`, e]));
	const exams: ExamEntry[] = [];
	const failed: { docId: string; title: string; error: string }[] = [];
	let done = 0;
	for (const d of docs) {
		const count = splitExams(examText(d.id)).length;
		for (let k = 0; k < count; k++) {
			const kept = existing.get(`${d.id}#${k}`);
			const again = !kept || (opts.force && (!opts.only || opts.only.includes(d.id)));
			if (again) {
				try {
					exams.push(await parseExamDoc(d.id, engine, { index: k, of: count }));
				} catch (e) {
					failed.push({ docId: d.id, title: d.title, error: e instanceof Error ? e.message : String(e) });
					if (kept) exams.push(kept);
				}
			} else if (kept) {
				attachSolutions(kept);
				exams.push(kept);
			}
		}
		opts.onProgress?.(++done, docs.length, d.title);
	}
	exams.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.title.localeCompare(b.title));
	const bank: ExamBank = { version: 1, folder, exams, updatedAt: new Date().toISOString() };
	writeBank(bank);
	return { ...bank, failed };
}
