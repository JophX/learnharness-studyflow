/**
 * How a diagram sits in the chat column: ONE rule, pure (the in-chat block, components/md-blocks.tsx, applies it).
 *
 * A diagram's text is never smaller than the session's own text. The old rule shrank any wide chart to the column
 * width, so a 7-box left-to-right flowchart came out with 5 px labels (10 Nov, the user's own chat). Now the chart is
 * drawn at its natural size scaled so its base font equals the session font: a chart that fits the column is centred; one
 * that does not is first laid out top-down (a left-to-right flowchart turns into a column, which the chat is made for),
 * and one that is still too wide scrolls sideways inside its own frame. Shrinking to fit is not an option.
 */

/** The chart's base font size (px). Mermaid sizes ALL its text from it, so natural width x (session font / this) is the
 *  width at which the labels read at the session's size. Pinned in mermaid-render.ts (mermaidTheme.fontSize). */
export const CHART_BASE_FONT_PX = 16;

export type ChartFit =
	/** Width in px at which the chart's text equals the session's; it fits the column. */
	| { mode: "fit"; width: number }
	/** Draw it again top-down: a left-to-right flowchart wider than the column. */
	| { mode: "top-down" }
	/** Still wider than the column: keep the readable width and scroll sideways. */
	| { mode: "scroll"; width: number };

const LEFT_TO_RIGHT = /^(\s*(?:---[\s\S]*?---\s*)?(?:%%[^\n]*\n\s*)*(?:flowchart|graph)(?:-elk)?\s+)(LR|RL)\b/i;

/** Is this a flowchart drawn left to right (which can be turned top-down without changing what it says)? */
export function isLeftToRight(chart: string): boolean {
	return LEFT_TO_RIGHT.test(chart);
}

/** The same flowchart drawn top-down. Anything that is not a left-to-right flowchart comes back unchanged. */
export function toTopDown(chart: string): string {
	return chart.replace(LEFT_TO_RIGHT, "$1TD");
}

/** Where a chart of this natural width goes in a column of this width, with the session's text at `fontPx`.
 *  `alreadyTopDown`: it was turned top-down once; the next answer is fit or scroll, never another turn. */
export function chartFit(naturalWidth: number, columnWidth: number, fontPx: number, opts: { chart: string; alreadyTopDown?: boolean }): ChartFit {
	const width = Math.max(1, Math.round((naturalWidth * fontPx) / CHART_BASE_FONT_PX));
	if (width <= columnWidth) return { mode: "fit", width };
	if (!opts.alreadyTopDown && isLeftToRight(opts.chart)) return { mode: "top-down" };
	return { mode: "scroll", width };
}
