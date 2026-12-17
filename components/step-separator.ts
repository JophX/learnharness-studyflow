import { isInternalPart } from "../src/core/internal-parts";

/** A step-start rule belongs BETWEEN two steps that both show content.
 *  Bare rules (nothing visible before, nothing visible after yet, or two in a
 *  row) read as stray lines while a turn streams (owner report 2026-11-05).
 *
 *  "Visible" is decided by partRenders, which mirrors the chat renderer's
 *  switch in components/chat.tsx. Change one, change the other. */
type PartLike = { type: string; text?: string; state?: string; errorText?: string };

export type PartRenderCtx<P> = {
	/** The transcript's Details toggle (internal work rows show only when true). */
	showDetails: boolean;
	/** True when the artifact registry has a renderer for this tool name. */
	hasArtifactRenderer: (toolName: string) => boolean;
	/** True when the renderer shows this question part as a MalformedQuestion. */
	isMalformedQuestion: (part: P) => boolean;
};

const QUESTION_TOOLS: ReadonlySet<string> = new Set([
	"tool-quiz",
	"tool-probe",
	"tool-ask_user_question",
	"tool-explain",
	"tool-recall",
]);

/** Would the chat renderer draw anything visible for this part? */
export function partRenders<P extends PartLike>(part: P, ctx: PartRenderCtx<P>): boolean {
	if (part.type === "text") return (part.text ?? "").trim().length > 0;
	// data-plan-block draws nothing in the transcript (the map lives in the side panel tree).
	if (part.type === "data-plan-block") return false;
	// Reasoning is internal work: hidden unless Details is on. An empty
	// thinking row only shows as the live tail signal, which is not settled
	// content, so it does not count here (see reasoningRowVisible).
	if (part.type === "reasoning") return ctx.showDetails && (part.text ?? "").trim().length > 0;
	if (!part.type.startsWith("tool-")) return false;
	if (!ctx.showDetails && isInternalPart(part)) return false;
	// Tool errors that went back to the agent are invisible work: the learner sees no retry.
	if (part.state === "output-error") return false;
	if (QUESTION_TOOLS.has(part.type)) {
		return ctx.isMalformedQuestion(part as P) || part.state === "output-available";
	}
	// Live card while the call is being written; registry card otherwise.
	if (part.state === "input-streaming") return true;
	return ctx.hasArtifactRenderer(part.type.slice("tool-".length));
}

export function stepSeparatorVisible<P extends PartLike>(parts: readonly P[], index: number, ctx: PartRenderCtx<P>): boolean {
	let before = false;
	for (let i = 0; i < index; i++) if (partRenders(parts[i]!, ctx)) { before = true; break; }
	if (!before) return false;
	for (let i = index + 1; i < parts.length; i++) {
		if (parts[i]!.type === "step-start") return false;
		if (partRenders(parts[i]!, ctx)) return true;
	}
	return false;
}

/** A thinking row with no text is a bare line. It shows only as the live
 *  "Thinking..." signal on the streaming last part, never as a settled row. */
export function reasoningRowVisible(text: string | undefined, liveLast: boolean): boolean {
	return (text ?? "").trim().length > 0 || liveLast;
}
