/**
 * After a shown answer the teacher asks one similar question; until the learner answers it, the
 * "Next problem" button stays away, so the screen carries one follow-up and not two.
 */
export function endsOnOpenQuestion(messages: readonly unknown[]): boolean {
	const last = messages[messages.length - 1] as { role?: string; content?: unknown } | undefined;
	if (!last || last.role !== "assistant" || !Array.isArray(last.content)) return false;
	const text = (last.content as Array<{ type?: string; text?: string }>)
		.filter((b) => b.type === "text" && typeof b.text === "string")
		.map((b) => b.text as string)
		.join("\n")
		.trim();
	const line = text.split(/\n+/).pop() ?? "";
	return /\?[\s*_"')\]]*$/.test(line.trim());
}
