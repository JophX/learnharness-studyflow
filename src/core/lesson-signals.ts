/**
 * Pace from the learner's own graded answers (docs/LESSON_ARCHITECTURE.md 13.1 P9d): pure, no model call.
 * One line for a lesson that has no runbook step card to carry its signals, so the existing pace doctrine
 * ("signals move the frequency of checks") has something to act on. Predictions are bets, not checks: they never count.
 */

/** A graded answer, newest last. `secs` is the time from the question's message to the answer (reading included), when both are known. */
export interface PaceAnswer {
	correct: boolean;
	secs?: number;
}

interface LooseMessage {
	role?: string;
	content?: unknown;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	timestamp?: number;
	details?: { kind?: string; questionType?: string; correct?: boolean; dontKnow?: boolean; dismissed?: boolean; answeredAt?: string } | null;
}

/** Quick: answered within this long of the question being posed, reading included. */
export const QUICK_SECS = 30;
/** How many right in a row earn bigger steps, and how many misses in a row call for a smaller one. */
export const STREAK_RIGHT = 3;
export const STREAK_MISS = 2;

/** The graded check answers of a transcript (quiz answers; dismissed ones and predictions left out), oldest first. */
export function paceAnswers(messages: readonly unknown[]): PaceAnswer[] {
	const posedAt = new Map<string, number>();
	for (const m of messages as LooseMessage[]) {
		if (m.role !== "assistant" || !Array.isArray(m.content) || typeof m.timestamp !== "number") continue;
		for (const b of m.content as { type?: string; id?: string; name?: string }[]) if (b.type === "toolCall" && b.name === "quiz" && b.id) posedAt.set(b.id, m.timestamp);
	}
	const out: PaceAnswer[] = [];
	for (const m of messages as LooseMessage[]) {
		if (m.role !== "toolResult" || m.toolName !== "quiz" || m.isError || !m.toolCallId) continue;
		const d = m.details;
		if (!d || d.kind !== "quiz" || d.dismissed || d.questionType === "predict" || typeof d.answeredAt !== "string") continue;
		const start = posedAt.get(m.toolCallId);
		const end = Date.parse(d.answeredAt);
		const secs = start !== undefined && Number.isFinite(end) && end >= start ? Math.round((end - start) / 1000) : undefined;
		out.push({ correct: d.dontKnow !== true && d.correct === true, ...(secs !== undefined ? { secs } : {}) });
	}
	return out;
}

/** The one pace line for the session context, or undefined when the recent answers do not call for a change. */
export function paceHint(answers: readonly PaceAnswer[]): string | undefined {
	const missed = answers.slice(-STREAK_MISS);
	if (missed.length === STREAK_MISS && missed.every((a) => !a.correct)) return `Pace: the last ${STREAK_MISS} checks were missed → a smaller step, and re-teach before the next check.`;
	const run = answers.slice(-STREAK_RIGHT);
	if (run.length < STREAK_RIGHT || !run.every((a) => a.correct)) return undefined;
	const quick = run.every((a) => a.secs !== undefined && a.secs <= QUICK_SECS);
	return `Pace: the last ${STREAK_RIGHT} checks were right${quick ? " and quick" : ""} → fewer checks, bigger steps.`;
}

/** The pace line for a transcript. */
export function paceHintFor(messages: readonly unknown[]): string | undefined {
	return paceHint(paceAnswers(messages));
}
