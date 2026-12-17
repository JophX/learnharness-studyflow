/**
 * The IO side of the opening facts (core/opening-facts.ts): gathered every turn, for every chat kind, from what exists (the folder
 * and its plan, StudyFlow's kept course facts, the lesson plan on disk, the chats, and the learner model, which is the one door to
 * what they showed or said: docs/design/one-learner-model.md). Synchronous and never throws: a fact that cannot be read is left out.
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { Runbook } from "../core/contracts/runbook.ts";
import { allSkills } from "../core/contracts/course-plan.ts";
import { statedHoursLeft } from "../core/assistance.ts";
import { saidWords } from "../core/self-report.ts";
import { shownCourseName } from "../core/course-name.ts";
import { mapShownIn, planFact, type EvidenceItem, type OpeningFacts, type PlanFact, type PlanUnit } from "../core/opening-facts.ts";
import { TOPIC_HOME } from "../core/topic-seed.ts";
import { conceptName } from "../store/concepts.ts";
import { getFolder, getPlan } from "../store/folders.ts";
import { readRunbookByKey, usableRunbook } from "../store/runbooks.ts";
import { learnerModel, type Knowledge, type LearnerModel } from "./learner-model.ts";
import { studyflowFactsKept } from "./course-facts.ts";
import { findCourse } from "./companion.ts";
import type { CourseMapData, MapPart } from "../core/course-map.ts";

type FactsRecord = Pick<ChatRecord, "folder" | "lesson" | "atLesson" | "runbook" | "title" | "concepts" | "kind" | "purpose" | "messages"> & { planLesson?: string; planCourse?: string };
interface ChatLike { id: string; folder?: string | null; updatedAt?: string; messageCount?: number; planner?: boolean; planLesson?: string }

const DAY = 86_400_000;
const dayText = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const inDays = (ms: number, now: number) => { const d = Math.round((ms - now) / DAY); return d === 0 ? "today" : d === 1 ? "tomorrow" : d > 1 ? `in ${d} days` : `${-d} days ago`; };

/** The lesson id that comes next in this chat: its own lesson, the one it sits at, else the course's next. */
function nextLessonOf(record: FactsRecord): string | undefined {
	const f = record.folder ? getFolder(record.folder) : null;
	return record.lesson ?? record.atLesson ?? f?.next;
}

/** The plan for what comes next: the chat's own lesson plan, else the one prepared on disk for the next lesson or the pinned topic. */
export function planFor(record: FactsRecord): Runbook | null {
	try {
		if (record.runbook) return readRunbookByKey(record.runbook.key);
		const home = record.folder ?? record.planCourse;
		const id = record.planLesson ?? nextLessonOf(record);
		return home && id ? usableRunbook(home, id) : null;
	} catch { return null; }
}

/** The times of the judged answers on a unit (a course skill, else a concept), through the learner model. */
function shownTimes(model: LearnerModel, folder: string | undefined, name: string): string[] {
	try {
		const own = folder ? model.record(folder, name) : undefined;
		if (own?.evidence.length) return own.evidence.map((e) => e.at);
		const concept = model.record("@concept", conceptName(name));
		if (concept?.evidence.length) return concept.evidence.map((e) => e.at);
		const k = model.about([name], folder)[0];
		return k?.shown?.lastAt ? [k.shown.lastAt] : [];
	} catch { return []; }
}

/** A lesson plan's units: its skills and the skills they require (the course plan's), else its concept names. */
function planUnits(rb: Runbook): string[] {
	const course = rb.key.slice(0, rb.key.indexOf("/"));
	const plan = course && course !== TOPIC_HOME ? getPlan(course) : null;
	const skills = plan ? allSkills(plan) : [];
	const out = new Set<string>(rb.lesson.skills);
	for (const id of rb.lesson.skills) for (const r of skills.find((s) => s.id === id)?.requires ?? []) out.add(r);
	return [...out];
}

/** The Plan fact for this chat, derived from the evidence the plan was written on (core/opening-facts.ts planFact). */
export function planFactFor(record: FactsRecord, model: LearnerModel = learnerModel()): PlanFact {
	try {
		const rb = planFor(record);
		if (rb) {
			const folder = rb.key.slice(0, rb.key.indexOf("/"));
			const units: PlanUnit[] = planUnits(rb).map((name) => ({ name: model.unit(folder, name).name || name, shownAt: shownTimes(model, folder === TOPIC_HOME ? undefined : folder, name) }));
			const started = Boolean(record.runbook?.done.some((d) => d !== "opening"));
			return planFact({ title: rb.lesson.title, writtenAt: rb.provenance?.at ?? "", units, started });
		}
		// The course check (setup's "Create the plan"): the course plan, fitted to the check or not.
		if (record.purpose === "course-probe" && record.folder) {
			const plan = getPlan(record.folder);
			if (!plan) return { state: "none" };
			const at = plan.revisions[plan.revisions.length - 1]?.at ?? "";
			return planFact({ title: plan.title, writtenAt: at, units: [], ...(plan.fit?.by === "check" ? { check: { at: plan.fit.at } } : {}) });
		}
		return { state: "none" };
	} catch { return { state: "none" }; }
}

function evidenceItem(k: Knowledge): EvidenceItem | undefined {
	const out: EvidenceItem = { name: k.name };
	if (k.shown) out.shown = { right: k.shown.right, answers: k.shown.answers, lastAt: k.shown.lastAt ?? "" };
	if (k.level === "solid") out.solid = true;
	const said = k.said[0];
	if (said) out.said = { level: said.words ?? saidWords(said.level), at: said.at ?? "" };
	const outside = k.outside.find((o) => o.passed);
	if (outside) out.outside = outside.what;
	return out.shown || out.said || out.outside ? out : undefined;
}

/** What comes next, as units: the plan's skills and prerequisites, else the next lesson's skills, else the chat's concepts. */
function nextUnits(record: FactsRecord, model: LearnerModel): Knowledge[] {
	const rb = planFor(record);
	if (rb) {
		const folder = rb.key.slice(0, rb.key.indexOf("/"));
		return planUnits(rb).map((id) => (folder === TOPIC_HOME ? model.about([id])[0]! : model.unit(folder, id))).filter(Boolean);
	}
	if (record.folder) {
		const plan = getPlan(record.folder);
		const next = nextLessonOf(record);
		const mod = plan?.modules.find((m) => m.id === next || m.lessons?.some((l) => l.id === next)) ?? plan?.modules[0];
		const lessonSkills = mod?.lessons?.find((l) => l.id === next)?.skills;
		const ids = mod ? (lessonSkills?.length ? lessonSkills : mod.skills.map((s) => s.id)) : [];
		const all = plan ? allSkills(plan) : [];
		const withReq = new Set(ids);
		for (const id of ids) for (const r of all.find((s) => s.id === id)?.requires ?? []) withReq.add(r);
		if (withReq.size) return [...withReq].map((id) => model.unit(record.folder!, id));
	}
	return (record.concepts ?? []).length ? model.about(record.concepts ?? [], record.folder) : [];
}

/** The scoped probe's default scope (move 3): the ids of what comes next in this chat, or in `slug` when the chat is elsewhere. */
export function nextScope(record: FactsRecord, slug: string, model: LearnerModel = learnerModel()): string[] {
	try {
		const here = record.folder === slug ? record : { ...record, folder: slug, lesson: undefined, atLesson: undefined, runbook: undefined, planLesson: undefined, planCourse: undefined };
		return nextUnits(here, model).map((k) => k.id);
	} catch { return []; }
}

/** The course map's input (core/course-map.ts): the course plan's modules in order (done, now, to come), else StudyFlow's passed and
 *  open parts; the next thing due; the exam. Undefined when the course has no parts known. `next`: the lesson that comes next. */
export function courseMapData(slug: string, next?: string, now = Date.now()): CourseMapData | undefined {
	const f = getFolder(slug);
	if (!f) return undefined;
	const plan = getPlan(slug);
	const nextId = next ?? f.next;
	let parts: MapPart[] = [];
	let source = "";
	if (plan?.modules.length) {
		const lessonsOf = (m: { id: string; lessons?: { id: string }[] }) => f.lessons.filter((l) => l.id === m.id || m.lessons?.some((x) => x.id === l.id));
		parts = plan.modules.map((m) => {
			const ls = lessonsOf(m);
			const here = m.id === nextId || Boolean(m.lessons?.some((l) => l.id === nextId));
			const done = ls.length > 0 && ls.every((l) => l.status === "done");
			return { title: m.title, state: done ? "done" : here ? "now" : "next" } as MapPart;
		});
		source = "the app's plan of the course";
	} else {
		const r = studyflowFactsKept(slug)?.value.reading;
		if (r && (r.passed.length || r.unpassed.length)) {
			parts = [...r.passed.map((t) => ({ title: t, state: "done" as const })), ...r.unpassed.map((t, i) => ({ title: t, state: (i === 0 ? "now" : "next") as MapPart["state"] }))];
			source = "StudyFlow's parts";
		}
	}
	if (!parts.length) return undefined;
	const task = (studyflowFactsKept(slug)?.value.tasks ?? []).find(([, ms]) => ms >= now - DAY);
	const exam = f.examDate ? Date.parse(`${f.examDate}T09:00:00`) : NaN;
	return { slug, title: shownCourseName(f), source, parts, ...(task ? { due: { title: task[0], dateText: dayText(task[1]) } } : {}), ...(Number.isFinite(exam) ? { exam: dayText(exam) } : {}) };
}

/** The parts in order and where they are, as one line for the facts. */
function partsOf(record: FactsRecord): string | undefined {
	if (!record.folder) return undefined;
	const d = courseMapData(record.folder, nextLessonOf(record));
	if (!d) return undefined;
	const cut = 7;
	const items = d.parts.map((p, i) => `${i + 1} ${p.title}${p.state === "done" ? " (done)" : p.state === "now" ? " (now)" : ""}`);
	return `${items.slice(0, cut).join(" > ")}${items.length > cut ? ` > and ${items.length - cut} more` : ""} (${d.source})`;
}

/** What the course_map tool reads: the map's data and when this learner last saw it, for the course of this chat or the one named. */
export function courseMapRead(record: FactsRecord, course: string | undefined, chats: readonly ChatLike[], getChat: (id: string) => { messages?: readonly unknown[] } | null): { data: CourseMapData; seenAt?: string } | { error: string } {
	const slug = record.folder ?? (course ? findCourse(course)?.slug : undefined);
	if (!slug) return { error: course ? `No course matches "${course}".` : "This chat is in no course: name the course." };
	const data = courseMapData(slug, slug === record.folder ? nextLessonOf(record) : undefined);
	if (!data) return { error: "This course has no parts known yet (no plan and nothing from StudyFlow): there is no map to show. Say what the course facts in your context hold, in a line." };
	const seenAt = mapShownIn([record, ...chats.filter((c) => c.folder === slug).map((c) => ({ messages: getChat(c.id)?.messages ?? [] }))], slug);
	return { data, ...(seenAt ? { seenAt } : {}) };
}

function destinationOf(record: FactsRecord, now: number): string {
	if (record.kind === "companion") return "none bound yet: their studies as a whole";
	if (record.folder) {
		const f = getFolder(record.folder);
		if (!f) return record.folder;
		const name = shownCourseName(f);
		const exam = f.examDate ? Date.parse(`${f.examDate}T09:00:00`) : NaN;
		const examText = Number.isFinite(exam) ? `: exam ${dayText(exam)} (${inDays(exam, now)})` : ": no exam date known";
		return `${name}${examText}${record.purpose === "mock-exam" ? "; this is a mock exam" : ""}`;
	}
	if (record.planCourse === TOPIC_HOME || record.planLesson) return `a topic of their own: "${record.title ?? record.planLesson}"`;
	return record.purpose ? `a ${record.purpose} session` : "none";
}

function nextDueOf(record: FactsRecord, now: number): string | undefined {
	if (!record.folder) return undefined;
	const tasks = studyflowFactsKept(record.folder)?.value.tasks ?? [];
	const t = tasks.find(([, ms]) => ms >= now - DAY);
	return t ? `${t[0]}, ${dayText(t[1])} (${inDays(t[1], now)})` : undefined;
}

const userTimes = (messages: readonly unknown[]): number[] => (messages as { role?: string; timestamp?: unknown }[]).filter((m) => m.role === "user" && typeof m.timestamp === "number").map((m) => m.timestamp as number);

function historyOf(record: FactsRecord, chatId: string | undefined, chats: readonly ChatLike[], getChat: (id: string) => { messages?: readonly unknown[] } | null, model: LearnerModel, now: number): OpeningFacts["history"] {
	const slug = record.folder ?? undefined;
	const same = chats.filter((c) => c.id !== chatId && !c.planner && (slug ? c.folder === slug : record.planLesson ? c.planLesson === record.planLesson : false));
	const mine = userTimes(record.messages ?? []);
	const prevHere = mine.length >= 2 ? mine[mine.length - 2] : undefined;
	const elsewhere = same.filter((c) => (c.messageCount ?? 0) > 2).map((c) => Date.parse(c.updatedAt ?? "")).filter((t) => Number.isFinite(t));
	const last = Math.max(prevHere ?? -Infinity, ...elsewhere);
	const mapSeen = slug ? mapShownIn([record, ...same.map((c) => ({ messages: getChat(c.id)?.messages ?? [] }))], slug) : undefined;
	const a = slug ? (() => { try { return model.check(slug).assessment; } catch { return null; } })() : null;
	const levelFoundOut = a && (a.credits?.length || a.done) ? a.at : undefined;
	const extra = { ...(mapSeen ? { mapSeen } : {}), ...(levelFoundOut ? { levelFoundOut } : {}) };
	if (record.runbook?.done.some((d) => d !== "opening")) return { here: "mid-lesson", step: record.runbook.at, ...extra };
	if (!Number.isFinite(last)) return { here: "first time", ...extra };
	const days = Math.floor((now - last) / DAY);
	return days >= 1 ? { here: "back", daysAway: days, ...extra } : { here: "continuing", ...extra };
}

/** The facts for this turn. `chats`: the store's list; `getChat` reads another chat's messages (for when the map was last seen). */
export function openingFactsFor(record: FactsRecord, opts: { chatId?: string; chats?: readonly ChatLike[]; getChat?: (id: string) => { messages?: readonly unknown[] } | null; now?: Date; model?: LearnerModel } = {}): OpeningFacts | undefined {
	try {
		const now = (opts.now ?? new Date()).getTime();
		const model = opts.model ?? learnerModel({ sessions: (opts.chats ?? []) as never });
		const units = (() => { try { return nextUnits(record, model); } catch { return []; } })();
		const items = units.map(evidenceItem).filter((x): x is EvidenceItem => x !== undefined);
		const hours = statedHoursLeft(record.messages ?? [], now);
		const parts = (() => { try { return partsOf(record); } catch { return undefined; } })();
		const nextDue = (() => { try { return nextDueOf(record, now); } catch { return undefined; } })();
		return {
			...(record.folder ? { slug: record.folder } : {}),
			destination: destinationOf(record, now),
			...(parts ? { parts } : {}),
			...(nextDue ? { nextDue } : {}),
			evidence: items,
			...(units.length > items.length ? { evidenceQuiet: units.length - items.length } : {}),
			plan: planFactFor(record, model),
			...(hours !== undefined ? { timeSaid: `about ${hours < 1 ? `${Math.round(hours * 60)} minutes` : `${Math.round(hours)} hours`} left` } : {}),
			history: historyOf(record, opts.chatId, opts.chats ?? [], opts.getChat ?? (() => null), model, now),
		};
	} catch { return undefined; }
}
