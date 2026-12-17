/**
 * The facts of one course folder, gathered from both owners (rule 45) and handed to the pure courseView (core/course-state.ts).
 * StudyFlow's side (passport parts, attempts, the sitting aimed at, open work) is read with get_passports and cached until
 * StudyFlow's epoch moves; the app's side (material, skill map, plan, know-check, setup, Canvas walk) is cheap file reads and is
 * recomputed every time. Nothing here decides what to show: that is courseView.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { shownCourseName } from "../core/course-name.ts";
import { readPassport, type PassportReading } from "../core/passport-facts.ts";
import { isSatExam } from "../core/when.ts";
import { courseView, type CourseContext, type CourseFacts, type CourseView } from "../core/course-state.ts";
import type { ConceptSession } from "../store/concepts.ts";
import { getFolder, getPlan, listFolders, updateFolderMeta } from "../store/folders.ts";
import { courseKnowledge } from "./learner-model.ts";
import { studyDocs } from "../store/library.ts";
import { readCanvasMap } from "./course-setup/canvas-explore.ts";
import { viewSetup } from "./course-setup/index.ts";
import { post, checkStudyflowEpoch, localDay, pendingRenameText, setAimedSitting, studyflowGeneration, studyflowSettings, studyflowToday } from "./studyflow.ts";

export interface StudyflowSideFacts {
	link: CourseFacts["link"];
	reading?: PassportReading;
	openWork: number;
	/** Open tasks as [title, dueAtMs], soonest first (capped). */
	tasks?: [string, number][];
}

type Cached = { gen: number; at: number; value: StudyflowSideFacts };
const TTL_MS = 120_000;

/**
 * Stale-while-revalidate, as studyflowToday: the last facts of each course are kept in memory AND on disk (data/studyflow/course-facts.json),
 * so a course page answers at once (even right after a server start) and StudyFlow's slow get_passports (3 s or more) is read in the
 * background. Only a course never read waits. A read that fails never replaces what is kept.
 */
type Mem = { entries: Map<string, Cached>; loadedFor: string | null; refreshing: Map<string, Promise<StudyflowSideFacts>> };
const mem: Mem = ((globalThis as typeof globalThis & { __lhCourseFacts?: Mem }).__lhCourseFacts ??= { entries: new Map(), loadedFor: null, refreshing: new Map() });
const FILE = () => path.join(PATHS.data, "studyflow", "course-facts.json");

function entries(): Map<string, Cached> {
	const url = studyflowSettings().execUrl ?? "";
	const key = `${FILE()}|${url}`;
	if (mem.loadedFor !== key) {
		mem.loadedFor = key;
		mem.entries = new Map();
		try {
			const disk = JSON.parse(fs.readFileSync(FILE(), "utf8")) as { url?: string; courses?: Record<string, { at: number; value: StudyflowSideFacts }> };
			// Read from disk, so never trusted as current: gen -1 makes it stale at once (it answers, and one refresh runs).
			if (disk.url === url) for (const [c, e] of Object.entries(disk.courses ?? {})) mem.entries.set(c, { gen: -1, at: e.at, value: e.value });
		} catch { /* no file yet */ }
	}
	return mem.entries;
}
function persist(): void {
	try {
		const courses = Object.fromEntries([...entries()].map(([c, e]) => [c, { at: e.at, value: e.value }]));
		fs.mkdirSync(path.dirname(FILE()), { recursive: true });
		const tmp = `${FILE()}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ url: studyflowSettings().execUrl ?? "", courses }));
		fs.renameSync(tmp, FILE());
	} catch { /* a cache: the next read refreshes */ }
}

/** Drop what was read of a course's StudyFlow side (after a write of ours), so the next read is fresh. */
export function forgetStudyflowFacts(slug: string): void {
	const f = getFolder(slug);
	const code = f?.studyflowCode ?? f?.studyflowCourse;
	if (code && entries().delete(code)) persist();
}

async function readFacts(slug: string, nowMs: number): Promise<StudyflowSideFacts | null> {
	const f = getFolder(slug);
	const code = f?.studyflowCode ?? f?.studyflowCourse;
	if (!f || !code) return null;
	try {
		const today = await studyflowToday();
		if (!today.ok) throw new Error(today.error ?? "StudyFlow could not be read.");
		const c = code.toUpperCase();
		if (today.courses.length && !today.courses.some((x) => x.toUpperCase() === c)) return { link: "lost", openWork: 0 };
		const r = await post("get_passports", { courseId: code });
		const root = (Array.isArray(r.passports) ? (r.passports as { passport?: unknown }[]) : [])[0]?.passport;
		return {
			link: f.studyflowOrigin === "app" ? "created-here" : "linked",
			reading: readPassport(root, nowMs),
			// An exam already sat is not open work (core/when.ts isSatExam): the reading above holds what came of that sitting.
			openWork: today.work.filter((w) => w.course.toUpperCase() === c && !isSatExam(w, nowMs)).length,
			tasks: today.work.flatMap((w): [string, number][] => (w.course.toUpperCase() === c && w.dueAtMs && !isSatExam(w, nowMs) ? [[w.title, w.dueAtMs]] : [])).sort((a, b) => a[1] - b[1]).slice(0, 8),
		};
	} catch {
		return null;
	}
}

/** One read per course at a time; callers share it. Keeps the result (against the generation seen at its start) unless it failed. */
function refresh(slug: string, code: string, nowMs: number): Promise<StudyflowSideFacts> {
	let p = mem.refreshing.get(code);
	if (!p) {
		const gen = studyflowGeneration();
		p = readFacts(slug, nowMs).then((v) => {
			if (v) { entries().set(code, { gen, at: Date.now(), value: v }); persist(); return v; }
			return entries().get(code)?.value ?? { link: "unreachable" as const, openWork: 0 };
		}).finally(() => { mem.refreshing.delete(code); });
		mem.refreshing.set(code, p);
	}
	return p;
}

/** What is kept of a course's StudyFlow side and when it was read, without reading anything (the Saved page). Null when never read. */
export function studyflowFactsKept(slug: string): { at: number; value: StudyflowSideFacts } | null {
	const f = getFolder(slug);
	const code = f?.studyflowCode ?? f?.studyflowCourse;
	const hit = code ? entries().get(code) : undefined;
	return hit ? { at: hit.at, value: hit.value } : null;
}

/** StudyFlow's half of the facts for a folder. Never throws: an unreadable StudyFlow is the link state "unreachable". */
export async function studyflowFacts(slug: string, nowMs = Date.now()): Promise<StudyflowSideFacts> {
	const f = getFolder(slug);
	const code = f?.studyflowCode ?? f?.studyflowCourse;
	if (!f || !code) return { link: "none", openWork: 0 };
	if (!studyflowSettings().execUrl) return { link: "unreachable", openWork: 0 };
	void checkStudyflowEpoch(); // never waited for: a change drops the generation and the registered prewarm refreshes in the background
	const hit = entries().get(code);
	if (hit) {
		if (hit.gen !== studyflowGeneration() || Date.now() - hit.at >= TTL_MS) void refresh(slug, code, nowMs);
		return hit.value;
	}
	return refresh(slug, code, nowMs);
}

/** Read every linked course's StudyFlow side once, in the background (server start, and after a StudyFlow change). Never throws, no loop. */
export async function prewarmCourseFacts(): Promise<void> {
	if (!studyflowSettings().execUrl) return;
	await Promise.allSettled(listFolders().filter((f) => f.studyflowCode ?? f.studyflowCourse).map((f) => refresh(f.slug, (f.studyflowCode ?? f.studyflowCourse)!, Date.now())));
}

const dayText = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** The "Known from StudyFlow" block for a probe session, or "" when StudyFlow knows nothing about the course. */
export async function knownFromStudyflow(slug: string): Promise<string> {
	const s = await studyflowFacts(slug);
	const r = s.reading;
	if (!r || (s.link !== "linked" && s.link !== "created-here")) return "";
	const lines = ["## Known from StudyFlow (do not ask the learner any of this)"];
	if (r.aim) lines.push(`- Next sitting: ${r.aim.resit ? "re-exam" : "exam"} ${dayText(r.aim.ms)}${r.aim.attempt > 1 ? `, attempt ${r.aim.attempt}` : ""}.`);
	else if (r.sitting === "all-past") lines.push("- No later sitting is booked in StudyFlow.");
	else if (r.sitting === "date-unknown") lines.push("- The exam date is not in StudyFlow yet.");
	if (r.awaiting) lines.push(`- ${r.awaiting.name}: ${r.awaiting.sat ? "sat" : "its date was"}${r.awaiting.ms !== undefined ? ` ${dayText(r.awaiting.ms)}` : ""}, the result is not in StudyFlow yet.`);
	if (r.history === "failed-before") lines.push("- The learner has failed an attempt before.");
	if (r.history === "missed-before") lines.push("- The learner missed an earlier sitting.");
	if (r.passed.length) lines.push(`- Passed: ${r.passed.join("; ")}.`);
	if (r.unpassed.length) lines.push(`- Not passed yet: ${r.unpassed.join("; ")}. ${r.history !== "first-time" ? "Probe these parts first." : ""}`.trim());
	if (s.openWork) lines.push(`- Open assignments: ${s.openWork}.`);
	return lines.length > 1 ? lines.join("\n") : "";
}

export interface CourseState { facts: CourseFacts; context: CourseContext; view: CourseView }

const MATERIAL_WORDS: Record<CourseFacts["material"], string> = { none: "no files in the folder yet", some: "files in the folder, no old exams", "with-old-exams": "files in the folder, old exams among them" };
const PLAN_WORDS: Record<CourseFacts["appPlan"], string> = { none: "no lesson plan here yet", built: "a lesson plan here", stale: "a lesson plan here that newer files or StudyFlow's parts have outrun" };

/**
 * The course as its page shows it, for the assistant: built from the same CourseState the folder page renders (the facts line,
 * the goal, what waits for a result, the parts passed and not, the next step), so the chat and the page never disagree (F-C-03).
 */
export function courseFactsLines(s: CourseState): string[] {
	const { facts: f, context: c, view: v } = s;
	const lines = [`## ${c.title}, as its course page shows it (known: never ask the learner what it already says)`];
	if (v.factsLine) lines.push(`- ${v.factsLine}`);
	if (v.goal) lines.push(`- Goal: ${v.goal}`);
	if (c.awaiting) lines.push(`- Waiting for a result: ${c.awaiting.what}${c.awaiting.sat ? ", sat" : ""}${c.awaiting.dateText ? ` ${c.awaiting.dateText}` : ""}; the result is not in StudyFlow yet.`);
	if (c.partsTotal) lines.push(`- Parts passed: ${c.passed?.length ? c.passed.join("; ") : "none yet"} (${c.passed?.length ?? 0} of ${c.partsTotal}).`);
	if (c.unpassed?.length) lines.push(`- Parts not passed yet: ${c.unpassed.join("; ")}.`);
	if (c.openWork) lines.push(`- Open assignments in StudyFlow: ${c.openWork}${c.openTasks?.length ? `: ${c.openTasks.map((t) => `${t.title}, due ${t.dateText}`).join("; ")}` : ""}. A deadline asked about is answered from here.`);
	lines.push(`- Here: ${MATERIAL_WORDS[f.material]}; ${PLAN_WORDS[f.appPlan]}.`);
	// No "next step the page offers" line (11 Nov): that is the course page's button, and a model given it answers with the button instead of teaching.
	return lines;
}

/** courseFactsLines for a folder, as one block; "" when the folder does not exist or cannot be read. Never throws. */
export async function courseFactsBlock(slug: string): Promise<string> {
	try {
		const s = await courseState(slug);
		return s ? courseFactsLines(s).join("\n") : "";
	} catch {
		return "";
	}
}

/** Everything the course page and the setup page need: the facts, the context for the wording, and the derived view. */
export async function courseState(slug: string, sessions: readonly ConceptSession[] = [], nowMs = Date.now()): Promise<CourseState | null> {
	const folder = getFolder(slug);
	if (!folder) return null;
	const sf = await studyflowFacts(slug, nowMs);
	const r = sf.reading;
	const docs = studyDocs(slug);
	const plan = getPlan(slug);
	const setup = viewSetup(slug);
	const walkMap = readCanvasMap(slug);

	const material: CourseFacts["material"] = !docs.length ? "none" : docs.some((d) => d.role === "old_exam" || d.role === "exam_solutions") ? "with-old-exams" : "some";
	const knowledge: CourseFacts["knowledge"] = courseKnowledge(slug, sessions);
	const built = Boolean(plan?.modules.length || setup?.applied);
	const lastPlanAt = Date.parse(plan?.revisions[plan.revisions.length - 1]?.at ?? setup?.applied?.at ?? "") || 0;
	const newerDoc = docs.some((d) => Date.parse(d.addedAt) > lastPlanAt + 1000);
	const planned = new Set((plan?.modules ?? []).map((m) => m.studyflowPart).filter(Boolean));
	const unplannedParts = r ? r.unpassed.length > 0 && planned.size === 0 && Boolean(plan?.modules.length) : false;
	const appPlan: CourseFacts["appPlan"] = !built ? "none" : newerDoc || unplannedParts ? "stale" : "built";

	const aim = r?.aim;
	const days = aim ? (aim.ms - nowMs) / 86_400_000 : undefined;
	const time: CourseFacts["time"] = days === undefined ? "plenty" : days < 0 ? "over" : days < 7 ? "tight" : "plenty";

	const stages = Object.values(setup?.stages ?? {});
	// A setup an older version planned without the check, whose plan has not been written yet, waits for Create the plan like any other (course-setup/index.ts run).
	const checkFirst = Boolean(setup && !setup.plan && !setup.applied && !setup.options.skipProbe && !setup.options.own && setup.stages.probe?.status === "skipped");
	const setupState: CourseFacts["setup"] = stages.some((s) => s.status === "running") ? "running" : checkFirst || (setup?.awaiting === "probe" && !setup.applied) ? "awaiting-probe" : setup?.awaiting === "confirm" && !setup.applied ? "awaiting-confirm" : stages.some((s) => s.status === "failed") ? "failed" : "idle";
	/** What the running stage is doing, or why the failed one stopped, in the setup's own words. */
	const setupNote = (stages.find((s) => s.status === "running") ?? stages.find((s) => s.status === "failed"))?.note ?? stages.find((s) => s.status === "failed")?.error;
	const walk: CourseFacts["walk"] = walkMap?.status === "exploring" ? "running" : walkMap?.status === "done" ? "done" : "idle";

	const facts: CourseFacts = {
		link: sf.link,
		sfPlan: r?.sfPlan ?? "none",
		sitting: r?.sitting ?? "none",
		history: r?.history ?? "first-time",
		material, knowledge, appPlan, time, setup: setupState, walk,
	};
	const context: CourseContext = {
		slug, title: shownCourseName(folder),
		...(aim ? { dateText: dayText(aim.ms), dateAt: aim.ms, attempt: aim.attempt } : {}),
		...(r?.awaiting ? { awaiting: { what: r.awaiting.name, ...(r.awaiting.ms !== undefined ? { dateText: dayText(r.awaiting.ms) } : {}), sat: r.awaiting.sat } } : {}),
		...(r ? { passed: r.passed, unpassed: r.unpassed, unpassedExams: r.unpassedExams, partsTotal: r.partsTotal } : {}),
		openWork: sf.openWork,
		...(setup?.options.own ? { own: true } : {}),
		...(setup?.probeChat ? { checkChat: setup.probeChat } : {}),
		...(setupNote ? { setupNote } : {}),
		...(sf.tasks?.length ? { openTasks: sf.tasks.map(([title, ms]) => ({ title, dateText: new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "") })) } : {}),
		...(folder.pendingRename ? { pendingRename: pendingRenameText(folder.pendingRename) } : {}),
	};

	// The folder's exam date follows the sitting aimed at (one writer: the sync reads the same aim).
	if (aim && (sf.link === "linked" || sf.link === "created-here")) {
		setAimedSitting(slug, aim.ms);
		const date = localDay(new Date(aim.ms));
		if (folder.examDate !== date || folder.examSource !== "studyflow") updateFolderMeta(slug, { examDate: date, examSource: "studyflow" });
	} else {
		setAimedSitting(slug, null);
		// The aim is gone (its exam passed, nothing booked): a date StudyFlow gave the folder is stale. One the learner set is never touched.
		if (r && (sf.link === "linked" || sf.link === "created-here") && folder.examDate && folder.examSource === "studyflow") updateFolderMeta(slug, { examDate: null });
	}

	return { facts, context, view: courseView(facts, context) };
}
