/**
 * The lesson map at the start of a lesson (replaces the mermaid flow graph in the chat).
 * Two layers: THIS LESSON (right-sized steps, minutes, a "You get" line) is primary; COMING UP IN THE COURSE
 * (next lessons, deadlines, the exam) is secondary. Pure: grouping, labels and the timeline. Node ids are the
 * grouping key only and never reach the screen.
 */
import type { Deadline } from "./companion.ts";
import type { FolderLesson } from "./contracts/chat.ts";

import type { PlanStepSpec } from "./contracts/plan.ts";
export type { PlanStepSpec };

export interface LessonStep {
	title: string;
	minutes?: number;
	gives?: string;
	/** Titles of nodes the learner showed shaky before; shown only when the map is expanded. */
	shaky?: string;
	state: "done" | "current" | "upcoming";
}

export const LESSON_MAP_LABELS = {
	lesson: "This lesson",
	course: "Coming up in the course",
	youGet: "You get",
	shaky: "Shaky from before",
	expand: "Show every step",
	collapse: "Show less",
	here: "You are here",
	next: "Next lesson",
	exam: "Exam",
	empty: "Nothing dated yet.",
} as const;

interface MapNode { id: string; title: string; status?: "current" | "visited" | "upcoming" }
interface MapEdge { from: string; to: string }

/** Prerequisites first (Kahn, stable by input order). */
function order(nodes: readonly MapNode[], edges: readonly MapEdge[]): MapNode[] {
	const indeg = new Map(nodes.map((n): [string, number] => [n.id, 0]));
	for (const e of edges) if (indeg.has(e.to) && indeg.has(e.from)) indeg.set(e.to, indeg.get(e.to)! + 1);
	const out: MapNode[] = [];
	const left = [...nodes];
	while (left.length > 0) {
		const i = left.findIndex((n) => indeg.get(n.id) === 0);
		const n = left.splice(i === -1 ? 0 : i, 1)[0]!;
		out.push(n);
		for (const e of edges) if (e.from === n.id && indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to)! - 1);
	}
	return out;
}

const join = (titles: string[]): string =>
	titles.length === 1 ? titles[0]! : titles.length === 2 ? `${titles[0]} and ${titles[1]}` : `${titles[0]} to ${titles[titles.length - 1]}`;

/**
 * Group the plan into 3-5 steps. With the teacher's `steps` they are used as given (nodes missing from every step
 * are appended to the last one so none is lost; unknown ids are dropped). Without them (old plans) the nodes
 * are chunked in prerequisite order and carry no minutes or "You get" line.
 */
export function groupSteps(
	nodes: readonly MapNode[],
	edges: readonly MapEdge[],
	current: string | null,
	specs?: readonly PlanStepSpec[],
	shakyTitles: readonly string[] = [],
): LessonStep[] {
	const sorted = order(nodes, edges);
	const byId = new Map(sorted.map((n) => [n.id, n] as const));
	let groups: { title: string; nodes: MapNode[]; minutes?: number; gives?: string }[];
	const given = (specs ?? []).map((s) => ({ ...s, nodes: s.nodes.map((id) => byId.get(id)).filter((n): n is MapNode => !!n) })).filter((s) => s.nodes.length > 0);
	if (given.length > 0) {
		const used = new Set(given.flatMap((s) => s.nodes.map((n) => n.id)));
		const rest = sorted.filter((n) => !used.has(n.id));
		if (rest.length > 0) given[given.length - 1]!.nodes.push(...rest);
		groups = given.map((s) => ({ title: s.title, nodes: s.nodes, ...(s.minutes ? { minutes: s.minutes } : {}), ...(s.gives ? { gives: s.gives } : {}) }));
	} else {
		const n = sorted.length;
		const count = n === 0 ? 0 : n <= 3 ? n : Math.min(5, Math.max(3, Math.ceil(n / 2)));
		groups = [];
		for (let i = 0; i < count; i++) {
			const slice = sorted.slice(Math.floor((i * n) / count), Math.floor(((i + 1) * n) / count));
			groups.push({ title: join(slice.map((x) => x.title)), nodes: slice });
		}
	}
	const curAt = groups.findIndex((g) => g.nodes.some((x) => x.id === current));
	const here = curAt === -1 ? 0 : curAt;
	return groups.map((g, i) => {
		const shaky = g.nodes.filter((x) => shakyTitles.some((t) => t.toLowerCase() === x.title.toLowerCase())).map((x) => x.title);
		return {
			title: g.title,
			...(g.minutes ? { minutes: g.minutes } : {}),
			...(g.gives ? { gives: g.gives } : {}),
			...(shaky.length ? { shaky: shaky.join(", ") } : {}),
			state: i < here ? "done" : i === here ? "current" : "upcoming",
		};
	});
}

export interface TimelineItem {
	kind: "lesson" | "deadline" | "exam";
	title: string;
	/** "Next lesson", "due Tue 17 Nov, in 10 days" */
	when: string;
	daysLeft?: number;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayLabel(ymd: string): string {
	const d = new Date(`${ymd.slice(0, 10)}T12:00:00`);
	return Number.isNaN(d.getTime()) ? ymd : `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
const inDays = (n: number) => (n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);

/** Next lessons of the course (order, no dates), then dated deadlines and the exam, soonest first. */
export function buildTimeline(input: {
	lessons: readonly Pick<FolderLesson, "id" | "title" | "status">[];
	lessonId?: string;
	deadlines: readonly Deadline[];
	examDate?: string;
	now: Date;
	maxLessons?: number;
}): TimelineItem[] {
	const at = input.lessons.findIndex((l) => l.id === input.lessonId);
	const later = input.lessons.filter((l, i) => (at === -1 ? l.status !== "done" : i > at) && l.id !== input.lessonId).slice(0, input.maxLessons ?? 2);
	const items: TimelineItem[] = later.map((l, i) => ({ kind: "lesson", title: l.title, when: i === 0 ? LESSON_MAP_LABELS.next : "Later" }));
	const dated: TimelineItem[] = input.deadlines.map((d) => ({
		kind: d.kind === "exam" ? "exam" : "deadline",
		title: d.title,
		when: `${d.kind === "exam" ? "" : "due "}${dayLabel(d.when)}, ${inDays(d.daysLeft)}`,
		daysLeft: d.daysLeft,
	}));
	if (input.examDate && !dated.some((d) => d.kind === "exam")) {
		const today = new Date(input.now.getFullYear(), input.now.getMonth(), input.now.getDate()).getTime();
		const t = new Date(`${input.examDate.slice(0, 10)}T12:00:00`).getTime();
		const left = Math.round((t - today) / 86_400_000);
		if (left >= 0) dated.push({ kind: "exam", title: LESSON_MAP_LABELS.exam, when: `${dayLabel(input.examDate)}, ${inDays(left)}`, daysLeft: left });
	}
	dated.sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0));
	return [...items, ...dated];
}
