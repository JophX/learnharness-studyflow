/**
 * D03: need-by from assignments (DESIGN 5.7, UNIFIED_MODEL 1.4). The units a piece of work needs are needed from the
 * work's first block placed by StudyFlow, else its opening date; that date feeds `T_next` (anchor-match.ts) and the
 * agenda's must-haves. When the calendar forces an early start, code picks one move, in this order:
 *   1. the needed modules move earlier in the teaching order, if the exam blocks before the start have room; else
 *      they get a due date (StudyFlow books them as a task before the start), if free time before the start has room;
 *   2. the work starts later (a StudyFlow constraint), if it has the slack;
 *   3. a "just enough" lesson: that is simply the agenda for the work anchor (about 40 minutes of the first part).
 * Moves 1 (due) and 2 are sent to StudyFlow; the rest stay inside the app. Pure.
 */
import { neededSkills, type NextUse } from "./anchor-match.ts";
import type { CoursePlan, PlanAnchor, Skill } from "./contracts/course-plan.ts";
import { REF_MAX, type SyncCreate } from "./contracts/studyflow-sync.ts";
import { daysUntil } from "./study-dates.ts";

/** DESIGN 5.7 move 3: only the skills the first part needs, about this long. */
export const JUST_ENOUGH_MIN = 40;

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (iso: string, n: number) => {
	const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
	return isoDay(new Date(y!, m! - 1, d! + n));
};
const day10 = (s: string) => s.slice(0, 10);
const hoursOf = (min: number) => Math.max(0.25, Math.round((min / 60) * 4) / 4);

/** When the work's units are needed: its first block placed by StudyFlow, else its opening date. Neither: not forced, so its own date applies. */
export function withNeedBy(work: PlanAnchor, w: { firstBlock?: string; opens?: string }): PlanAnchor {
	const by = w.firstBlock || w.opens;
	const { needBy: _old, ...rest } = work;
	return by ? { ...rest, needBy: day10(by) } : rest;
}

/** Module id -> the earliest `T_next` among its skills: the teaching order respects it (earliest first, within prerequisites). */
export function moduleNeedBy(plan: Pick<CoursePlan, "modules">, next: ReadonlyMap<string, NextUse>): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of plan.modules) {
		const dates = m.skills.map((s) => next.get(s.id)?.date).filter((d): d is string => !!d).sort();
		if (dates[0]) out.set(m.id, dates[0]);
	}
	return out;
}

/** The agenda's must-haves (UNIFIED_MODEL 3.4, step 1): units needed before this course's next session, today or later, and not already held. */
export function mustHaves(next: ReadonlyMap<string, NextUse>, nextSession: string, now: Date, held: ReadonlySet<string> = new Set()): string[] {
	const out: string[] = [];
	for (const [unit, n] of next) if (n.date < day10(nextSession) && daysUntil(n.date, now) >= 0 && !held.has(unit)) out.push(unit);
	return out;
}

/** Time StudyFlow could give the app on a date: `exam` marks time inside exam-preparation blocks, which the teaching order can use. */
export interface Room { date: string; minutes: number; exam: boolean }

export type NeedByMove =
	| { move: "ready" }
	| { move: "reorder"; modules: string[]; minutes: number }
	| { move: "due"; modules: { id: string; minutes: number }[]; due: string; minutes: number }
	| { move: "start-later"; notBefore: string; delayDays: number; modules: string[]; minutes: number }
	| { move: "just-enough"; skills: string[]; minutes: number };

export interface MoveInput {
	plan: Pick<CoursePlan, "modules">;
	work: PlanAnchor;
	/** Units already held (Can at least 0.6). */
	held: ReadonlySet<string>;
	now: Date;
	/** Days the work could start later and still be done by its due date (StudyFlow knows its remaining hours). */
	slackDays: number;
	room: readonly Room[];
}

/** The needed skills in prerequisite order, with their module. */
function inOrder(plan: Pick<CoursePlan, "modules">, ids: readonly string[]): (Skill & { module: string; moduleTitle: string })[] {
	const wanted = new Set(ids);
	const by = new Map(plan.modules.flatMap((m) => m.skills.map((s) => [s.id, { ...s, module: m.id, moduleTitle: m.title }] as const)));
	const out: (Skill & { module: string; moduleTitle: string })[] = [];
	const done = new Set<string>();
	const visit = (id: string) => {
		if (done.has(id) || !wanted.has(id) || !by.has(id)) return;
		done.add(id);
		for (const r of by.get(id)!.requires) visit(r);
		out.push(by.get(id)!);
	};
	for (const id of ids) visit(id);
	return out;
}

/** The move for one piece of work whose first block is forcing an early start. */
export function chooseMove(i: MoveInput): NeedByMove {
	const start = i.work.needBy ? day10(i.work.needBy) : undefined;
	if (!start) return { move: "ready" };
	const missing = inOrder(i.plan, neededSkills(i.plan, i.work.skills).filter((id) => !i.held.has(id)));
	const minutes = missing.reduce((a, s) => a + s.plannedMin, 0);
	if (!missing.length) return { move: "ready" };

	const before = i.room.filter((r) => daysUntil(r.date, i.now) >= 0 && day10(r.date) < start);
	const examRoom = before.filter((r) => r.exam).reduce((a, r) => a + r.minutes, 0);
	const anyRoom = before.reduce((a, r) => a + r.minutes, 0);
	const mods: { id: string; minutes: number }[] = [];
	for (const s of missing) {
		const m = mods.find((x) => x.id === s.module);
		if (m) m.minutes += s.plannedMin;
		else mods.push({ id: s.module, minutes: s.plannedMin });
	}
	if (examRoom >= minutes) return { move: "reorder", modules: mods.map((m) => m.id), minutes };
	if (anyRoom >= minutes) return { move: "due", modules: mods, due: start, minutes };

	let acc = 0;
	for (const r of [...i.room].filter((r) => day10(r.date) >= start).sort((a, b) => a.date.localeCompare(b.date))) {
		acc += r.minutes;
		if (acc >= minutes) {
			const notBefore = addDays(r.date, 1);
			const delayDays = Math.round((Date.UTC(...ymd(notBefore)) - Date.UTC(...ymd(start))) / 86_400_000);
			if (delayDays <= i.slackDays) return { move: "start-later", notBefore, delayDays, modules: mods.map((m) => m.id), minutes };
			break;
		}
	}
	const first: string[] = [];
	let used = 0;
	for (const s of missing) {
		if (used + s.plannedMin > JUST_ENOUGH_MIN) break;
		first.push(s.id);
		used += s.plannedMin;
	}
	return { move: "just-enough", skills: first, minutes: used };
}
const ymd = (iso: string): [number, number, number] => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return [y!, m! - 1, d!]; };

export interface NeedBySync {
	create: SyncCreate[];
	/** Not in `harness_sync` yet: a not-before on an existing StudyFlow item (see the D03 report). */
	constraints: { eventId: string; notBefore: string; why: string }[];
}

/** What goes to StudyFlow for a move: a due-dated task per needed module, or a not-before on the work. The other moves stay in the app. */
export function needBySync(folder: string, plan: Pick<CoursePlan, "modules">, work: PlanAnchor, move: NeedByMove): NeedBySync {
	const out: NeedBySync = { create: [], constraints: [] };
	if (move.move === "due") {
		for (const m of move.modules) {
			const title = plan.modules.find((x) => x.id === m.id)?.title ?? m.id;
			out.create.push({ ref: `hx:${folder}:need:${work.unit}:${m.id}`.slice(0, REF_MAX), name: `Prepare for ${work.title}: ${title}`, kind: "task", hours: hoursOf(m.minutes), due: move.due });
		}
	} else if (move.move === "start-later" && work.eventId) {
		const titles = move.modules.map((id) => plan.modules.find((x) => x.id === id)?.title ?? id);
		out.constraints.push({ eventId: work.eventId, notBefore: move.notBefore, why: `${work.title} needs ${move.minutes} min of ${titles.join(", ")} first, and there is no free time for it before ${work.needBy}.` });
	}
	return out;
}
