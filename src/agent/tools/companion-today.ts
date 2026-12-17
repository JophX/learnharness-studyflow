/**
 * The companion's reads of what the Today page used to show: review due, what to study next, where reading stopped,
 * bridges between courses, and how solid each course is. Read-only. The data comes through an injected context built
 * from the same server functions the page's APIs call (server/companion.ts), so the agent layer imports no server module.
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { bridgeLine, type TodayBridge } from "../../core/link-trust.ts";
import type { NextIdea } from "../../core/study-next.ts";

export interface TodayReview { due: readonly { name: string; why?: string }[]; later: number; exams: readonly { title: string; days: number }[] }
export interface TodayReading { title: string; section: string; index: number; of: number; at: string }
export interface TodayReadiness { course: string; solid: number; learning: number; shaky: number; planned: number }

export interface CompanionTodayContext {
	review: () => TodayReview;
	next: () => Promise<{ next: readonly NextIdea[]; stale: boolean; pending: boolean }>;
	reading: () => readonly TodayReading[];
	bridges: () => readonly TodayBridge[];
	readiness: () => readonly TodayReadiness[];
}

const none = Type.Object({});
const MAX_ROWS = 12;

export function reviewText(r: TodayReview): string {
	const exams = r.exams.slice(0, 2).map((e) => `${e.title} exam ${e.days === 0 ? "today" : e.days === 1 ? "tomorrow" : `in ${e.days} days`}`).join("; ");
	const head = r.due.length ? `${r.due.length} concept${r.due.length === 1 ? "" : "s"} to review` : "Nothing is fading right now";
	return [head + (r.later ? ` (${r.later} more fade within a week)` : "") + (exams ? `. ${exams}` : ""), ...r.due.slice(0, MAX_ROWS).map((d) => `- ${d.name}${d.why ? `: ${d.why}` : ""}`)].join("\n");
}

export function nextText(n: { next: readonly NextIdea[]; stale: boolean; pending: boolean }): string {
	if (!n.next.length) return n.pending ? "StudyFlow has not been read yet, so there is nothing to rank. Try again in a few seconds." : "Nothing to suggest right now.";
	return [...n.next.map((x) => `- ${x.name} (${x.state}; ${x.courses.join(", ")}): ${x.reasons.join("; ")}`), ...(n.stale ? ["(Based on StudyFlow's last reading; a fresh one is on its way.)"] : [])].join("\n");
}

export function readingText(rows: readonly TodayReading[]): string {
	if (!rows.length) return "No document has been read yet.";
	return rows.map((r) => `- ${r.title}: section ${r.index + 1} of ${r.of} ("${r.section}"), last read ${r.at.slice(0, 10)}`).join("\n");
}

export function bridgesText(rows: readonly TodayBridge[]): string {
	if (!rows.length) return "No ideas shared between courses.";
	return rows.slice(0, MAX_ROWS).map((b) => `- ${b.name} (${b.state}): ${bridgeLine(b)}`).join("\n");
}

export function readinessText(rows: readonly TodayReadiness[]): string {
	if (!rows.length) return "No course has concepts yet.";
	return rows.map((r) => `- ${r.course}: ${r.solid} of ${r.solid + r.learning + r.shaky + r.planned} solid, ${r.learning} learning, ${r.shaky} shaky, ${r.planned} not studied`).join("\n");
}

export function todayTools(ctx: CompanionTodayContext): Record<string, AgentTool<any>> {
	const tool = (name: string, description: string, run: () => string | Promise<string>): AgentTool<any> =>
		({ name, label: name, description, parameters: none, execute: serverExecute(name, none, run) });
	return {
		review_due: tool("review_due", "How many concepts are due for review, which, and the nearest exams.", () => reviewText(ctx.review())),
		study_next: tool("study_next", "Concepts worth studying next, with the reasons, from what StudyFlow has coming up.", async () => nextText(await ctx.next())),
		reading_pickup: tool("reading_pickup", "Documents the learner was reading, and where they stopped.", () => readingText(ctx.reading())),
		bridges: tool("bridges", "Ideas that live in more than one course; a shaky one is shaky everywhere.", () => bridgesText(ctx.bridges())),
		readiness: tool("readiness", "Per course: how many concepts are solid, learning, shaky or not studied.", () => readinessText(ctx.readiness())),
	};
}
