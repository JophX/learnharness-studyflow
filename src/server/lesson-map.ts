/**
 * B04: a lesson's plan map comes from the course plan. The nodes are the module's skills (their ids are the node ids,
 * so every quiz or explain `nodeId` is a skill id), their prerequisites inside the module are the edges. The teacher
 * can still rewrite the map with plan_init when it finds a gap.
 */
import type { ChatStore } from "../core/ports.ts";
import type { Target } from "../store/observe.ts";
import { conceptResolver } from "../store/concepts.ts";
import type { PlanEdge, PlanNode } from "../core/contracts.ts";
import { createTree } from "../core/plan-tree.ts";
import { getPlan } from "../store/folders.ts";
import { syncQuizEvidence, type NodeUnits } from "../store/learner.ts";
import type { Runbook } from "../core/contracts/runbook.ts";
import { initialRunbookState, runbookFor } from "./runbook-context.ts";

type Store = Pick<ChatStore, "getChat" | "saveTree"> & Partial<Pick<ChatStore, "patchChat">>;

/** Gives a lesson chat its skill map, once. False when it has no course, lesson or plan to take one from, or already has a map. */
export function startLessonMap(chatStore: Store, chatId: string): boolean {
	const record = chatStore.getChat(chatId);
	if (!record?.folder || !record.lesson || (record.tree?.nodes.length ?? 0) > 0) return false;
	const plan = getPlan(record.folder);
	const mod = plan?.modules.find((m) => m.id === record.lesson || m.lessons?.some((l) => l.id === record.lesson));
	if (!mod) return false;
	const lesson = mod.lessons?.find((l) => l.id === record.lesson);
	const skills = lesson ? mod.skills.filter((s) => lesson.skills.includes(s.id)) : mod.skills;
	if (!skills.length) return false;
	const ids = new Set(skills.map((s) => s.id));
	const nodes: PlanNode[] = skills.map((s) => ({ id: s.id, title: s.statement }));
	const edges: PlanEdge[] = skills.flatMap((s) => s.requires.filter((r) => ids.has(r)).map((r) => ({ from: r, to: s.id })));
	chatStore.saveTree(chatId, createTree(nodes, edges));
	return true;
}

/** Adds the chat's graded quiz answers to the skills they were about. Returns how many were new. */
export function syncLessonEvidence(chatStore: Pick<ChatStore, "getChat">, chatId: string): number {
	const record = chatStore.getChat(chatId);
	if (!record?.folder) return 0;
	const rb = runbookFor(record);
	return syncQuizEvidence(record.folder, record.messages, rb ? runbookNodeUnits(record.folder, rb) : undefined);
}

/**
 * What a runbook step id stands for in the ledger: the step's skills (a course-plan skill, else a concept of the library) and,
 * when the asked question is one of the step's items, the prerequisites that item probes (a probe answer pairs with an earlier claim, at half weight).
 */
export function runbookNodeUnits(folder: string, rb: Runbook): NodeUnits {
	const plan = getPlan(folder);
	const ids = new Set((plan?.modules ?? []).flatMap((m) => m.skills.map((s) => s.id)));
	const resolve = conceptResolver(folder);
	const unitOf = (name: string, role: Target["role"], weight: number): Target => (ids.has(name) ? { folder, unit: name, role, weight } : { folder: "@concept", unit: resolve(name), role, weight });
	return (nodeId, question) => {
		const step = rb.steps.find((s) => s.id === nodeId);
		if (!step) return undefined;
		const targets = step.skills.map((k, i) => unitOf(k, i === 0 ? "primary" : "required", i === 0 ? 1 : 0.5));
		const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
		const asked = norm(question ?? "");
		const item = asked ? step.check.items.find((i) => norm(i.q) === asked) : undefined;
		for (const p of item?.probes ?? []) if (!targets.some((t) => t.unit === (ids.has(p) ? p : resolve(p)))) targets.push(unitOf(p, "primary", 0.5));
		return targets;
	};
}

/**
 * A lesson with a runbook gets its map from the runbook's steps, built by code (docs/LESSON_ARCHITECTURE.md 4.3): each
 * step is a node whose id is the step id, so every question's nodeId is a step id and the derived statuses keep working.
 * The chat is given its RunbookState here, once. False when the lesson has no usable runbook or already has a map.
 */
export function startLessonMapFromRunbook(chatStore: Store, chatId: string): boolean {
	const record = chatStore.getChat(chatId);
	if (!record || (record.tree?.nodes.length ?? 0) > 0) return false;
	const rb = runbookFor(record);
	if (!rb || !rb.steps.length) return false;
	chatStore.saveTree(chatId, runbookTree(rb));
	if (!record.runbook) chatStore.patchChat?.(chatId, { runbook: initialRunbookState(rb) });
	return true;
}

function runbookTree(rb: Runbook) {
	const nodes: PlanNode[] = rb.steps.map((s) => ({ id: s.id, title: s.title }));
	const edges: PlanEdge[] = rb.steps.slice(1).map((s, i) => ({ from: rb.steps[i]!.id, to: s.id }));
	const steps = rb.steps.map((s) => ({ title: s.title, nodes: [s.id], minutes: Math.min(90, Math.max(5, Math.round(s.minutes))) }));
	return { ...createTree(nodes, edges), steps };
}

/**
 * An urgent plan arrives in a lesson already under way (docs 10.4): the chat takes the runbook's map in place of the one it
 * had, and its state starts with the opening and the steps the conversation already covered marked done, so the teacher
 * carries on from the first step left. False when the chat is gone or already runs a runbook.
 */
export function adoptRunbook(chatStore: Store, chatId: string, rb: Runbook): boolean {
	const record = chatStore.getChat(chatId);
	if (!record || record.runbook || !rb.steps.length) return false;
	const covered = [...new Set((rb.covered ?? []).filter((id) => rb.steps.some((s) => s.id === id)))];
	const open = rb.steps.find((s) => !covered.includes(s.id)) ?? rb.steps[rb.steps.length - 1]!;
	chatStore.saveTree(chatId, runbookTree(rb));
	chatStore.patchChat?.(chatId, { runbook: { ...initialRunbookState(rb), at: open.id, done: ["opening", ...covered], late: { at: open.id } } });
	return true;
}
