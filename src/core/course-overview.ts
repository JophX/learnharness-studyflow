/**
 * The course page as one overview (user, 13 Nov: "How about the course plan is there available instead of the
 * files?"): the plan to the exam, one line per module, the runway from the plan's start to the exam, and what is left to pass
 * (StudyFlow's parts and deadlines in one list). Pure: the server hands in the plan and what is known, the page hands in
 * StudyFlow's work and the clock. Nothing here is MB's: every word comes from the plan or from StudyFlow.
 */
import type { CoursePlan, Module } from "./contracts/course-plan.ts";
import { englishEventTitle } from "./event-title.ts";
import { fmtHours } from "./when.ts";

/* ------------------------------------------------------------------ the plan (server side) */

export type StepState = "done" | "running" | "todo" | "failed";
/** The setup before a plan exists, in three steps the learner can follow: read the course, find what they hold, write the plan. */
export interface SetupSteps { read: StepState; check: StepState; write: StepState }

export interface OverviewModule {
	id: string;
	/** The module's name, before a colon in its title ("Where the robot is"). */
	name: string;
	/** What it covers, after the colon ("pose, frames and rotations"). */
	sub?: string;
	/** Its target date, YYYY-MM-DD. */
	due?: string;
	minutes: number;
	/** One mark per part (skill), in order: true when the learner already holds it. */
	known: boolean[];
	/** Carries a big share of the exam's points. */
	big: boolean;
	status: "done" | "doing" | "todo";
	/** The lesson to open for it (its first lesson not done). */
	lesson?: string;
}

export interface CoursePlanOverview {
	/** "confirm": written and waiting for the learner's yes; "live": the course's plan. */
	stage: "confirm" | "live";
	/** The day the plan starts (YYYY-MM-DD): the left end of the runway. */
	start: string;
	modules: OverviewModule[];
	/** The module the learner is on (live) or starts with (confirm). */
	current?: string;
	/** The mock exams' days, YYYY-MM-DD. */
	mocks: string[];
	minutes: number;
	/** How it was fitted: from the course check, or made without one. */
	fit?: "check" | "none";
	/** Names of the modules where the learner already holds something. */
	knownIn: string[];
	/** The yes can be given (StudyFlow's dry run passed). */
	canKeep?: boolean;
}

export interface CourseOverview { plan?: CoursePlanOverview; steps?: SetupSteps }

/** "Where the robot is: pose, frames and rotations" -> name and what it covers. A title with no colon is all name. */
export function splitTitle(title: string): { name: string; sub?: string } {
	const m = /^(.{3,}?):\s+(\S.*)$/.exec(title.trim());
	return m ? { name: m[1]!.trim(), sub: m[2]!.trim() } : { name: title.trim() };
}

/** A day (YYYY-MM-DD, local) from an ISO time or a day; undefined when it is neither. */
export function dayOf(v: string | undefined): string | undefined {
	if (!v) return undefined;
	if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
	const t = Date.parse(v);
	if (!Number.isFinite(t)) return undefined;
	const d = new Date(t);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A module's share of the exam is "big" when it is at least half again the average module's share (and some share at all). */
const BIG_FACTOR = 1.5;

export interface PlanOverviewInput {
	plan: Pick<CoursePlan, "modules" | "mocks" | "fit" | "revisions">;
	stage: CoursePlanOverview["stage"];
	/** Skill ids the learner holds (the check's held skills, and skills shown since). */
	known: ReadonlySet<string>;
	/** A lesson's progress by id. */
	lessonStatus: (id: string) => "todo" | "doing" | "done" | undefined;
	/** When the plan was made (an ISO time); the runway starts there. */
	madeAt?: string;
	canKeep?: boolean;
}

export function planOverview(input: PlanOverviewInput): CoursePlanOverview {
	const { plan, stage, known } = input;
	const weight = (m: Module) => m.skills.reduce((a, s) => a + (Number.isFinite(s.examWeight) ? s.examWeight : 0), 0);
	const mean = plan.modules.length ? plan.modules.reduce((a, m) => a + weight(m), 0) / plan.modules.length : 0;
	const modules: OverviewModule[] = plan.modules.map((m) => {
		const lessons = m.lessons?.length ? m.lessons.map((l) => l.id) : [m.id];
		const states = lessons.map((id) => input.lessonStatus(id) ?? "todo");
		const status: OverviewModule["status"] = stage === "confirm" ? "todo" : states.every((s) => s === "done") ? "done" : states.some((s) => s !== "todo") ? "doing" : "todo";
		const open = lessons.find((_, i) => states[i] !== "done") ?? lessons[0];
		const { name, sub } = splitTitle(m.title);
		const due = dayOf(m.targetDate ?? m.needBy);
		return {
			id: m.id, name, ...(sub ? { sub } : {}), ...(due ? { due } : {}),
			minutes: m.skills.reduce((a, s) => a + (s.plannedMin || 0), 0),
			known: m.skills.map((s) => known.has(s.id)),
			big: mean > 0 && weight(m) > 0 && weight(m) >= BIG_FACTOR * mean,
			status,
			...(open ? { lesson: open } : {}),
		};
	});
	const startAt = stage === "confirm" && plan.fit?.start ? modules.find((m) => m.id === plan.fit!.start) : undefined;
	const current = stage === "confirm" ? (startAt ?? modules.find((m) => m.known.some((k) => !k)) ?? modules[0])?.id : modules.find((m) => m.status !== "done")?.id;
	const mocks = (plan.mocks as { date?: string; targetDate?: string }[]).map((m) => dayOf(m.date ?? m.targetDate)).filter((d): d is string => Boolean(d)).sort();
	const start = dayOf(plan.revisions.find((r) => r.at)?.at ?? plan.fit?.at ?? input.madeAt) ?? modules.find((m) => m.due)?.due ?? "";
	return {
		stage, start, modules,
		...(current ? { current } : {}),
		mocks,
		minutes: modules.reduce((a, m) => a + m.minutes, 0),
		...(plan.fit ? { fit: plan.fit.by } : {}),
		knownIn: modules.filter((m) => m.known.some(Boolean)).map((m) => m.name),
		...(input.canKeep !== undefined ? { canKeep: input.canKeep } : {}),
	};
}

/** The setup's stages as the three steps. A stage that was skipped counts as done. */
export function setupSteps(stages: Partial<Record<string, { status: string }>> | undefined): SetupSteps {
	const of = (names: string[]): StepState => {
		const s = names.map((n) => stages?.[n]?.status ?? "pending");
		if (s.some((x) => x === "failed")) return "failed";
		if (s.some((x) => x === "running")) return "running";
		if (s.every((x) => x === "done" || x === "skipped")) return "done";
		return "todo";
	};
	return { read: of(["roles", "exams", "skills", "tags", "blueprint"]), check: of(["probe"]), write: of(["plan", "preview"]) };
}

/* ------------------------------------------------------------------ what is left to pass (page side) */

export interface PassWork { title: string; dueAtMs?: number; remainingHours?: number; kind?: string }
export interface PassInput {
	passed: readonly string[];
	unpassed: readonly string[];
	/** The unpassed parts that are exams. */
	exams?: readonly string[];
	/** StudyFlow's open work of this course (an exam already sat left out). */
	work: readonly PassWork[];
	/** The sitting aimed at (ms). */
	examAtMs?: number;
	now: number;
	/** The title of the work the page leads with: its row is the one marked. */
	leading?: string;
}
export interface PassRow {
	key: string;
	title: string;
	sub?: string;
	/** Day of the deadline (ms); absent: no date known. */
	at?: number;
	/** "part": a part of the course to pass; "deadline": dated work that is not a part (a presentation). */
	kind: "part" | "deadline";
	passed: boolean;
	exam: boolean;
	hot: boolean;
}

const norm = (s: string) => englishEventTitle(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** "Assignment 2- Scientific papers (10p)" -> "Assignment 2" and "Scientific papers, 10 p". */
export function partName(raw: string): { title: string; sub?: string } {
	let t = englishEventTitle(raw).trim();
	let points: string | undefined;
	const p = /\s*\(?\s*(\d+(?:[.,]\d+)?)\s*(?:p|hp|points?)\s*\)?\s*$/i.exec(t);
	if (p && p.index > 0) { points = `${p[1]} p`; t = t.slice(0, p.index).trim(); }
	const m = /^(.+?)\s*(?:[-–:]\s+|\s[-–]\s*)(\S.*)$/.exec(t);
	const title = (m ? m[1]! : t).trim();
	const rest = m ? m[2]!.trim() : "";
	const sub = [rest, points].filter(Boolean).join(", ");
	return { title, ...(sub ? { sub } : {}) };
}

/** The parts to pass and the dated work, one list: each part takes the date of its task, an exam the sitting's; work that is no part is listed as a deadline. */
export function passRows(input: PassInput): PassRow[] {
	const used = new Set<number>();
	const examDay = input.examAtMs !== undefined ? startOfDay(input.examAtMs) : undefined;
	const matchTask = (part: string, exam: boolean): number => {
		const p = norm(part);
		let i = input.work.findIndex((w, j) => !used.has(j) && (norm(w.title) === p || norm(w.title).startsWith(`${p} `) || p.startsWith(`${norm(w.title)} `)));
		if (i < 0 && exam) i = input.work.findIndex((w, j) => !used.has(j) && (w.kind === "exam" || (examDay !== undefined && w.dueAtMs !== undefined && startOfDay(w.dueAtMs) === examDay)));
		return i;
	};
	const isLeading = (title: string) => Boolean(input.leading) && ` ${norm(input.leading!)} `.includes(` ${norm(partName(title).title)} `);
	const rows: PassRow[] = [];
	const add = (raw: string, passed: boolean) => {
		const exam = (input.exams ?? []).includes(raw);
		const i = passed ? -1 : matchTask(raw, exam);
		if (i >= 0) used.add(i);
		const w = i >= 0 ? input.work[i] : undefined;
		const at = w?.dueAtMs ?? (exam ? input.examAtMs : undefined);
		const { title, sub } = partName(raw);
		const hours = fmtHours(w?.remainingHours);
		rows.push({
			key: `part:${raw}`, title, ...(sub ? { sub } : hours ? { sub: `${cap(hours)} of work` } : {}),
			...(at !== undefined ? { at } : {}), kind: "part", passed, exam,
			hot: !passed && Boolean(w) && isLeading(w!.title),
		});
	};
	for (const p of input.unpassed) add(p, false);
	for (const p of input.passed) add(p, true);
	// Dated work that no part holds (a presentation): a deadline of its own. A sub-task of a listed part is that part's, not a new row.
	const parts = rows.map((r) => norm(r.title));
	input.work.forEach((w, j) => {
		if (used.has(j) || w.dueAtMs === undefined) return;
		const n = norm(w.title);
		if (parts.some((p) => n.startsWith(`${p} `))) return;
		if (examDay !== undefined && startOfDay(w.dueAtMs) === examDay && rows.some((r) => r.exam)) return;
		const { title, sub } = partName(w.title);
		const hours = fmtHours(w.remainingHours);
		rows.push({ key: `work:${w.title}`, title, ...(sub ? { sub } : hours ? { sub: `${cap(hours)} of work` } : {}), at: w.dueAtMs, kind: "deadline", passed: false, exam: false, hot: isLeading(w.title) });
	});
	// Only one row is marked: the thing to do now.
	let marked = false;
	for (const r of rows) { if (r.hot && marked) r.hot = false; if (r.hot) marked = true; }
	return rows.sort((a, b) => Number(b.passed) - Number(a.passed) || (a.at ?? Infinity) - (b.at ?? Infinity));
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------------------------------------------ the runway (page side) */

const DAY_MS = 86_400_000;
const msOf = (day: string) => { const [y, m, d] = day.split("-").map(Number) as [number, number, number]; return new Date(y, m - 1, d).getTime(); };
const days = (a: string, b: string) => Math.round((msOf(b) - msOf(a)) / DAY_MS);

export interface RunwaySegment { key: string; from: number; to: number; label?: string; state: "done" | "cur" | "todo" | "revise" | "ghost" }
export interface RunwayPin { key: string; at: number; title: string; sub: string; past: boolean; hot: boolean }
export interface RunwayModel { segments: RunwaySegment[]; pins: RunwayPin[]; today: number }

/** Pins closer than this (share of the track) share one label, so the words never run into each other. */
export const PIN_GAP = 0.14;
/** A segment narrower than this carries no number. */
const LABEL_MIN = 0.018;

export interface RunwayInput {
	/** YYYY-MM-DD */
	today: string;
	exam: string;
	plan?: Pick<CoursePlanOverview, "start" | "modules" | "current" | "mocks"> | undefined;
	/** Dated work to pin above the track (no exam). */
	deadlines: readonly { title: string; at: number }[];
	/** The day of the work the page leads with. */
	hotAt?: number;
	short: (ms: number) => string;
}

/** The course from the plan's start to the exam: modules as numbered segments, revision after the last, deadlines pinned above. Null when there is no span to draw. */
export function runwayModel(input: RunwayInput): RunwayModel | null {
	const { today, exam, plan } = input;
	const start = plan?.start && plan.start < today ? plan.start : today;
	const total = days(start, exam);
	if (!(total > 0)) return null;
	const pos = (day: string) => Math.min(1, Math.max(0, days(start, day) / total));
	const segments: RunwaySegment[] = [];
	if (!plan || !plan.modules.length) {
		segments.push({ key: "ghost", from: 0, to: 1, state: "ghost" });
	} else {
		const mods = plan.modules;
		const dated = mods.every((m) => m.due);
		// Modules without dates share the span before revision evenly.
		const revStart = dated ? pos(mods[mods.length - 1]!.due!) : Math.max(pos(today), plan.mocks[0] ? pos(plan.mocks[0]) : 0.85);
		let prev = 0;
		mods.forEach((m, i) => {
			const to = dated ? Math.max(prev, pos(m.due!)) : (revStart * (i + 1)) / mods.length;
			const state = m.status === "done" ? "done" : m.id === plan.current ? "cur" : "todo";
			segments.push({ key: m.id, from: prev, to, state, ...(to - prev >= LABEL_MIN ? { label: String(i + 1) } : {}) });
			prev = to;
		});
		const revising = mods.every((m) => m.status === "done") || today >= (mods[mods.length - 1]!.due ?? exam);
		if (prev < 1) segments.push({ key: "revise", from: prev, to: 1, state: revising ? "cur" : "revise", ...(1 - prev >= 0.06 ? { label: "Revise" } : {}) });
	}
	const todayPos = pos(today);
	// Pins: the dated work, then the mock exams as one; any that fall too close share the first one's label.
	type Raw = { at: number; day: string; title: string };
	const raw: Raw[] = input.deadlines.map((d) => ({ at: d.at, day: localDay(d.at), title: d.title })).filter((d) => d.day >= start && d.day < exam);
	const mocks = (plan?.mocks ?? []).filter((d) => d >= start && d < exam);
	const groups: { pos: number; items: Raw[] }[] = [];
	for (const d of [...raw].sort((a, b) => a.at - b.at)) {
		const p = pos(d.day);
		const g = groups[groups.length - 1];
		if (g && p - g.pos < PIN_GAP) g.items.push(d);
		else groups.push({ pos: p, items: [d] });
	}
	const pins: RunwayPin[] = groups.map((g) => {
		const first = g.items[0]!;
		const others = [...new Set(g.items.slice(1).map((x) => x.title).filter((t) => t !== first.title))];
		const sameDay = g.items.every((x) => x.day === first.day);
		const when = sameDay ? input.short(first.at) : `${input.short(first.at)} to ${input.short(g.items[g.items.length - 1]!.at)}`;
		return {
			key: `pin:${first.day}:${first.title}`, at: g.pos, title: first.title,
			sub: others.length ? `${when}, and ${others.join(", ")}` : when,
			past: g.items.every((x) => x.day < today),
			hot: input.hotAt !== undefined && g.items.some((x) => localDay(x.at) === localDay(input.hotAt!)),
		};
	});
	if (mocks.length) {
		const p = pos(mocks[0]!);
		const clash = pins.find((x) => Math.abs(x.at - p) < PIN_GAP);
		const first = input.short(msOf(mocks[0]!)), last = input.short(msOf(mocks[mocks.length - 1]!));
		const sub = mocks.length === 1 ? first : mocks.length === 2 ? `${first} and ${last}` : `${first} to ${last}`;
		const title = mocks.length === 1 ? "Mock exam" : "Mock exams";
		if (clash) clash.sub = `${clash.sub}, and ${title.toLowerCase()}`;
		else pins.push({ key: "pin:mocks", at: p, title, sub, past: mocks[mocks.length - 1]! < today, hot: false });
	}
	return { segments, pins: pins.sort((a, b) => a.at - b.at), today: todayPos };
}

function localDay(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Today as YYYY-MM-DD (local). */
export const todayDay = (now: number): string => localDay(now);
