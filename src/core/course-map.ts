/**
 * The course map (docs/design/opening-policy.md, move 2 and item 7): a small figure, never paragraphs, built by code from the
 * course's own facts: its parts in order, where they are in it, the next thing due and the exam. Structure and dates only, never a
 * breakdown of ideas that is theirs to find. It carries COURSE_MAP_MARK so a delivered map is found again in any chat ("once").
 * Pure: server/opening-facts.ts courseMapData gathers the input.
 */
import { COURSE_MAP_MARK } from "./opening-facts.ts";

export interface MapPart { title: string; state: "done" | "now" | "next" }
export interface CourseMapData {
	slug: string;
	title: string;
	/** Where the parts come from, named in the figure: "the app's plan of the course" or "StudyFlow's parts". */
	source: string;
	parts: MapPart[];
	due?: { title: string; dateText: string };
	exam?: string;
}

/** The most parts drawn; the rest are one "and N more" box. */
export const MAP_PARTS_MAX = 7;

const label = (t: string) => t.replace(/["\[\]{}()<>|#;`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);

/** The figure as a mermaid block. `asked`: they asked to see it again, so it may be sent again (the mark says so). */
export function courseMapFigure(d: CourseMapData, asked = false): string {
	const parts = d.parts.slice(0, MAP_PARTS_MAX);
	const more = d.parts.length - parts.length;
	const lines = ["```mermaid", "flowchart TD", `${COURSE_MAP_MARK} ${d.slug}${asked ? " asked" : ""}`];
	parts.forEach((p, i) => lines.push(`  p${i}["${i + 1}. ${label(p.title)}${p.state === "done" ? " (done)" : p.state === "now" ? " (you are here)" : ""}"]`));
	if (more > 0) lines.push(`  more["and ${more} more"]`);
	if (d.exam) lines.push(`  exam(["Exam: ${label(d.exam)}"])`);
	const chain = [...parts.map((_, i) => `p${i}`), ...(more > 0 ? ["more"] : []), ...(d.exam ? ["exam"] : [])];
	for (let i = 1; i < chain.length; i++) lines.push(`  ${chain[i - 1]} --> ${chain[i]}`);
	if (d.due) {
		lines.push(`  due{{"Next due: ${label(d.due.title)}, ${label(d.due.dateText)}"}}`);
		const at = parts.findIndex((p) => p.state === "now");
		lines.push(`  due -.- ${at >= 0 ? `p${at}` : chain[0] ?? "due"}`);
	}
	parts.forEach((p, i) => { if (p.state === "now") lines.push(`  style p${i} stroke-width:3px`); });
	lines.push("```");
	return lines.join("\n");
}

/** Is `words` (what the model says they asked) really in their last message? A substring check, never a reading of their words. */
export function saidInLast(lastLearner: string | undefined, words: string | undefined): boolean {
	const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
	return Boolean(words?.trim() && lastLearner && norm(lastLearner).includes(norm(words)));
}

/** Does this message carry a course map for `slug` that was not asked for again? (The delivery guard's "never twice" check.) */
export function carriesMap(message: string, slug: string): boolean {
	const mark = `${COURSE_MAP_MARK} ${slug}`;
	const i = message.indexOf(mark);
	return i >= 0 && !message.slice(i + mark.length).startsWith(" asked");
}
