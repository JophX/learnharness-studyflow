import { normalizeOptions, normalizeQuizType, parseAskInput, parseExplainInput, parseQuizInput, seededRandom, shuffleOptions, toolQuestionKind } from "@/src/core";
import { formLead, questionSpeech } from "@/lib/auto-read";

/**
 * The spoken text of a question tool call, with the options in the order the learner sees them (quiz options are shuffled
 * by a seed from the tool call id, exactly as the question dock does). Null when the input is not a readable question.
 */
export function pendingQuestionSpeech(tool: string, input: unknown, toolCallId: string): string | null {
	const canonical = tool === "probe" ? "quiz" : tool === "recall" ? "explain" : tool;
	const kind = toolQuestionKind(canonical as never);
	if (kind === "quiz") {
		const q = parseQuizInput(input);
		if (!q) return null;
		const opts = normalizeOptions(q.options as { label: string; value?: string }[]);
		const shown = opts.length ? shuffleOptions(opts, seededRandom(toolCallId)) : opts;
		return questionSpeech({ question: q.question, details: q.details, options: shown.map((o) => o.label), lead: formLead(q) });
	}
	const q = kind === "explain" ? parseExplainInput(input) : parseAskInput(input);
	if (!q) return null;
	// An ask option's detail is shown under it, so it is heard with it.
	const options = kind === "ask" ? normalizeOptions(((q as { options?: unknown[] }).options ?? []) as { label: string; value?: string; description?: string }[]).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })) : [];
	return questionSpeech({ question: q.question, details: q.details, options });
}
