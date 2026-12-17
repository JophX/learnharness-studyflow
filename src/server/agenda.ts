/**
 * U06: the IO side of the agenda (UNIFIED_MODEL 3.4-3.8). Each turn this gathers what the selector needs from the
 * stores (unit states, plans, the course anchors, the last session per course, ts-fsrs's next stabilities), builds
 * the agenda with src/core/agenda.ts, logs it, and formats the part the context pack carries. Only folders with a
 * saved v2 plan have an agenda; a v1 folder keeps the old behaviour. Nothing here decides what to teach.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { buildAgenda, type Agenda, type AgendaInput, type Anchor } from "../core/agenda.ts";
import { relationOf } from "../core/anchor-relations.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { CoursePlan, PlanAnchor, Skill } from "../core/contracts/course-plan.ts";
import { pprNeighbors } from "../core/context-pack.ts";
import { isGraded } from "../core/graded-work.ts";
import { unitState, type UnitRecord } from "../core/unit-state.ts";
import type { Bond, Bundle, Horizon, SelCourse, SelUnit } from "../core/selector.ts";
import { conceptName, type ConceptSession } from "../store/concepts.ts";
import { listFolders } from "../store/folders.ts";
import { latestLessonReport } from "../store/learner.ts";
import { learnerModel, type LearnerModel } from "./learner-model.ts";
import { readPlanFile } from "../store/plans.ts";
import { nextStabilities } from "../store/unit-memory.ts";
import { relationInputs, studyflowFacts } from "./anchor-attendance.ts";
import { studyflowToday } from "./studyflow.ts";

const DAY = 86_400_000;
const DEFAULT_MINUTES = 45;
const BKT_PRIOR = 0.15;
const LOG = () => path.join(PATHS.data, "learner", "agenda-log.jsonl");
const MAX_MOVE_LINES = 10;
const MAX_LEFTOVER_LINES = 6;

export type AgendaRecord = Pick<ChatRecord, "folder" | "studyflow" | "catchUp" | "lesson" | "purpose" | "kind" | "planner" | "title"> & { id?: string };
export interface AgendaSessions { chatId?: string; sessions: readonly (ConceptSession & { messageCount?: number })[] }
export interface AgendaView {
	agenda: Agenda;
	/** The pack part: the frame line, the moves with reasons, the leftover. */
	text: string;
	/** The lesson page header: the frame line and the time plan. */
	frame: string;
	plan: string;
	/** The open misconceptions of the unit ledger on this course, for the pack. */
	issues: { text: string; unit: string; at?: string }[];
	graded: boolean;
}

const day10 = (iso: string) => iso.slice(0, 10);
const keyOf = (folder: string, id: string) => `${folder}:${id}`;

/** The folders with a saved v2 plan. */
function plans(): { slug: string; plan: CoursePlan }[] {
	return listFolders().flatMap((f) => { const plan = readPlanFile(f.slug); return plan ? [{ slug: f.slug, plan }] : []; });
}

/** The plan anchor a catch-up item stands for: by event id, else by title. */
export function anchorEntry(plan: CoursePlan, item: { id: string; title: string }): PlanAnchor | undefined {
	return plan.lectures.find((a) => a.eventId === item.id || a.unit === item.id) ?? plan.lectures.find((a) => conceptName(a.title) === conceptName(item.title));
}

/** Is this session about graded work (D04)? Then the tutor never writes the answer. */
export function sessionGraded(record: Pick<AgendaRecord, "folder" | "catchUp">): boolean {
	const item = record.catchUp?.item ?? (record.catchUp as { lecture?: { id: string; title: string } } | undefined)?.lecture;
	if (!record.folder || !item) return false;
	const plan = readPlanFile(record.folder);
	const entry = plan ? anchorEntry(plan, item) : undefined;
	const kind = (item as { kind?: PlanAnchor["kind"] }).kind ?? entry?.kind;
	return isGraded({ ...(kind ? { kind } : {}), ...(entry?.graded !== undefined ? { graded: entry.graded } : {}) });
}

/**
 * The selector's units of a course, from the learner model: p from judged answers only (the best of this unit and what another course,
 * the check or a pass showed of the same idea), the unit's own judged rows for depth and issues, and its memory card. A unit shown
 * elsewhere counts as evidence, so it is not probed as "no evidence yet"; a claim never counts.
 */
function unitsOf(slug: string, plan: CoursePlan, now: Date, lastSessionIds: ReadonlyMap<string, string[]>, model: LearnerModel): { units: SelUnit[]; courses: SelCourse[] } {
	const units: SelUnit[] = [];
	const dependents = new Map<string, string[]>();
	// Rule 45: the exam date is StudyFlow's (the folder holds it), never the plan's own guess.
	const exam = listFolders().find((f) => f.slug === slug)?.examDate;
	const anchors = plan.lectures.filter((a) => a.date && Date.parse(a.date) >= now.getTime() - DAY && a.skills.length);
	const horizonsOf = (id: string, examWeight: number): Horizon[] => [
		...(exam ? [{ at: exam, w: examWeight, kind: "exam" as const }] : []),
		...anchors.filter((a) => a.skills.includes(id)).map((a) => ({ at: a.needBy ?? a.date!, w: 1 / a.skills.length, kind: "anchor" as const })),
	];
	plan.modules.forEach((m, mi) => {
		for (const s of m.skills) for (const r of s.requires) (dependents.get(r) ?? dependents.set(r, []).get(r)!).push(s.id);
		for (const s of m.skills) {
			const rec = model.record(slug, s.id);
			const k = model.unit(slug, s.id);
			const record: UnitRecord = { unit: s.id, p: k.shown?.p ?? BKT_PRIOR, state: k.shown?.mastered ? "mastered" : k.shown ? "learning" : "unknown", lastAt: k.shown?.lastAt ?? rec?.lastAt ?? new Date(0).toISOString(), evidence: rec?.evidence ?? [], ...(rec?.mem ? { mem: rec.mem } : {}) };
			const stab = nextStabilities(rec?.mem, now);
			units.push({
				...unitState(record, plan, now),
				evidenceCount: k.shown?.answers ?? 0,
				key: keyOf(slug, s.id), name: s.statement.replace(/^can\s+/i, ""), course: slug, module: m.id, moduleIndex: mi,
				requires: s.requires.map((r) => keyOf(slug, r)), plannedMin: s.plannedMin,
				horizons: horizonsOf(s.id, s.examWeight), sGood: stab.sGood, sAgain: stab.sAgain,
				links: [], hasWayIn: Boolean(m.brief?.wayIn?.trim()),
			});
		}
	});
	const byKey = new Map(units.map((u) => [u.key, u]));
	for (const u of units) {
		const down = (dependents.get(u.key.slice(slug.length + 1)) ?? []).map((d) => keyOf(slug, d));
		u.links = [...new Set([...u.requires, ...down])].filter((k) => byKey.has(k));
	}
	const course: SelCourse = {
		slug, ...(exam ? { examDate: exam } : {}), cpi: 1,
		anchors: anchors.map((a) => ({ date: a.date!, units: a.skills.map((id) => keyOf(slug, id)) })),
		lastSession: (lastSessionIds.get(slug) ?? []).map((id) => keyOf(slug, id)).filter((k) => byKey.has(k)),
	};
	return { units, courses: [course] };
}

/** The skills a lesson report names, as plan skill ids (it may name ids or statements). */
function reportSkills(slug: string, plan: CoursePlan): string[] {
	const report = latestLessonReport(slug);
	if (!report) return [];
	const all = plan.modules.flatMap((m) => m.skills);
	return report.skills.flatMap((r) => { const s = all.find((x: Skill) => x.id === r.skill || conceptName(x.statement) === conceptName(r.skill)); return s ? [s.id] : []; });
}

/** The last agenda logged for a chat: its first trace line is the current move for the selector's hysteresis. */
function previousMove(chatId: string | undefined): { move: string; priority: number } | undefined {
	if (!chatId) return undefined;
	try {
		const fd = fs.openSync(LOG(), "r");
		try {
			const size = fs.fstatSync(fd).size;
			const len = Math.min(size, 65_536);
			const buf = Buffer.alloc(len);
			fs.readSync(fd, buf, 0, len, size - len);
			const lines = buf.toString("utf8").split("\n").filter(Boolean).reverse();
			for (const l of lines) {
				try { const row = JSON.parse(l) as { chatId?: string; current?: { move: string; priority: number } }; if (row.chatId === chatId) return row.current; } catch { /* a cut line at the tail's start */ }
			}
		} finally { fs.closeSync(fd); }
	} catch { /* no log yet */ }
	return undefined;
}

const names = (keys: readonly string[], label: (k: string) => string) => (keys.length > 3 ? `${keys.slice(0, 3).map(label).join(", ")} and ${keys.length - 3} more` : keys.map(label).join(", "));

export function formatAgenda(agenda: Agenda, label: (key: string) => string): string {
	const lines = [`Agenda for this session (${agenda.minutes} min). Frame: ${agenda.frame.thread}. ${agenda.frame.why}`.trim()];
	// The probe moves below are what to find out, folded into the activities once the learner is engaged: never an opening quiz (10 Nov).
	if (agenda.opening) lines.push(`Opening (${agenda.opening.kind === "first-contact" ? "first contact: memory first, then a hook they can see or try; the checks below come once they are engaged, inside the activities" : "re-entry: back into the story from last time, one light warm-up once they are in it"}).`);
	agenda.moves.slice(0, MAX_MOVE_LINES).forEach((m, i) => lines.push(`${i + 1}. ${m.kind} ${names(m.units, label)}: ${m.method}, ${m.minutes} min. ${m.why}`));
	if (agenda.moves.length > MAX_MOVE_LINES) lines.push(`(${agenda.moves.length - MAX_MOVE_LINES} more moves if time allows)`);
	if (agenda.leftover.length) {
		lines.push("Still to do (ranked by importance; not in these minutes):");
		for (const l of agenda.leftover.slice(0, MAX_LEFTOVER_LINES)) lines.push(`- ${l.topic} (${l.minutes} min, importance ${l.rank}${l.needBy ? `, needed by ${l.needBy}` : ""})`);
	}
	return lines.join("\n");
}

/** The agenda for a session, or undefined: no folder, no v2 plan, or a session that is not for studying. */
export async function agendaFor(record: AgendaRecord, ctx: AgendaSessions & { now?: Date; log?: boolean }): Promise<AgendaView | undefined> {
	if (!record.folder || record.planner || record.kind === "practice" || record.purpose === "ask") return undefined;
	const now = ctx.now ?? new Date();
	const all = plans();
	const mine = all.find((p) => p.slug === record.folder);
	if (!mine) return undefined;

	const lastSession = new Map(all.map((p) => [p.slug, reportSkills(p.slug, p.plan)]));
	const model = learnerModel({ sessions: ctx.sessions, now });
	const gathered = all.map((p) => unitsOf(p.slug, p.plan, now, lastSession, model));
	const units = gathered.flatMap((g) => g.units);
	const courses = gathered.flatMap((g) => g.courses);

	// The anchor the session is about: a catch-up's item, resolved against the plan's anchor map.
	let anchor: Anchor | undefined;
	let graded = false;
	const item = record.catchUp?.item ?? (record.catchUp as { lecture?: { id: string; title: string; date: string } } | undefined)?.lecture;
	if (item) {
		const entry = anchorEntry(mine.plan, item);
		const kind = (item as { kind?: PlanAnchor["kind"] }).kind ?? entry?.kind ?? "lecture";
		const date = (item as { date?: string }).date ?? entry?.date ?? "";
		const unit = entry?.unit ?? item.id;
		// Attendance and lecture mode come from StudyFlow when it answers; the app's own tap is the fallback.
		const code = listFolders().find((f) => f.slug === mine.slug)?.studyflowCode;
		const facts = code ? await studyflowFacts(code) : null;
		const rel = relationOf({ unit, kind, title: item.title, ...(date ? { date } : {}) }, now, relationInputs(mine.slug, { unit, ...(entry?.eventId ? { eventId: entry.eventId } : {}), ...(date ? { date } : {}) }, facts, now));
		graded = isGraded({ kind, ...(entry?.graded !== undefined ? { graded: entry.graded } : {}) });
		const nextAnchor = mine.plan.lectures.filter((a) => a.date && a.date > date && a.skills.length).sort((a, b) => a.date!.localeCompare(b.date!))[0];
		anchor = {
			kind, course: mine.slug, id: item.id, date, relation: rel.relation,
			units: (entry?.skills ?? []).map((id) => keyOf(mine.slug, id)),
			...(nextAnchor ? { next: { date: nextAnchor.date!, units: nextAnchor.skills.map((id) => keyOf(mine.slug, id)) } } : {}),
			...(graded ? { graded: true } : {}),
		};
	}

	// Minutes: the catch-up's, else what is left of the StudyFlow block, else a default.
	let minutes = record.catchUp?.minutes ?? DEFAULT_MINUTES;
	if (!record.catchUp && record.studyflow?.blockId) {
		try {
			const today = await studyflowToday(false, now);
			const end = today.ok ? today.blocks.find((b) => b.id === record.studyflow!.blockId)?.endMs : undefined;
			if (end && end > now.getTime()) minutes = Math.max(5, Math.round((end - now.getTime()) / 60_000));
		} catch { /* StudyFlow offline: the default */ }
	}

	const earlier = ctx.sessions.filter((s) => s.folder === record.folder && s.id !== ctx.chatId && !s.planner && (s.messageCount ?? 99) > 2).length;
	const byKey = new Map(units.map((u) => [u.key, u]));

	// Bonds: units a personalized PageRank over the prerequisite graph finds near the session's, with evidence on both ends.
	const adj = new Map<string, Map<string, number>>();
	for (const u of units) { adj.set(u.key, adj.get(u.key) ?? new Map()); for (const l of u.links) (adj.get(u.key)!).set(l, 1); }
	const seeds = [...new Set([...(anchor?.units ?? []), ...(courses.find((c) => c.slug === mine.slug)?.lastSession ?? [])])].filter((k) => adj.has(k));
	const seeded = seeds.filter((k) => (byKey.get(k)?.evidenceCount ?? 0) > 0);
	const bonds: Bond[] = [];
	if (seeded.length) {
		const best = seeded.reduce((a, b) => (byKey.get(b)!.evidenceCount > byKey.get(a)!.evidenceCount ? b : a));
		const ranked = [...pprNeighbors(adj, seeds)].filter(([k, s]) => s > 0 && !seeds.includes(k) && (byKey.get(k)?.evidenceCount ?? 0) > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3);
		for (const [k] of ranked) bonds.push({ a: best, b: k });
	}
	const bundles = (pick: (m: CoursePlan["modules"][number], slug: string) => Bundle[]) => all.flatMap((p) => p.plan.modules.flatMap((m) => pick(m, p.slug))).map((b) => ({ ...b, units: b.units.filter((k) => byKey.has(k)) })).filter((b) => b.units.length);
	const practice = bundles((m, slug) => m.supports.map((s) => ({ id: `${slug}:${m.id}:${s.assignment}`, units: s.skills.map((id) => keyOf(slug, id)), minutes: 20 })));
	const expeditions = bundles((m, slug) => (m.brief?.experiences ?? []).map((e) => ({ id: `${slug}:${e.id}`, units: e.skills.map((id) => keyOf(slug, id)), minutes: e.timeboxMin })));

	const current = previousMove(ctx.chatId);
	const input: AgendaInput = {
		now, units, courses, person: { methodFit: {} }, bonds, practice, expeditions,
		...(current ? { current } : {}),
		minutes, channel: "screen", entry: "study", earlierSessions: earlier, courseHasFrame: earlier > 0,
		assessed: false,
		...(anchor ? { anchor } : {}),
	};
	const agenda = buildAgenda(input);
	const label = (k: string) => byKey.get(k)?.name ?? k;
	const text = formatAgenda(agenda, label);
	const frame = `${agenda.frame.thread}${agenda.frame.why ? `. ${agenda.frame.why}` : ""}`;
	const plan = agenda.moves.slice(0, 6).map((m) => `${m.minutes} min ${m.kind}`).join(" · ");
	const issues = mine.plan.modules.flatMap((m) => m.skills).flatMap((sk) => model.unit(mine.slug, sk.id).issues.map((i) => ({ text: i.text, unit: label(keyOf(mine.slug, sk.id)), at: i.at })));

	if (ctx.log !== false) {
		try {
			fs.mkdirSync(path.dirname(LOG()), { recursive: true });
			const top = agenda.trace[0];
			fs.appendFileSync(LOG(), JSON.stringify({
				at: now.toISOString(), chatId: ctx.chatId, folder: mine.slug, minutes, frame: agenda.frame,
				moves: agenda.moves.map((m) => ({ kind: m.kind, units: m.units, method: m.method, minutes: m.minutes, why: m.why })),
				leftover: agenda.leftover.length, residual: agenda.residual, ...(top ? { current: top } : {}), trace: agenda.trace.slice(0, 8),
			}) + "\n");
		} catch { /* the log is a record, never a reason to fail a turn */ }
	}
	return { agenda, text, frame, plan, issues, graded };
}
