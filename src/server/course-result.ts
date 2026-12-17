/**
 * Recording the result of an exam that was sat (the course page's "Enter the exam result"). The part and the attempt come from
 * StudyFlow's own passport, read here, never from the page; the write is StudyFlow's catalog action `passport_record_step`
 * through the same gate the assistant uses (undo, repeat guard, outbox when StudyFlow is away).
 */
import { forgetStudyflowFacts, studyflowFacts } from "./course-facts.ts";
import { getFolder } from "../store/folders.ts";

export const RESULT_CHOICES = ["passed", "failed", "komplettering"] as const;
export type ResultChoice = (typeof RESULT_CHOICES)[number];
export const isResultChoice = (v: unknown): v is ResultChoice => (RESULT_CHOICES as readonly string[]).includes(String(v));

export type RunAction = (action: string, params: Record<string, unknown>) => Promise<string>;

export interface ResultUndo { nodeId: string; attempt?: number | string }

/** Act at once, show undo: the answer carries what undoResult needs to take it back (the same step with clear: true). */
export async function recordResult(slug: string, step: ResultChoice, run?: RunAction, undo?: ResultUndo): Promise<{ ok: true; said: string; undo?: ResultUndo } | { ok: false; error: string }> {
	const folder = getFolder(slug);
	const code = folder?.studyflowCode ?? folder?.studyflowCourse;
	if (!folder || !code) return { ok: false, error: "This course is not in StudyFlow." };
	const aw = undo ? { nodeId: undo.nodeId, attempt: undo.attempt } : (await studyflowFacts(slug)).reading?.awaiting;
	if (!aw) return { ok: false, error: "StudyFlow has no exam waiting for a result." };
	// Through the relay outbox (registry row "passport"): one intent per part, attempt and answer, retried when StudyFlow is
	// away, shown on Today if StudyFlow refuses it, and undoable when StudyFlow gives an inverse.
	const { relayWrite } = await import("./studyflow-actions.ts");
	const send: RunAction = run ?? (async (action, params) => {
		const r = await relayWrite(action, params as Record<string, string | number | boolean>, { id: `result-${code}-${aw.nodeId}-${String(aw.attempt ?? "")}-${step}${undo ? `-undo-${Date.now()}` : ""}`, label: undo ? `${folder.title}: exam result taken back` : `${folder.title}: exam ${step === "komplettering" ? "needs completing" : step}` });
		return r.status === "sent" ? r.said : "Saved; it reaches StudyFlow by itself as soon as StudyFlow answers.";
	});
	try {
		const said = await send("passport_record_step", { courseId: code, nodeId: aw.nodeId, attempt: aw.attempt, step, ...(undo ? { clear: true } : {}) });
		forgetStudyflowFacts(slug);
		return { ok: true, said, ...(undo ? {} : { undo: { nodeId: aw.nodeId, ...(aw.attempt != null ? { attempt: aw.attempt } : {}) } }) };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
}
