/**
 * TOKEN BOUNDARY (13 Nov): the user's money rule: "token usage have to be safe, they cannot fail because they correspond
 * directly to money". Two pure guards, both measured on data/chats (scripts/token-audit.mts):
 *
 *  1. A CEILING ON ONE TOOL RESULT where results enter the model (toLlmMessages; the record keeps the full text). Every
 *     result is resent on every later call until compaction, so one fat result is paid for dozens of times. Measured over
 *     the largest chats: p50 15-180 tokens, real maximum 4,435 (the learner-model ladder, being fixed in probe.ts) and
 *     2,874 (a slide deck read). The ceiling is 6,000 tokens (24,000 chars): above every healthy result seen, so nothing
 *     legitimate is cut, but a runaway read/search/job result can no longer ride the whole chat.
 *  2. A COST METER per chat. A turn's tokens = input + cacheRead + cacheWrite + output over its model calls. Measured over
 *     13 chats: a healthy turn is up to ~200k (p50 of the per-chat maximum 139k, p90 202k); the compaction turn of the
 *     runaway chat was 327k; that chat reached 4.25M in total against a healthy chat's 1.48M and a median of 245k.
 *     Bounds: one turn > 400,000 tokens (twice the worst healthy turn), a chat passing 2,000,000 (above the healthiest
 *     long chat), then every further 1,000,000. A bound is a loud warning, never a stop: the learner's chat keeps working.
 */

export const TOOL_RESULT_MAX_TOKENS = 6_000;
export const TOOL_RESULT_MAX_CHARS = TOOL_RESULT_MAX_TOKENS * 4;
export const TURN_TOKENS_WARN = 400_000;
export const CHAT_TOKENS_WARN = 2_000_000;
export const CHAT_TOKENS_WARN_STEP = 1_000_000;

export interface StepTokens { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens?: number }

/** What a result is cut to when it is over the ceiling, with a note the model can act on. */
export function capToolResultText(text: string, maxChars = TOOL_RESULT_MAX_CHARS): string {
	if (text.length <= maxChars) return text;
	const cut = text.slice(0, maxChars);
	const nl = cut.lastIndexOf("\n");
	const head = nl > maxChars * 0.8 ? cut.slice(0, nl) : cut;
	return `${head}\n[cut: this result was ${Math.ceil(text.length / 4)} tokens, over the ${Math.round(maxChars / 4)}-token limit; ask for a narrower part if you need the rest]`;
}

/** The wire face of a tool result: text parts capped (each part and the total), other parts (images) untouched. Returns the same object when nothing is over. */
export function capToolResultContent<T extends { type: string; text?: string }>(content: readonly T[], maxChars = TOOL_RESULT_MAX_CHARS): readonly T[] {
	let budget = maxChars;
	let changed = false;
	const out = content.map((part) => {
		if (part.type !== "text" || typeof part.text !== "string") return part;
		const next = capToolResultText(part.text, Math.max(budget, 200));
		budget -= Math.min(part.text.length, Math.max(budget, 200));
		if (next === part.text) return part;
		changed = true;
		return { ...part, text: next };
	});
	return changed ? out : content;
}

export const stepTokens = (s: StepTokens): number => (s.inputTokens ?? 0) + (s.cacheReadTokens ?? 0) + (s.cacheWriteTokens ?? 0) + (s.outputTokens ?? 0);
export const turnTokens = (steps: readonly StepTokens[]): number => steps.reduce((a, s) => a + stepTokens(s), 0);

export interface MeterReading { turnTokens: number; cumulativeTokens: number; warnings: string[] }

/** One turn's reading against the bounds; `before` is the chat's cumulative tokens before this turn. */
export function meterTurn(before: number, steps: readonly StepTokens[]): MeterReading {
	const turn = turnTokens(steps);
	const cumulative = before + turn;
	const warnings: string[] = [];
	if (turn > TURN_TOKENS_WARN) warnings.push(`one turn used ${turn.toLocaleString("en-US")} tokens (bound ${TURN_TOKENS_WARN.toLocaleString("en-US")}) over ${steps.length} model calls`);
	const band = (n: number) => (n < CHAT_TOKENS_WARN ? -1 : Math.floor((n - CHAT_TOKENS_WARN) / CHAT_TOKENS_WARN_STEP));
	if (band(cumulative) > band(before)) warnings.push(`this chat has now used ${cumulative.toLocaleString("en-US")} tokens (bound ${CHAT_TOKENS_WARN.toLocaleString("en-US")}, then every ${CHAT_TOKENS_WARN_STEP.toLocaleString("en-US")})`);
	return { turnTokens: turn, cumulativeTokens: cumulative, warnings };
}

/** The chat's cumulative tokens before a new turn: the last logged snapshot, else a fold of the log (older records carry none). */
export function cumulativeBefore(turns: readonly { cumulativeTokens?: number; steps?: readonly StepTokens[] }[] | undefined): number {
	if (!turns?.length) return 0;
	const last = turns[turns.length - 1]!;
	if (typeof last.cumulativeTokens === "number") return last.cumulativeTokens;
	return turns.reduce((a, t) => a + turnTokens(t.steps ?? []), 0);
}
