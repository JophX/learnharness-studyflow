/**
 * Old exams in a course folder are read (parsed into the exam bank) by the app itself, never left for the learner to ask for.
 *
 * Why MB's two exams sat unread from 5 Nov (12 Nov audit, finding 5): the exam bank is built only by the setup pipeline's
 * "exams" stage, and nothing but the course page's setup button, a new course and "find material" starts that pipeline. Files
 * dropped into a folder by hand were classified (old_exam) and then waited for a setup nobody had a reason to start.
 *
 * `ensureExamsRead` runs the same exam reader the pipeline uses (buildExamBank: one call per exam, cached in the bank) for
 * the exams the bank does not hold yet. It runs after an upload (a few seconds later, so a batch lands first) and whenever the
 * course page looks at the folder. It never runs beside a setup of the same folder (that stage does the same work), never
 * without a model, and a failed attempt waits an hour.
 */
import { studyDocs } from "../../store/library.ts";
import { splitExams } from "../../core/exam-bank.ts";
import { engineForRole } from "../chat-handler.ts";
import { buildExamBank, examDocs, examText, readBank } from "./exams.ts";
import { isRunning } from "./index.ts";

interface Mem { going: Set<string>; failedAt: Map<string, number> }
const mem: Mem = ((globalThis as { __lhExamHeal?: Mem }).__lhExamHeal ??= { going: new Set(), failedAt: new Map() });
const RETRY_MS = 3600_000;

/** The exam documents of a folder the bank does not hold yet (one entry per exam inside a document that holds several). */
export function examsUnread(folder: string): { docId: string; title: string }[] {
	const held = new Set((readBank(folder)?.exams ?? []).map((e) => `${e.docId}#${e.segment ?? 0}`));
	const out: { docId: string; title: string }[] = [];
	for (const d of examDocs(folder)) {
		let count = 1;
		try { count = splitExams(examText(d.id)).length; } catch { /* read as one */ }
		for (let k = 0; k < count; k++) if (!held.has(`${d.id}#${k}`)) { out.push({ docId: d.id, title: d.title }); break; }
	}
	return out;
}

/** True when a read of this folder's exams is going now. */
export const readingExams = (folder: string): boolean => mem.going.has(folder);

/** Starts reading the unread exams in the background. Returns whether a read was started. Never throws. */
export function ensureExamsRead(folder: string, now = Date.now(), build: typeof buildExamBank = buildExamBank): boolean {
	try {
		if (mem.going.has(folder) || isRunning(folder)) return false;
		if (now - (mem.failedAt.get(folder) ?? -Infinity) < RETRY_MS) return false;
		if (!studyDocs(folder).some((d) => d.role === "old_exam" || d.role === "exam_solutions")) return false;
		if (!examsUnread(folder).length) return false;
		if (!engineForRole("extractor")) return false;
		mem.going.add(folder);
		void build(folder).then((bank) => { if (bank.failed.length) mem.failedAt.set(folder, Date.now()); }).catch(() => { mem.failedAt.set(folder, Date.now()); }).finally(() => mem.going.delete(folder));
		return true;
	} catch { return false; }
}
