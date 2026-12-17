/**
 * One write when a step closes (10 Nov review 2, part 0). Called by code when runbook_patch closes a step; the teacher
 * records nothing else. The step's help level is read from the State block's log (what the block called for while the
 * step was open), never from the teacher's opinion. The one record then feeds:
 *   - the evidence ledger (observe: skills, retention schedule, issues; the table in core/step-record.ts),
 *   - the concept map (the chat's concepts gain the step's),
 *   - the step log (data/learner/steps.jsonl: the alone-share data and the tree's help marks),
 *   - and, when it was the last step, the lesson: marked done, StudyFlow told (the relay), the report filed, the next
 *     lesson's plan started. The 4-question gate of course_mark is gone: the steps are the gate.
 * Every part is guarded: a failure in one never stops the lesson or the others.
 */
import type { ChatStore } from "../core/ports.ts";
import type { Runbook, RunbookState } from "../core/contracts/runbook.ts";
import type { LessonReport } from "../core/lesson-report.ts";
import { helpOfStep, SHAKY_BASE_WEIGHT, stepObservationOf, type StepRecord } from "../core/step-record.ts";
import { conceptList, conceptResolver } from "../store/concepts.ts";
import { getFolder, markLesson } from "../store/folders.ts";
import { saveLessonReport } from "../store/learner.ts";
import { observe, type Target } from "../store/observe.ts";
import { noteLessonAnswer } from "../store/lesson-answers.ts";
import { appendStepRecord, stateLogFor, stepRecords } from "../store/step-records.ts";
import { runbookNodeUnits } from "./lesson-map.ts";
import { stepConcepts } from "./state-inputs.ts";

export interface CloseDeps {
	chatStore: Pick<ChatStore, "getChat" | "patchChat">;
	/** The StudyFlow relay for a finished lesson (passport, block done). */
	lessonDone?: (slug: string, lessonId: string) => unknown;
	/** The next lesson's plan is prepared now, while this one is freshest. */
	lessonEnded?: (folder: string, lesson: string) => void;
	now?: Date;
}

const guard = (what: string, f: () => void) => { try { f(); } catch (err) { console.error(`[step-close] ${what} failed:`, err); } };
const MAX_STEP_MINUTES = 60;

/** The lesson is over when every core step, prepared or only named, is done or skipped. */
export function lessonFinished(rb: Runbook, state: Pick<RunbookState, "done" | "skipped">): boolean {
	const closed = (id: string) => state.done.includes(id) || state.skipped.includes(id);
	return rb.steps.every((s) => !s.core || closed(s.id)) && (rb.outline ?? []).every((o) => closed(o.id));
}

/** The report a finished lesson files, built from its step records (what each step showed, how much help it took). */
export function reportFromSteps(chatId: string, rb: Runbook, records: readonly StepRecord[], at: string, folder?: string, lesson?: string, title?: string): LessonReport {
	const mine = records.filter((r) => r.chat === chatId);
	const planned = mine.reduce((n, r) => n + (rb.steps.find((s) => s.id === r.node)?.minutes ?? 0), 0);
	const took = mine.reduce((n, r) => n + r.minutes, 0);
	const ratio = planned > 0 && took > 0 ? took / planned : 1;
	return {
		at, chatId, ...(folder ? { folder } : {}), ...(lesson ? { lesson } : {}), ...(title ? { title } : {}),
		skills: mine.filter((r) => r.help !== "shown").flatMap((r) => r.concepts.slice(0, 1).map((skill) => ({ skill, evidence: `${r.title}: ${r.help === "alone" ? "done alone" : r.help === "hint" ? "done with a nudge" : "done together"}`, held: r.help === "alone" ? "solid" as const : "shaky" as const }))),
		misconceptions: [], pace: ratio < 0.75 ? "fast" : ratio > 1.4 ? "slow" : "steady", words: [], bridges: [],
	};
}

/**
 * Closes `stepId`. `before`: the RunbookState as it was while the step was open; `after`: the state the patch made.
 * Returns the step record, or undefined when the step was already closed that way (nothing is written twice).
 */
export function closeStep(deps: CloseDeps, chatId: string, rb: Runbook, stepId: string, before: RunbookState, after: RunbookState): StepRecord | undefined {
	const record = deps.chatStore.getChat(chatId);
	const step = rb.steps.find((s) => s.id === stepId);
	if (!record || !step) return undefined;
	const now = deps.now ?? new Date();
	const entries = stateLogFor(chatId, { since: before.stepStartedAt });
	const mine = entries.filter((e) => e.step === stepId);
	const { help, stalls } = helpOfStep(mine.length ? mine : entries.filter((e) => !e.step));
	const uses = [...new Map(mine.flatMap((e) => e.uses ?? []).map((u) => [u.name, u])).values()];
	const minutes = Math.max(0, Math.min(MAX_STEP_MINUTES, Math.round((now.getTime() - Date.parse(before.stepStartedAt)) / 60_000) || 0));
	const rec: StepRecord = {
		at: now.toISOString(), chat: chatId, ...(record.folder ? { folder: record.folder } : {}), node: stepId, title: step.title,
		concepts: [...step.skills], uses: uses.map((u) => u.name), kind: step.activity.kind, help, stalls, minutes,
		...(record.studyflow ? { studyflow: { ...(record.studyflow.taskId ? { taskId: record.studyflow.taskId } : {}), ...(rb.lesson.studyflowPart ? { partId: rb.lesson.studyflowPart } : {}) } } : {}),
	};
	// Closing the same step again, from the same moment it opened, records nothing new.
	if (!appendStepRecord(rec, `${stepId}@${before.stepStartedAt}`)) return undefined;
	guard("ledger", () => {
		if (!record.folder) return;
		// A hand-in or admin lesson (a StudyFlow task) teaches no course idea: nothing of it enters the concept memory.
		const primary = (runbookNodeUnits(record.folder, rb)(stepId) ?? []).filter((t) => !adminLesson(record) || t.folder !== "@concept");
		if (!primary.length) return;
		const resolve = conceptResolver(record.folder);
		const useTargets: Target[] = adminLesson(record) ? [] : uses.map((u) => ({ folder: "@concept", unit: resolve(u.name), role: "required" as const, weight: 1 }));
		const shakyBase = uses.some((u) => u.tag !== "held");
		observe(stepObservationOf(rec, { primary, uses: useTargets, ...(shakyBase ? { shakyBase } : {}) }));
	});
	// The concept map: the session is tagged with what its steps showed, so it connects to every place those appear.
	guard("concepts", () => {
		const names = adminLesson(record) ? [] : stepConcepts(record, rb, stepId);
		if (names.length) deps.chatStore.patchChat(chatId, { concepts: conceptList([...(record.concepts ?? []), ...names]) });
	});
	// A taught idea keeps what the lesson said it is, so its review card has an answer even where the course has no material.
	guard("answers", () => {
		if (adminLesson(record) || !step.good) return;
		for (const n of stepConcepts(record, rb, stepId)) noteLessonAnswer(n, step.good);
	});
	if (lessonFinished(rb, after)) guard("lesson", () => finishLesson(deps, chatId, rb, now));
	return rec;
}

/** A lesson made for a StudyFlow task (a hand-in, admin): its words are not course ideas, so no concept or skill is recorded from it. */
export function adminLesson(record: { studyflow?: { taskId?: string } }): boolean {
	return !!record.studyflow?.taskId;
}

/** The lesson ends: marked done, StudyFlow told, the report filed, the next lesson's plan started. Replaces course_mark and lesson_report in the lesson. */
export function finishLesson(deps: CloseDeps, chatId: string, rb: Runbook, now: Date): void {
	const record = deps.chatStore.getChat(chatId);
	if (!record?.folder || !record.lesson) return;
	const lesson = getFolder(record.folder)?.lessons.find((l) => l.id === record.lesson);
	const report = reportFromSteps(chatId, rb, stepRecords({ chat: chatId }), now.toISOString(), record.folder, record.lesson, lesson?.title ?? record.title);
	guard("report", () => saveLessonReport(report));
	guard("mark", () => { markLesson(record.folder!, record.lesson!, "done", { chatId }); });
	guard("studyflow", () => { deps.lessonDone?.(record.folder!, record.lesson!); });
	guard("next lesson", () => { deps.lessonEnded?.(record.folder!, record.lesson!); });
}
