/**
 * The task tree (10 Nov, review 2): the picture a learner keeps beside the chat. The top is the StudyFlow task, its first
 * level the task's parts (StudyFlow's sub-tasks), and under the part being worked the lesson's own steps, to any depth.
 * Side branches the learner went down (a detour) are drawn as "tried". The panel is passive: no buttons, the only thing
 * a click does is fold or open a finished step.
 *
 * PURE and client-safe: the input types are structural (the server tree and StudyFlow work satisfy them), so this file
 * imports nothing from the server and a test can build a tree from plain objects. `layoutTree` places every row and edge,
 * so a render is deterministic and can be checked without a browser.
 */
import { subTaskOf, taskTitle } from "./block-title.ts";

export interface TreeLessonNode {
	id: string;
	title: string;
	parent?: string;
	status: "done" | "now" | "next" | "later" | "skipped";
}
export interface TreeLesson {
	title: string;
	nodes: readonly TreeLessonNode[];
	studyflow?: { taskId?: string; course?: string };
}
export interface TreeWork {
	taskId: string;
	course: string;
	title: string;
	dueAtMs?: number | null;
}
/** A side branch: what the learner needed that the plan did not list, hanging under the step it happened at. */
export interface TreeDetour { step: string; note: string }

export type TreeState = "done" | "now" | "ahead" | "tried";

export interface ViewNode {
	id: string;
	title: string;
	state: TreeState;
	/** On the lit path from the task down to where the learner is. */
	onPath: boolean;
	children: ViewNode[];
	/** Small grey words at the right of the row: the course, a due date. */
	aside?: string;
	/** A finished step starts folded (its steps hidden until clicked). */
	fold?: boolean;
}

export interface TaskTreeView {
	root: ViewNode;
	now: { say: string; uses?: string; then?: string; finished?: boolean };
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "by Fri 13 Nov", in the machine's own zone (the learner's), or undefined without a date. */
export function dueWords(ms: number | null | undefined): string | undefined {
	if (ms === null || ms === undefined || !Number.isFinite(ms)) return undefined;
	const d = new Date(ms);
	return `by ${DAY[d.getDay()]} ${d.getDate()} ${MONTH[d.getMonth()]}`;
}

/** The steps of one lesson as a tree of view nodes (skipped steps dropped; a step not yet reached shows no steps under it). */
function lessonSteps(lesson: TreeLesson, detours: readonly TreeDetour[]): ViewNode[] {
	const live = lesson.nodes.filter((n) => n.status !== "skipped");
	const ids = new Set(live.map((n) => n.id));
	const kids = new Map<string | undefined, TreeLessonNode[]>();
	for (const n of live) {
		const p = n.parent && ids.has(n.parent) ? n.parent : undefined;
		kids.set(p, [...(kids.get(p) ?? []), n]);
	}
	const tried = new Map<string, ViewNode[]>();
	detours.forEach((d, i) => {
		if (!ids.has(d.step) || !d.note.trim()) return;
		const v: ViewNode = { id: `detour-${i}`, title: short(d.note.trim(), 70), state: "tried", onPath: false, children: [] };
		tried.set(d.step, [...(tried.get(d.step) ?? []), v]);
	});
	const build = (n: TreeLessonNode): ViewNode => {
		const reached = n.status === "done" || n.status === "now";
		const subs = reached || (kids.get(n.id) ?? []).some((c) => c.status === "done" || c.status === "now") ? (kids.get(n.id) ?? []) : [];
		const children = subs.map((c) => build(c));
		const own = tried.get(n.id) ?? [];
		// tried branches sit after the steps already done and before the rest: that is where the learner turned aside
		const firstOpen = children.findIndex((c) => c.state !== "done");
		const at = firstOpen < 0 ? children.length : firstOpen;
		const all = [...children.slice(0, at), ...own, ...children.slice(at)];
		const real = all.filter((c) => c.state !== "tried");
		const hasNow = all.some((c) => c.state === "now" || c.onPath);
		let state: TreeState;
		if (hasNow) state = "ahead";
		else if (n.status === "now") state = "now";
		else if (n.status === "done" || (real.length > 0 && real.every((c) => c.state === "done"))) state = "done";
		else state = "ahead";
		const out: ViewNode = { id: n.id, title: n.title, state, onPath: state === "now" || hasNow, children: all };
		if (state === "done" && real.length > 0) out.fold = true;
		return out;
	};
	return (kids.get(undefined) ?? []).map((n) => build(n));
}

function walk(n: ViewNode, f: (n: ViewNode, parent: ViewNode | null) => void, parent: ViewNode | null = null) {
	f(n, parent);
	for (const c of n.children) walk(c, f, n);
}

/** A node and everything lit above it, in order from the root down to the open step; [] when no step is open. */
export function pathToNow(root: ViewNode): ViewNode[] {
	const out: ViewNode[] = [];
	const rec = (n: ViewNode): boolean => {
		out.push(n);
		if (n.state === "now") return true;
		for (const c of n.children) if (rec(c)) return true;
		out.pop();
		return false;
	};
	return rec(root) ? out : [];
}

/**
 * The tree for one chat. `work`: StudyFlow's open tasks. The chat's task (its `studyflow.taskId`) gives the top: when it
 * is a part of a bigger task, the bigger task is the root and its parts the first level; when it is a whole task, or when
 * there is no task, the lesson stands alone under the task's (or the lesson's) title.
 */
export function taskTreeView(input: { lesson: TreeLesson; work?: readonly TreeWork[]; detours?: readonly TreeDetour[] }): TaskTreeView {
	const { lesson, detours = [] } = input;
	const work = input.work ?? [];
	const steps = lessonSteps(lesson, detours);
	const task = lesson.studyflow?.taskId ? work.find((w) => w.taskId === lesson.studyflow!.taskId) : undefined;
	const sub = task ? subTaskOf(task, work) : null;
	let root: ViewNode;
	if (task && sub) {
		const parts = work.filter((w) => subTaskOf(w, work)?.parent.taskId === sub.parent.taskId);
		const level1: ViewNode[] = parts.map((p) => {
			if (p.taskId === task.taskId) {
				return { id: p.taskId, title: subTaskOf(p, work)!.step, state: "ahead", onPath: true, children: steps };
			}
			const due = dueWords(p.dueAtMs);
			return { id: p.taskId, title: subTaskOf(p, work)!.step, state: "ahead", onPath: false, children: [], ...(due ? { aside: due } : {}) };
		});
		root = { id: sub.parent.taskId, title: taskTitle(sub.parent.title), state: "ahead", onPath: true, children: level1, ...(sub.parent.course ? { aside: sub.parent.course } : {}) };
	} else {
		const title = task ? taskTitle(task.title) : lesson.title;
		const course = task?.course ?? lesson.studyflow?.course;
		root = { id: task?.taskId ?? "lesson", title, state: "ahead", onPath: true, children: steps, ...(course ? { aside: course } : {}) };
	}
	const path = pathToNow(root);
	const nowNode = path[path.length - 1];
	if (!nowNode) {
		const open = root.children.find((c) => c.state !== "done");
		return { root, now: { say: "Everything here is done", finished: true, ...(open ? { then: open.title } : {}) } };
	}
	// "Uses": the step finished just before this one, in tree order. "Then": the next step not yet done, or the next part.
	const order: ViewNode[] = [];
	walk(root, (n) => { if (n.children.length === 0 || n.state === "now") order.push(n); });
	const at = order.findIndex((n) => n.id === nowNode.id);
	const before = order.slice(0, Math.max(0, at)).reverse().find((n) => n.state === "done");
	let then: string | undefined = order.slice(at + 1).find((n) => n.state === "ahead" || n.state === "now")?.title;
	if (!then) {
		for (let i = path.length - 1; i > 0 && !then; i--) {
			const sibs = path[i - 1]!.children;
			then = sibs.slice(sibs.indexOf(path[i]!) + 1).find((c) => c.state !== "done" && c.state !== "tried")?.title;
		}
	}
	return { root, now: { say: nowNode.title, ...(before ? { uses: before.title } : {}), ...(then ? { then } : {}) } };
}

// ---- layout ----

export interface TreeRow {
	node: ViewNode;
	depth: number;
	parent: TreeRow | null;
	/** Drawn state: "active" for a step above the open one (its steps are being worked), else the node's own. */
	st: "done" | "now" | "ahead" | "tried" | "active";
	x: number;
	y: number;
	h: number;
	cy: number;
	lines: number;
	folded: boolean;
	/** For a folded step: how many steps it hides, and how many were tried. */
	hidden?: { steps: number; tried: number };
}
export interface TreeEdge { d: string; kind: "done" | "ahead" | "tried" | "merge"; thread: boolean }
export interface TreeLayout { rows: TreeRow[]; edges: TreeEdge[]; height: number; width: number; now?: TreeRow }

export const X0 = 26;
export const IND = 24;
export const R = 4.5;

const leaves = (n: ViewNode): { steps: number; tried: number } => {
	let steps = 0;
	let tried = 0;
	walk(n, (k) => { if (k !== n && k.state === "tried") tried++; else if (k !== n && k.children.every((c) => c.state === "tried")) steps++; });
	return { steps, tried };
};

/** Characters that fit on one line of a row's title; an estimate good enough to size a row before the browser draws it. */
function charsPerLine(depth: number, x: number, width: number, aside: string | undefined): number {
	const px = depth <= 1 ? 7.9 : depth === 2 ? 7 : 6.7;
	const room = width - (x + 13) - 18 - (aside ? aside.length * 6.4 + 10 : 0);
	return Math.max(10, Math.floor(room / px));
}

/** Where every row and edge goes. `toggled`: ids whose folded state the learner flipped. Pure. */
export function layoutTree(view: TaskTreeView, opts: { width?: number; toggled?: ReadonlySet<string> } = {}): TreeLayout {
	const width = opts.width ?? 380;
	const toggled = opts.toggled ?? new Set<string>();
	const rows: TreeRow[] = [];
	let y = 14;
	const lay = (n: ViewNode, depth: number, parent: TreeRow | null) => {
		const folded = (n.fold ?? false) !== toggled.has(n.id) && n.children.length > 0;
		const st: TreeRow["st"] = n.state === "ahead" && n.onPath ? "active" : n.state;
		const x = X0 + depth * IND + (n.state === "tried" ? 12 : 0);
		const hidden = folded ? leaves(n) : undefined;
		const aside = hidden ? `${hidden.steps} ${hidden.steps === 1 ? "step" : "steps"}${hidden.tried ? `, ${hidden.tried} tried` : ""}` : n.aside;
		const lines = Math.min(3, Math.max(1, Math.ceil(n.title.length / charsPerLine(depth, x, width, aside))));
		const lh = depth <= 1 ? 21 : depth === 2 ? 19 : 18;
		const h = (depth <= 1 ? 36 : 28) + (lines - 1) * lh;
		const row: TreeRow = { node: n, depth, parent, st, x, y, h, cy: y + (depth <= 1 ? 18 : 14), lines, folded, ...(hidden ? { hidden } : {}) };
		rows.push(row);
		y += h + (depth === 0 ? 4 : 0);
		if (!folded) for (const c of n.children) lay(c, depth + 1, row);
	};
	lay(view.root, 0, null);
	const byId = new Map(rows.map((r) => [r.node.id, r]));
	const edges: TreeEdge[] = [];
	for (const r of rows) {
		const p = r.parent;
		if (!p) continue;
		const px = p.x;
		const py = p.cy + R + 1;
		const cx = r.x - R - 2;
		const rad = Math.min(14, (cx - px) * 0.9);
		const d = `M ${px} ${py} V ${r.cy - rad} Q ${px} ${r.cy} ${px + rad} ${r.cy} H ${cx}`;
		const kind: TreeEdge["kind"] = r.st === "tried" ? "tried" : r.st === "ahead" ? "ahead" : "done";
		edges.push({ d, kind, thread: r.node.onPath });
		if (r.st === "tried") {
			const sibs = p.node.children;
			const next = sibs[sibs.indexOf(r.node) + 1];
			const nr = next ? byId.get(next.id) : undefined;
			if (nr) edges.push({ d: `M ${r.x} ${r.cy + R + 1} C ${r.x} ${nr.cy - 4}, ${nr.x + 8} ${nr.cy - 10}, ${nr.x + R + 1} ${nr.cy - 2}`, kind: "merge", thread: false });
		}
	}
	const now = rows.find((r) => r.st === "now");
	return { rows, edges, height: y + 20, width, ...(now ? { now } : {}) };
}
