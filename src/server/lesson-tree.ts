/**
 * The lesson tree: ONE exported function the UI reads (10 Nov, review 2 roadmap 5). It joins the chat's RunbookState (where
 * the lesson stands), the plan's step shapes (titles, owners, minutes, the hard part each serves) and the step records
 * (how much help each closed step took), so no component reads the runbook files or the state itself.
 *
 * STABLE CONTRACT: `LessonTree` and `getLessonTree(chatId)` keep their field names. New fields may be added, none renamed.
 * `undefined` = this chat has no lesson plan (nothing to draw). Nodes are in lesson order; `parent` is set where a step
 * breaks down a coarser one (a task's steps). `later` nodes are plan steps not yet reached: the UI shows them only as the
 * tree reveals itself (progressive reveal), and a node of a two-stage plan that is named but not yet prepared has
 * `prepared: false`.
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { Runbook, RunbookState, Step } from "../core/contracts/runbook.ts";
import type { PlanTree } from "../core/contracts/plan.ts";
import { derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { lessonTurnState } from "../core/lesson-turn.ts";
import { ownerForRung, rungOfStepHelp, type Owner } from "../core/session-state.ts";
import type { HelpLevel, StepRecord } from "../core/step-record.ts";
import { aloneShare } from "../core/step-record.ts";
import { chatStore } from "../store/chats.ts";
import { stepRecords } from "../store/step-records.ts";
import { runbookFor } from "./runbook-context.ts";

export type TreeStatus = "done" | "now" | "next" | "later" | "skipped";

export interface LessonTreeNode {
	id: string;
	title: string;
	/** The coarser step this one breaks down, when the plan says so. */
	parent?: string;
	status: TreeStatus;
	minutes: number;
	/** A stretch step (not core) is cut first when time runs short. */
	core: boolean;
	owner?: Owner;
	/** The hard part this step serves, in words. */
	hard?: string;
	/** What the step stands on, as the plan names it (skill ids or concept names). */
	skills: string[];
	/** False for a step named by stage 1 of the plan that is not yet prepared. */
	prepared: boolean;
	/** How much help the step took, once it is closed (from its step record). */
	help?: HelpLevel;
	/** Minutes the step took, once closed. */
	tookMinutes?: number;
}

export interface LessonTree {
	chatId: string;
	/** The plan's key, "course/lesson". */
	key: string;
	/** "opening": only the first steps are prepared, the rest are named. "full": every step is prepared. */
	stage: "opening" | "full";
	title: string;
	goal: string;
	hard: { id: string; what: string }[];
	/** The id of the open step; null when none is left. */
	at: string | null;
	/** The opening message has been said. */
	openingDone: boolean;
	nodes: LessonTreeNode[];
	progress: { done: number; total: number; minutesLeft: number };
	/** Share of closed steps done alone (0-1); undefined until one closes. */
	aloneShare?: number;
	/** The StudyFlow work this session serves, when it serves one. */
	studyflow?: { taskId?: string; blockId?: string; course?: string };
}

/** Pure: the tree from what the chat holds. `records`: the step records of this chat. */
export function lessonTreeOf(chatId: string, record: Pick<ChatRecord, "studyflow" | "title"> & Partial<Pick<ChatRecord, "messages">>, rb: Runbook, state: RunbookState, records: readonly StepRecord[] = []): LessonTree {
	const byNode = new Map(records.filter((r) => r.chat === chatId).map((r) => [r.node, r]));
	const hardOf = (id: string | undefined) => (rb.hard ?? []).find((h) => h.id === id)?.what;
	const gone = new Set([...state.done, ...state.skipped]);
	let seenNow = false;
	let seenNext = false;
	const status = (id: string): TreeStatus => {
		if (state.skipped.includes(id)) return "skipped";
		if (state.done.includes(id)) return "done";
		if (id === state.at) { seenNow = true; return "now"; }
		if (gone.has(id)) return "done";
		if (seenNow && !seenNext) { seenNext = true; return "next"; }
		return "later";
	};
	const fromStep = (s: Step): LessonTreeNode => {
		const rec = byNode.get(s.id);
		const owner: Owner = s.owner ?? ownerForRung(rungOfStepHelp(s.help) ?? 0);
		const hard = hardOf(s.for);
		return {
			id: s.id, title: s.title, ...(s.parent ? { parent: s.parent } : {}), status: status(s.id), minutes: s.minutes, core: s.core, owner,
			...(hard ? { hard } : {}), skills: [...s.skills], prepared: true,
			...(rec ? { help: rec.help, tookMinutes: rec.minutes } : {}),
		};
	};
	const nodes: LessonTreeNode[] = rb.steps.map(fromStep);
	for (const o of rb.outline ?? []) {
		if (nodes.some((n) => n.id === o.id)) continue;
		const hard = hardOf(o.for);
		nodes.push({ id: o.id, title: o.title, ...(o.parent ? { parent: o.parent } : {}), status: status(o.id), minutes: o.minutes, core: true, ...(o.owner ? { owner: o.owner } : {}), ...(hard ? { hard } : {}), skills: [], prepared: false });
	}
	const total = nodes.filter((n) => n.status !== "skipped").length;
	const done = nodes.filter((n) => n.status === "done").length;
	const minutesLeft = nodes.filter((n) => n.core && (n.status === "now" || n.status === "next" || n.status === "later")).reduce((n, x) => n + (x.minutes || 0), 0);
	const share = aloneShare(nodes.flatMap((n) => (n.help ? [{ help: n.help }] : [])));
	return {
		chatId, key: rb.key, stage: rb.stage === "opening" ? "opening" : "full", title: rb.lesson?.title ?? record.title, goal: rb.goal ?? "",
		hard: (rb.hard ?? []).map((h) => ({ id: h.id, what: h.what })),
		at: nodes.some((n) => n.status === "now") ? state.at : null,
		openingDone: state.done.includes("opening") || (record.messages !== undefined && !lessonTurnState(record.messages).opening),
		nodes, progress: { done, total, minutesLeft },
		...(share !== undefined ? { aloneShare: share } : {}),
		...(record.studyflow ? { studyflow: record.studyflow } : {}),
	};
}

/** Dependency order (prerequisites first), ties by authored order; a cycle falls back to authored order. */
function dependencyOrder(tree: PlanTree): string[] {
	const ids = tree.nodes.map((n) => n.id);
	const known = new Set(ids);
	const indeg = new Map(ids.map((id) => [id, 0]));
	for (const e of tree.edges) if (known.has(e.from) && known.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
	const out: string[] = [];
	const left = new Set(ids);
	while (left.size) {
		const next = ids.find((id) => left.has(id) && (indeg.get(id) ?? 0) === 0);
		if (next === undefined) { out.push(...ids.filter((id) => left.has(id))); break; }
		left.delete(next);
		out.push(next);
		for (const e of tree.edges) if (e.from === next && left.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) - 1);
	}
	return out;
}

/**
 * Pure: the tree of a lesson with no prepared plan, from the teacher's plan_init map (record.tree). One tree for the learner:
 * the plan's steps when it has them (what the learner sees), else its nodes, in dependency order. Position comes from the quiz
 * calls (derivePlanStatusesLh): the stay's node is "now", earlier ones "done", the first one after is "next".
 */
export function lessonTreeOfPlan(chatId: string, record: Pick<ChatRecord, "studyflow" | "title" | "messages">, tree: PlanTree): LessonTree {
	const st = derivePlanStatusesLh(tree, record.messages);
	const order = dependencyOrder(tree);
	const nodeOf = new Map(tree.nodes.map((n) => [n.id, n]));
	type Unit = { id: string; title: string; minutes: number; members: string[] };
	const covered = new Set((tree.steps ?? []).flatMap((x) => x.nodes));
	let units: Unit[];
	if (tree.steps?.length) {
		units = tree.steps.map((x, i) => ({ id: `step-${i + 1}`, title: x.title, minutes: x.minutes ?? 0, members: x.nodes.filter((id) => nodeOf.has(id)) }));
		const rest = order.filter((id) => !covered.has(id));
		for (const id of rest) units.push({ id, title: nodeOf.get(id)!.title, minutes: 0, members: [id] });
	} else {
		units = order.map((id) => ({ id, title: nodeOf.get(id)!.title, minutes: 0, members: [id] }));
	}
	let seenNow = false;
	let seenNext = false;
	const nodes: LessonTreeNode[] = units.map((u) => {
		let status: TreeStatus;
		if (u.members.some((m) => st.current === m)) { seenNow = true; status = "now"; }
		else if (u.members.length > 0 && u.members.every((m) => st.visited.has(m))) status = "done";
		else if (!seenNext && (seenNow || st.current === null)) { seenNext = true; status = "next"; }
		else status = "later";
		return { id: u.id, title: u.title, status, minutes: u.minutes, core: true, skills: [], prepared: true };
	});
	const done = nodes.filter((n) => n.status === "done").length;
	const minutesLeft = nodes.filter((n) => n.status !== "done").reduce((n, x) => n + x.minutes, 0);
	const nowNode = nodes.find((n) => n.status === "now");
	return {
		chatId, key: "plan", stage: "full", title: record.title, goal: "", hard: [],
		at: nowNode ? nowNode.id : null,
		openingDone: !lessonTurnState(record.messages).opening,
		nodes, progress: { done, total: nodes.length, minutesLeft },
		...(record.studyflow ? { studyflow: record.studyflow } : {}),
	};
}

/** The lesson tree of a chat, or undefined when it has no lesson plan. Never throws. */
export function getLessonTree(chatId: string, store: Pick<typeof chatStore, "getChat"> = chatStore): LessonTree | undefined {
	try {
		const record = store.getChat(chatId);
		if (!record) return undefined;
		const rb = runbookFor(record);
		if (!rb) return record.tree?.nodes.length ? lessonTreeOfPlan(chatId, record, record.tree) : undefined;
		const state: RunbookState = record.runbook ?? { key: rb.key, version: rb.version, at: rb.steps[0]?.id ?? "", levels: {}, done: [], skipped: [], branches: [], detours: [], stepStartedAt: record.createdAt };
		return lessonTreeOf(chatId, record, rb, state, stepRecords({ chat: chatId }));
	} catch {
		return undefined;
	}
}
