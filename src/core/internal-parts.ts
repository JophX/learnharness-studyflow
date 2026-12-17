/**
 * Internal work rows: the agent's thinking and its file-search
 * tool calls are plumbing, not lesson. The student's lesson view hides them;
 * a details toggle brings them back. Pure and browser-safe.
 */
const INTERNAL_TOOLS: ReadonlySet<string> = new Set(["read", "ls", "find", "grep", "list_sessions", "list_propositions"]);

/** True for a message part that is internal work rather than lesson content. */
export function isInternalPart(part: { type: string }): boolean {
	if (part.type === "reasoning") return true;
	return part.type.startsWith("tool-") && INTERNAL_TOOLS.has(part.type.slice("tool-".length));
}
