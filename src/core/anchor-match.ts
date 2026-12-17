/**
 * D01: the anchor map, pure (UNIFIED_MODEL 1.2, 1.4). An anchor is any dated thing that carries content: a lecture,
 * seminar, lab, exercise session, study block, reading, piece of work (rule 31, `CATCH_UP_KINDS`). Each is tied to its
 * documents (number, date and title words: `matchItemDocs`) and to the units those documents teach (skill-map sources,
 * through the plan's `map` ids). Each unit then gets its next use `T_next`: the earliest upcoming anchor that needs it,
 * directly or through a unit that requires it. What code cannot tie is returned as `leftover` for the background model.
 */
import { CATCH_UP_KINDS, matchItemDocs, type CatchUpItem, type CatchUpKind } from "./catch-up.ts";
import { allSkills, type CoursePlan, type PlanAnchor } from "./contracts/course-plan.ts";
import { daysUntil } from "./study-dates.ts";

export interface AnchorEvent { id: string; kind: CatchUpKind; title: string; date: string }
export interface AnchorDoc { id: string; title: string; fileName?: string; text?: string }
export interface NextUse { date: string; anchor: string }

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day10 = (s: string) => s.slice(0, 10);

/** The kind a StudyFlow item is, from its own kind word, else from its title; `other` when neither says. */
export function kindOfItem(hint: string | undefined, title: string): CatchUpKind {
	const h = (hint ?? "").toLowerCase();
	if ((CATCH_UP_KINDS as readonly string[]).includes(h)) return h as CatchUpKind;
	if (/^(assignment|project|homework|hand-?in|inl[aä]mning|uppgift)$/.test(h)) return "work";
	if (/^(study|study_block)$/.test(h)) return "block";
	const t = title.toLowerCase();
	if (/\b(lab|labb|laboration)\b/.test(t)) return "lab";
	if (/\b(exercises?|övning|ovning|tutorial|problem set)\b/.test(t)) return "exercise";
	if (/\b(seminar|seminarium)\b/.test(t)) return "seminar";
	if (/\b(assignment|project|inl[aä]mning|uppgift|hand-?in)\b/.test(t)) return "work";
	if (/\b(read|reading|chapter|kapitel)\b/.test(t)) return "reading";
	if (/\b(lecture|föreläsning|forelasning)\b/.test(t)) return "lecture";
	return "other";
}

interface CockpitLike {
	flightPlan?: { taskId: string; title: string; kind?: string; daysLeft?: number; isCompleted?: boolean }[];
	openTasks?: { id: string; dueAtMs?: number }[];
}

/** StudyFlow's open tasks as dated items (dated by their due day). Exams are not anchors here: they are `T_exam`. */
export function anchorEventsFromCockpit(state: CockpitLike, now: Date = new Date()): AnchorEvent[] {
	const out: AnchorEvent[] = [];
	const dueAt = new Map((state.openTasks ?? []).map((t) => [t.id, t.dueAtMs]));
	for (const t of state.flightPlan ?? []) {
		if (t.isCompleted || !t.taskId || !t.title) continue;
		const real = dueAt.get(t.taskId);
		const due = real && Number.isFinite(real) ? new Date(real) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.round(Number.isFinite(t.daysLeft) ? (t.daysLeft as number) : 0));
		out.push({ id: t.taskId, kind: kindOfItem(t.kind, t.title), title: t.title, date: isoDay(due) });
	}
	return out;
}

/** Doc id -> the plan skills it teaches: a skill-map node names the document as a source, and a plan skill maps that node (or is it). */
export function docSkillsFromMap(map: { skills: { id: string; sources?: { docId: string }[] }[] } | null, plan: Pick<CoursePlan, "modules">): Map<string, string[]> {
	const out = new Map<string, string[]>();
	if (!map) return out;
	const skills = allSkills(plan);
	for (const node of map.skills) {
		const mine = skills.filter((s) => s.id === node.id || (s.map ?? []).includes(node.id)).map((s) => s.id);
		for (const src of node.sources ?? []) {
			const have = out.get(src.docId) ?? [];
			for (const id of mine) if (!have.includes(id)) have.push(id);
			out.set(src.docId, have);
		}
	}
	return out;
}

export interface MatchInput {
	events: readonly AnchorEvent[];
	docs: readonly AnchorDoc[];
	docSkills: ReadonlyMap<string, readonly string[]>;
	existing: readonly PlanAnchor[];
}

/** Ties every event to its documents and units. An entry already in the plan keeps its unit name and everything it carries, and gains what is found. */
export function matchAnchors(i: MatchInput): { anchors: PlanAnchor[]; leftover: string[] } {
	const anchors: PlanAnchor[] = [];
	const leftover: string[] = [];
	for (const ev of i.events) {
		const old = i.existing.find((l) => l.eventId === ev.id);
		const item: CatchUpItem = { id: ev.id, kind: ev.kind, title: ev.title, date: day10(ev.date) };
		const docs = [...new Set([...(old?.docs ?? []), ...matchItemDocs(i.docs, item).map((d) => d.id)])];
		const skills = [...new Set([...(old?.skills ?? []), ...docs.flatMap((d) => i.docSkills.get(d) ?? [])])];
		anchors.push({ ...old, unit: old?.unit ?? `${ev.kind}-${ev.id}`, eventId: ev.id, kind: ev.kind, title: ev.title, date: day10(ev.date), docs, skills });
		if (!docs.length || !skills.length) leftover.push(ev.id);
	}
	return { anchors, leftover };
}

/** The skills an anchor needs: its own and, through `requires`, everything under them. */
export function neededSkills(plan: Pick<CoursePlan, "modules">, skillIds: readonly string[]): string[] {
	const by = new Map(allSkills(plan).map((s) => [s.id, s]));
	const seen = new Set<string>();
	const stack = [...skillIds];
	while (stack.length) {
		const id = stack.pop()!;
		if (seen.has(id) || !by.has(id)) continue;
		seen.add(id);
		stack.push(...by.get(id)!.requires);
	}
	return [...seen];
}

/** When an anchor's units are needed: its `needBy` (D03) if that is set, else its date. A need-by already past, for an anchor still ahead, means today. */
export function neededOn(a: Pick<PlanAnchor, "date" | "needBy">, now: Date): string | undefined {
	const date = a.date ? day10(a.date) : undefined;
	const by = a.needBy ? day10(a.needBy) : undefined;
	if (by && daysUntil(by, now) >= 0) return by;
	if (!date || daysUntil(date, now) < 0) return undefined;
	return by ? isoDay(now) : date;
}

/** `T_next` per unit: the earliest upcoming anchor that needs it, directly or through a unit that requires it. */
export function nextUse(plan: Pick<CoursePlan, "modules">, anchors: readonly PlanAnchor[], now: Date = new Date()): Map<string, NextUse> {
	const out = new Map<string, NextUse>();
	for (const a of anchors) {
		const when = neededOn(a, now);
		if (!when) continue;
		for (const id of neededSkills(plan, a.skills)) {
			const have = out.get(id);
			if (!have || when < have.date) out.set(id, { date: when, anchor: a.unit });
		}
	}
	return out;
}
