/** Markdown that must not show raw in a one-line preview (cards, bars, teasers): inline code and bold become plain text. */
export function stripInlineMarkdown(text: string): string {
	return text
		.replace(/`+([^`]*)`+/g, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1");
}
