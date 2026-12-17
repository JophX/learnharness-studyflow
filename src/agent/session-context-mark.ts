/**
 * Cache order: the system prompt is stable text first, the per-turn session context (clock, agenda minutes, held
 * concepts) last, behind this mark. A provider that caches by prefix (the Claude Code CLI) splits at the mark and
 * sends the context after the stable prefix, so a changed clock no longer rewrites the cached system prompt.
 */
export const SESSION_CONTEXT_MARK = "<!-- session context: changes every turn -->";

export function splitSessionContext(systemPrompt: string): { stable: string; context: string | undefined } {
	const at = systemPrompt.indexOf(SESSION_CONTEXT_MARK);
	if (at < 0) return { stable: systemPrompt, context: undefined };
	return { stable: systemPrompt.slice(0, at).trimEnd(), context: systemPrompt.slice(at + SESSION_CONTEXT_MARK.length).trim() || undefined };
}
