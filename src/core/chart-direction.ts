/**
 * A left-to-right flowchart in a message is shown top-down (the chat column is made for a column; a wide chart would
 * shrink or scroll, components/mermaid-fit.ts). So the words next to it must say top-down too, on screen and read aloud:
 * the view projection (core/view.ts) turns the chart and the direction words of that same message together. Pure.
 */

const LR_FENCE = /(```mermaid[^\n]*\n(?:\s*(?:%%[^\n]*)?\n)*\s*(?:flowchart|graph)(?:-elk)?\s+)(?:LR|RL)\b/gi;

const WORDS: Array<[RegExp, string]> = [
	[/\bleft[- ]to[- ]right\b/gi, "top to bottom"],
	[/\bright[- ]to[- ]left\b/gi, "bottom to top"],
	[/\bhorizontally\b/gi, "vertically"],
	[/\bon the left\b/gi, "above"],
	[/\bon the right\b/gi, "below"],
	[/\bto the left of\b/gi, "above"],
	[/\bto the right of\b/gi, "below"],
	[/\bto the right\b/gi, "below"],
	[/\bto the left\b/gi, "above"],
];

const keepCase = (from: string, to: string) => (/^[A-Z]/.test(from) ? to.charAt(0).toUpperCase() + to.slice(1) : to);

/** The text with its left-to-right mermaid flowcharts made top-down and, only then, its direction words in the prose
 *  outside the code fences; text with no such chart comes back unchanged. */
export function topDownCharts(text: string): string {
	LR_FENCE.lastIndex = 0;
	if (!LR_FENCE.test(text)) return text;
	LR_FENCE.lastIndex = 0;
	return text.split(/(```[\s\S]*?(?:```|$))/g).map((seg) => {
		if (seg.startsWith("```")) return seg.replace(LR_FENCE, "$1TD");
		return WORDS.reduce((s, [re, to]) => s.replace(re, (m) => keepCase(m, to)), seg);
	}).join("");
}
