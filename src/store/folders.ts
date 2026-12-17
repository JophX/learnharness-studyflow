/**
 * Folders: where the learner's work lives. One plain JSON file per folder in
 * data/courses/<slug>.json. A folder with a lesson plan is a course; a folder
 * without one just groups related questions. Sessions point at their folder
 * through ChatRecord.folder, and a lesson points at its session through
 * progress[lessonId].chatId.
 */

import { shownCourseName } from "../core/course-name.ts";
import { folderRole } from "../core/folder-role.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { own } from "../core/own.ts";
import { emit } from "../core/events.ts";
import type { ConceptSummary, FolderLesson, FolderSummary } from "../core/contracts.ts";
import { levelTag } from "../core/learner-model.ts";
import { conceptCatalog, type ConceptSession } from "./concepts.ts";
import { docTextPath, listDocs } from "./library.ts";
import { planFromLessons, validatePlan, type CoursePlan } from "../core/contracts/course-plan.ts";
import { copyMappedEvidence } from "./learner.ts";
import { readPlanFile, writePlanFile } from "./plans.ts";

const FOLDERS = path.join(PATHS.data, "courses");

interface FolderFile {
	title: string;
	/** The course's full name, when the title is StudyFlow's code (contracts FolderSummary.name). The title stays what links the folder to StudyFlow. */
	name?: string;
	goal?: string;
	hoursPerDay?: number;
	why?: string;
	/** One line per lesson: id | title | requires ids | hours | concepts | what it teaches | the experience. */
	plan?: string;
	progress?: Record<string, { status: "doing" | "done"; note?: string; chatId?: string }>;
	/** The next exam, YYYY-MM-DD, read from StudyFlow (a date typed here is sent there first: studyflow.ts relayExamDate). */
	examDate?: string;
	/** Only "studyflow" dates are used (rule 45); the sync keeps it current. */
	examSource?: "studyflow";
	/** The StudyFlow course code this folder is, e.g. "MATRIS". */
	studyflowCourse?: string;
	/** StudyFlow's stable course code (e.g. "MOBROB"); the name above can change, this does not. */
	studyflowCode?: string;
	/** "app" when this app created the StudyFlow course (it was not there before). */
	studyflowOrigin?: "app";
	/** A rename StudyFlow has not confirmed yet (contracts FolderSummary.pendingRename). */
	pendingRename?: { to: string; at: string };
	/** The course-design session whose probe_done assessment this course was built from. */
	designChatId?: string;
	/** 2 when the plan lives in data/plans/<slug>.json (B01); absent for a v1 text plan. */
	planVersion?: 2;
}

export function folderSlug(title: string): string {
	// Letters with accents keep their base letter, so "Föreläsning" is "forelasning", not "f-rel-sning".
	return title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "folder";
}

/** The folder a title names. A renamed folder keeps its slug ("MB" renamed "MR" is still mb), so an existing folder
 * with this title wins; otherwise the slug the title would get. Every title-to-folder lookup goes through here
 * (8 Nov 2026: filing into or marking a renamed course must never make a second, empty folder). */
export function slugForTitle(title: string): string {
	const want = title.trim().toLowerCase();
	if (want) {
		for (const name of fs.existsSync(FOLDERS) ? fs.readdirSync(FOLDERS) : []) {
			if (!name.endsWith(".json")) continue;
			const slug = name.slice(0, -5);
			if (/^[a-z0-9-]+$/.test(slug) && readFile(slug)?.title?.trim().toLowerCase() === want) return slug;
		}
	}
	return folderSlug(title);
}

function fileOf(slug: string): string {
	if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`Invalid folder: ${slug}`);
	return path.join(FOLDERS, `${slug}.json`);
}

function readFile(slug: string): FolderFile | null {
	try {
		return JSON.parse(fs.readFileSync(fileOf(slug), "utf8")) as FolderFile;
	} catch {
		return null;
	}
}

function writeFile(slug: string, folder: FolderFile): void {
	fs.mkdirSync(FOLDERS, { recursive: true });
	fs.writeFileSync(fileOf(slug), JSON.stringify(folder, null, 2) + "\n");
	emit("chats-changed", {});
}

const conceptNames = (raw: string) => [...new Set(raw.split(",").map((c) => c.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").replace(/^(the|a|an) /, "")).filter(Boolean))];

/** The kinds of experience a lesson can have, by the label its plan text starts with. */
export const EXPERIENCE_KINDS = ["Run", "Data", "Look", "Instrument", "By hand"] as const;
const experienceKind = (text: string) => EXPERIENCE_KINDS.find((k) => text.toLowerCase().startsWith(`${k.toLowerCase()}:`));

/** What is wrong with a plan, in words the planner can act on. Checks the addresses and absolute paths it cites. */
export async function courseProblems(plan: string, fetchLike: typeof fetch = fetch, libs?: string): Promise<string[]> {
	const lessons = parseLessons(plan);
	if (lessons.length === 0) return ["No lessons found. One line per lesson, columns separated by a bar with a space on each side."];
	const problems: string[] = [];
	const kinds = lessons.map((l) => experienceKind(l.experience));
	lessons.forEach((l, i) => {
		if (!l.concepts.length) problems.push(`${l.id}: the concepts column is empty.`);
		if (!kinds[i]) problems.push(`${l.id}: the experience must start with one of ${EXPERIENCE_KINDS.map((k) => `"${k}:"`).join(", ")}.`);
		if (kinds[i] === "Look" && !/https?:\/\//.test(l.experience)) problems.push(`${l.id}: a Look experience is a real page, so it must give its full https:// address. A script is Run.`);
		if (libs) {
			for (const lib of ["scipy", "sympy", "pandas", "torch"]) {
				if (!libs.includes(lib) && new RegExp(`\\b${lib}\\b`, "i").test(l.experience)) problems.push(`${l.id}: ${lib} is not installed and nothing can be installed. The Python here has: ${libs}.`);
			}
		}
	});
	if (lessons.length >= 5 && !kinds.includes("Look")) {
		problems.push("No lesson sends them to see anything real outside the app. Give at least one lesson a Look experience: a real article, visualization, tool or dataset that shows this idea, with its full address.");
	}
	if (lessons.length >= 5 && new Set(kinds.filter(Boolean)).size < 3) {
		problems.push("Almost every experience is the same kind. Ask what would mean the most for each idea, and use at least 3 different kinds across the course.");
	}
	for (let i = 3; i < kinds.length; i++) {
		if (kinds[i] && kinds[i] === kinds[i - 1] && kinds[i] === kinds[i - 2] && kinds[i] === kinds[i - 3]) {
			problems.push(`${lessons[i - 3]!.id} to ${lessons[i]!.id} are all "${kinds[i]}". Change at least one.`);
			break;
		}
	}
	const text = lessons.map((l) => l.experience).join("\n");
	for (const p of new Set(text.match(/\b[A-Za-z]:\\[^\s,;`"')]+/g) ?? [])) {
		const clean = p.replace(/[.:]\d*$/, "").replace(/\.$/, "");
		if (!fs.existsSync(clean)) problems.push(`The path ${clean} does not exist.`);
	}
	for (const url of new Set(text.match(/https?:\/\/[^\s,;`"')\]]+/g) ?? [])) {
		try {
			const res = await fetchLike(url, { redirect: "follow", signal: AbortSignal.timeout(12_000), headers: { "User-Agent": "learning-app-link-check" } });
			// A site refusing automated clients says nothing about the page, so only "gone" counts.
			if (res.status === 404 || res.status === 410) problems.push(`${url} does not exist (${res.status}). Find the real address with research.`);
		} catch {
			problems.push(`${url} could not be reached. Find a working address with research.`);
		}
	}
	return problems;
}

/** The plan text as lessons. A line without at least an id and a title is prose, not a lesson. */
export function parseLessons(plan: string | undefined, progress: FolderFile["progress"] = {}): FolderLesson[] {
	return (plan ?? "").split("\n").flatMap((line) => {
		// A column break is a bar with a space on each side, so math keeps its |x| and \\|A\\|.
		const [id, title, requires, hours, concepts, teaches, ...experience] = line.split(/\s\|\s/).map((s) => s.trim());
		if (!id || !title) return [];
		const state = own(progress, id);
		return [{
			id,
			title,
			requires: (requires ?? "").split(/[,\s]+/).filter((r) => r && !/^(none|-)$/i.test(r)),
			hours: hours ?? "",
			concepts: conceptNames(concepts ?? ""),
			teaches: teaches ?? "",
			experience: experience.join(" | "),
			status: state?.status ?? ("todo" as const),
			...(state?.note ? { note: state.note } : {}),
			...(state?.chatId ? { chatId: state.chatId } : {}),
		}];
	});
}

/** The first unfinished lesson whose prerequisites are done, else the first unfinished one. */
function nextLesson(lessons: readonly FolderLesson[]): string | undefined {
	const done = new Set(lessons.filter((l) => l.status === "done").map((l) => l.id));
	const open = lessons.filter((l) => l.status !== "done");
	return (open.find((l) => l.requires.every((r) => done.has(r))) ?? open[0])?.id;
}

/** A v2 plan's lessons as the folder shows them: the module's lessons, or the module itself until it has any. */
function lessonsOfPlan(plan: CoursePlan, progress: FolderFile["progress"] = {}): FolderLesson[] {
	return plan.modules.flatMap((m) => {
		const hours = (min: number) => String(Math.round(min / 6) / 10);
		const planned = m.lessons?.length ? m.lessons : [{ id: m.id, title: m.title, skills: m.skills.map((s) => s.id), plannedMin: m.skills.reduce((a, s) => a + s.plannedMin, 0) }];
		return planned.map((l) => {
			const state = own(progress, l.id);
			const skills = m.skills.filter((s) => l.skills.includes(s.id));
			return {
				id: l.id,
				title: l.title,
				requires: l.id === planned[0]!.id ? m.requires : [planned[planned.indexOf(l) - 1]!.id],
				hours: hours(l.plannedMin),
				concepts: [...new Set(skills.flatMap((s) => s.concepts))],
				teaches: m.brief.tieTogether,
				experience: m.brief.wayIn,
				status: state?.status ?? ("todo" as const),
				...(state?.note ? { note: state.note } : {}),
				...(state?.chatId ? { chatId: state.chatId } : {}),
			};
		});
	});
}

function summarize(slug: string, f: FolderFile): FolderSummary {
	const v2 = f.planVersion === 2 ? readPlanFile(slug) : null;
	const lessons = v2 ? lessonsOfPlan(v2, f.progress) : parseLessons(f.plan, f.progress);
	return {
		slug,
		title: f.title,
		...(f.name?.trim() ? { name: f.name.trim() } : {}),
		kind: lessons.length > 0 ? "course" : "topic",
		...(f.goal ? { goal: f.goal } : {}),
		...(f.why ? { why: f.why } : {}),
		...(f.hoursPerDay ? { hoursPerDay: f.hoursPerDay } : {}),
		// Rule 45: dates belong to StudyFlow. A date typed by hand in an older version is not shown or used.
		...(f.examDate && f.examSource === "studyflow" ? { examDate: f.examDate, examSource: "studyflow" as const } : {}),
		...(f.studyflowCourse ? { studyflowCourse: f.studyflowCourse } : {}),
		...(f.studyflowCode ? { studyflowCode: f.studyflowCode } : {}),
		...(f.studyflowOrigin ? { studyflowOrigin: f.studyflowOrigin } : {}),
		...(f.pendingRename ? { pendingRename: f.pendingRename } : {}),
		lessons,
		done: lessons.filter((l) => l.status === "done").length,
		...(nextLesson(lessons) ? { next: nextLesson(lessons) } : {}),
	};
}

export function getFolder(slug: string): FolderSummary | null {
	const f = readFile(slug);
	return f ? summarize(slug, f) : null;
}

/** The saved v2 plan only (a v1 text plan is not converted): what a refit may rewrite. */
export function savedPlan(slug: string): CoursePlan | null {
	const f = readFile(slug);
	return f?.planVersion === 2 ? readPlanFile(slug) : null;
}

/** The course's plan as v2: the saved one, or the v1 text plan converted on the fly (not saved). */
export function getPlan(slug: string): CoursePlan | null {
	const f = readFile(slug);
	if (!f) return null;
	if (f.planVersion === 2) {
		const saved = readPlanFile(slug);
		if (saved) return saved;
	}
	const lessons = parseLessons(f.plan, f.progress);
	if (!lessons.length) return null;
	return planFromLessons({ slug, title: f.title, ...(f.goal ? { goal: f.goal } : {}), ...(f.examDate && f.examSource === "studyflow" ? { examDate: f.examDate } : {}), lessons });
}

/** Saves a v2 plan and points the folder at it. An invalid plan throws, with the problems in words. */
export function savePlan(slug: string, plan: CoursePlan): void {
	const f = readFile(slug);
	if (!f) throw new Error(`No course named ${slug}.`);
	writeCoursePlan(slug, f, plan);
}

function writeCoursePlan(slug: string, folder: FolderFile, plan: CoursePlan): void {
	const problems = validatePlan(plan);
	if (problems.length) throw new Error(`The plan is not valid:\n${problems.map((p) => `- ${p}`).join("\n")}`);
	writePlanFile(slug, plan);
	copyMappedEvidence(slug, plan);
	const { plan: _v1, ...rest } = folder;
	writeFile(slug, { ...rest, planVersion: 2 });
}

/** Creates or rewrites a course from a v2 plan; lesson progress, exam date and StudyFlow links are kept. */
export function writeCourseV2(course: { title: string; goal?: string; hoursPerDay?: number; why?: string; plan: CoursePlan; designChatId?: string }): string {
	const slug = slugForTitle(course.title);
	const before = readFile(slug);
	const designChatId = course.designChatId ?? before?.designChatId;
	const folder: FolderFile = {
		...(before ?? {}),
		title: course.title.trim(),
		goal: course.goal ?? course.plan.goal.statement,
		...(course.hoursPerDay ? { hoursPerDay: course.hoursPerDay } : {}),
		...(course.why ? { why: course.why } : {}),
		...(designChatId ? { designChatId } : {}),
		progress: before?.progress ?? {},
	};
	writeCoursePlan(slug, folder, { ...course.plan, course: slug });
	return slug;
}

/**
 * A course as the learner means one: a folder with a lesson plan, or one linked to a StudyFlow course (lessons are planned per
 * session now, so a linked course has no static plan and its `kind` reads "topic"; 11 Nov: the companion then saw "No courses yet").
 */
export const isCourseFolder = (f: Pick<FolderSummary, "kind" | "studyflowCode" | "studyflowCourse">): boolean => folderRole(f) === "course";

export function listFolders(): FolderSummary[] {
	if (!fs.existsSync(FOLDERS)) return [];
	return fs.readdirSync(FOLDERS)
		.filter((f) => f.endsWith(".json"))
		.flatMap((f) => {
			const slug = f.slice(0, -5);
			const folder = readFile(slug);
			return folder ? [summarize(slug, folder)] : [];
		})
		.sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * A course folder by what a model or the learner calls it: its slug, title, full name or StudyFlow code, exactly; else a title or full
 * name that holds the words or is held in them ("Matrix Computations" for MATRIS when its full name is kept). Courses only.
 */
export function findCourseFolder(q: string): FolderSummary | undefined {
	const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const n = norm(q);
	if (!n) return undefined;
	const all = listFolders().filter(isCourseFolder);
	const names = (f: FolderSummary) => [f.title, f.name].filter((x): x is string => Boolean(x)).map(norm).filter(Boolean);
	return all.find((f) => f.slug === q.trim() || names(f).includes(n) || [f.studyflowCode, f.studyflowCourse].some((c) => c && norm(c) === n))
		?? all.find((f) => names(f).some((x) => x.includes(n) || n.includes(x)));
}

/** Returns the folder's slug, creating an empty folder if none has this title. */
export function ensureFolder(title: string): string {
	const slug = slugForTitle(title);
	if (!readFile(slug)) writeFile(slug, { title: title.trim() });
	return slug;
}

/** A folder named by its slug (if it exists) or by a title (created if new). */
export function ensureFolderSlug(slugOrTitle: string): string {
	const raw = slugOrTitle.trim();
	if (/^[a-z0-9-]+$/.test(raw) && readFile(raw)) return raw;
	if (!raw) throw new Error("A folder is needed.");
	return ensureFolder(raw);
}

/** Stores the course's full name (never StudyFlow's title). Keeps a name already there; true when it wrote one. */
export function setFolderName(slug: string, name: string): boolean {
	const f = readFile(slug);
	const clean = name.trim();
	if (!f || !clean || f.name?.trim()) return false;
	f.name = clean;
	writeFile(slug, f);
	return true;
}

/** Folder details the learner edits: the title, and the exam date that orders review. */
export function updateFolderMeta(slug: string, patch: { title?: string; /** What the course is for, shown at the top of its page (a course of their own: and what was assumed about them). */ goal?: string | null; examDate?: string | null; examSource?: "studyflow"; studyflowCourse?: string | null; studyflowCode?: string | null; studyflowOrigin?: "app"; pendingRename?: { to: string; at: string } | null }): boolean {
	const f = readFile(slug);
	if (!f) return false;
	if (patch.title?.trim()) f.title = patch.title.trim();
	if (patch.goal !== undefined) {
		if (patch.goal?.trim()) f.goal = patch.goal.trim();
		else delete f.goal;
	}
	if (patch.examDate !== undefined) {
		// Only StudyFlow's sync sets it (examSource "studyflow"); a date from anywhere else is ignored.
		if (patch.examDate && patch.examSource === "studyflow" && /^\d{4}-\d{2}-\d{2}$/.test(patch.examDate)) {
			f.examDate = patch.examDate;
			f.examSource = "studyflow";
		} else if (patch.examDate && patch.examSource !== "studyflow") {
			// ignored
		} else {
			delete f.examDate;
			// Cleared by hand: StudyFlow may fill it in again.
			delete f.examSource;
		}
	}
	if (patch.studyflowCourse !== undefined) {
		if (patch.studyflowCourse) f.studyflowCourse = patch.studyflowCourse.toUpperCase();
		else delete f.studyflowCourse;
	}
	if (patch.studyflowCode !== undefined) {
		if (patch.studyflowCode) f.studyflowCode = patch.studyflowCode.toUpperCase();
		else delete f.studyflowCode;
	}
	if (patch.studyflowOrigin) f.studyflowOrigin = patch.studyflowOrigin;
	if (patch.pendingRename !== undefined) {
		if (patch.pendingRename) f.pendingRename = patch.pendingRename;
		else delete f.pendingRename;
	}
	writeFile(slug, f);
	return true;
}

/** Writes or rewrites a course plan; lesson progress is kept. */
export function writeCourse(course: { title: string; goal: string; hoursPerDay: number; why: string; plan: string; designChatId?: string }): string {
	const slug = slugForTitle(course.title);
	const before = readFile(slug);
	const designChatId = course.designChatId ?? before?.designChatId;
	writeFile(slug, { ...course, ...(designChatId ? { designChatId } : {}), progress: before?.progress ?? {}, ...(before?.name ? { name: before.name } : {}), ...(before?.examDate ? { examDate: before.examDate, ...(before.examSource ? { examSource: before.examSource } : {}) } : {}), ...(before?.studyflowCourse ? { studyflowCourse: before.studyflowCourse } : {}), ...(before?.studyflowCode ? { studyflowCode: before.studyflowCode } : {}), ...(before?.studyflowOrigin ? { studyflowOrigin: before.studyflowOrigin } : {}), ...(before?.pendingRename ? { pendingRename: before.pendingRename } : {}) });
	return slug;
}

export function markLesson(slug: string, lessonId: string, status: "doing" | "done", extra: { note?: string; chatId?: string } = {}): boolean {
	const f = readFile(slug);
	if (!f) return false;
	const before = own(f.progress, lessonId);
	f.progress = {
		...f.progress,
		[lessonId]: {
			status,
			...(extra.note ?? before?.note ? { note: extra.note ?? before?.note } : {}),
			...(extra.chatId ?? before?.chatId ? { chatId: extra.chatId ?? before?.chatId } : {}),
		},
	};
	writeFile(slug, f);
	return true;
}

/** A lesson this chat had open ("doing") but did not finish goes back to not-started: the learner moved on to other work. A finished lesson, or one another chat owns, is left alone. */
export function releaseLesson(slug: string, lessonId: string, chatId: string): boolean {
	const f = readFile(slug);
	const entry = f && own(f.progress, lessonId);
	if (!f || !entry || entry.status !== "doing" || (entry.chatId && entry.chatId !== chatId)) return false;
	const { [lessonId]: _released, ...rest } = f.progress ?? {};
	f.progress = rest;
	writeFile(slug, f);
	return true;
}

/** Removes the folder and its plan. The caller moves its sessions out first. */
export function deleteFolder(slug: string): boolean {
	try {
		fs.unlinkSync(fileOf(slug));
		emit("chats-changed", {});
		return true;
	} catch {
		return false;
	}
}

/**
 * The rules for a course-design session, added to the system prompt on every turn. `index` is the learner model's concept index
 * (server/learner-model.ts conceptIndex): what they already have is what the model says they showed (held or familiar), and what they
 * only said is listed apart, as said, never as held.
 */
export function plannerContext(index: ReadonlyMap<string, ConceptSummary>, libs: string): string {
	// Capped: the ones they hold best first. The rest is a mind_search away.
	const rank = { solid: 0, familiar: 1, claim: 2, unknown: 3 } as const;
	const all = [...index.values()].filter((c) => c.known && c.known.level !== "unknown").sort((a, b) => rank[a.known!.level] - rank[b.known!.level] || a.name.localeCompare(b.name));
	const known = all.slice(0, 60).map((c) => `${c.name} (${levelTag(c.known!)})`);
	if (all.length > known.length) known.push(`and ${all.length - known.length} more: use mind_search for a name`);
	return [
		"# This session designs a course",
		"You are the course designer. Sonnet teaches the course later, working only from what you save here, so make the plan complete enough to teach from.",
		"- Find how far they want to go, and test the foundations it needs, as the probe says, then call `course_write`. Start the course at the deepest gap found, even if that is far below the topic they named, and end at their target. The course's folder is created and this session is filed in it.",
		"- These rules override anything earlier about plan maps: do not call `plan_init`, and do not teach any lesson here.",
		"- Present the plan and take changes by rewriting it with `course_write`. When they are happy, tell them to press Start in the course's folder.",
		"- The learner reads the plan, so write every field of it to them as \"you\". Do not assume their gender, whatever pronouns these instructions use.",
		`- Scripts in the app run on a Python that has: ${libs}. Nothing can be installed, so design around that.`,
		...(known.length
			? [`- Concepts the learner already has in other subjects (held = shown in judged answers, familiar = shown in part or outside the app, said, not shown = only their word: test it before you build on it). Reuse these exact names for the same idea, and record every true connection to the new course with \`concept_link\`, including the exact correspondence: ${known.join(", ")}`]
			: []),
	].join("\n");
}

/** The assessment a course was designed from: its design session's probe_done, read back from that session. */
export function courseAssessment(slug: string): { chatId: string; title?: string; summary?: string; strands: { strand: string; assessment: string }[] } | undefined {
	const chatId = readFile(slug)?.designChatId;
	if (!chatId || !/^[\w-]+$/.test(chatId)) return undefined;
	try {
		const chat = JSON.parse(fs.readFileSync(path.join(PATHS.chats, `${chatId}.json`), "utf8")) as { title?: string; messages?: { role?: string; content?: unknown }[] };
		for (const m of [...(chat.messages ?? [])].reverse()) {
			if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
			for (const part of m.content as { type?: string; name?: string; arguments?: { assessment?: { summary?: string; strands?: { strand: string; assessment: string }[] } } }[]) {
				const a = part.type === "toolCall" && part.name === "probe_done" ? part.arguments?.assessment : undefined;
				if (a && (a.summary || a.strands?.length)) return { chatId, ...(chat.title ? { title: chat.title } : {}), ...(a.summary ? { summary: a.summary } : {}), strands: a.strands ?? [] };
			}
		}
	} catch { /* no such session any more */ }
	return undefined;
}

/** The concepts a lesson rests on: those of the lessons it requires. */
export function lessonPrerequisites(slug: string, lessonId: string): string[] {
	const lessons = getFolder(slug)?.lessons ?? [];
	const lesson = lessons.find((l) => l.id === lessonId);
	return [...new Set((lesson?.requires ?? []).flatMap((id) => lessons.find((l) => l.id === id)?.concepts ?? []))];
}

/** True when anything is recorded about the lesson's own concepts: a note of theirs or a review. */
export function lessonHasEvidence(slug: string, lessonId: string, sessions: readonly ConceptSession[]): boolean {
	const lesson = getFolder(slug)?.lessons.find((l) => l.id === lessonId);
	if (!lesson) return true;
	const index = conceptCatalog(sessions);
	return lesson.concepts.some((c) => { const e = index.get(c); return Boolean(e && (e.notes.length || e.review)); });
}

/** What a session inside a folder must know, added to the system prompt on every turn. */
export function folderContext(record: { folder?: string; lesson?: string; concepts?: string[] }, chatId: string, sessions: readonly ConceptSession[], hasRunbook = false): string | undefined {
	const slug = record.folder;
	const folder = slug ? getFolder(slug) : null;
	if (!folder || !slug) return undefined;
	const assessed = courseAssessment(slug);
	const others = sessions.filter((s) => s.folder === slug && s.id !== chatId);
	const lessons = folder.lessons.map((l) =>
		`- ${l.id} | ${l.title} | ${l.status}${l.id === folder.next ? " | NEXT" : ""}${l.teaches ? ` | ${l.teaches}` : ""}${l.experience ? ` | experience: ${l.experience}` : ""}${l.note ? ` | how it went: ${l.note}` : ""}`);
	const lesson = folder.lessons.find((l) => l.id === record.lesson);
	const asked = lesson ? others.filter((s) => s.atLesson === lesson.id).map((s) => `- ${s.title}`) : [];
	// The learner's own course documents: the teacher reads them with its file tools and teaches from them.
	const docs = listDocs(slug).map((d) => `- "${d.title}" (${d.kind === "note" ? "their own note" : d.kind.toUpperCase()}, ${d.sections} ${d.kind === "pptx" ? "slides" : d.kind === "pdf" ? "pages" : "sections"}${d.lang === "sv" ? ", in Swedish" : ""}): ${docTextPath(d.id)}`);
	return [
		`# This session is inside the folder "${shownCourseName(folder)}"`,
		...(folder.goal ? [`Goal: ${folder.goal}`] : []),
		...(lessons.length ? [`The course (course title for course_mark: "${folder.title}"):`, ...lessons] : ["This folder has no lesson plan: it groups related questions."]),
		...(others.length ? ["Other sessions in this folder:", ...others.map((s) => `- ${s.title}${s.atLesson ? ` (asked during ${s.atLesson})` : ""}`)] : []),
		...(assessed ? [`Assessment (from the session that designed this course${assessed.title ? `, "${assessed.title}"` : ""}): ${[assessed.summary, ...assessed.strands.slice(0, 4).map((s) => `${s.strand}: ${s.assessment}`)].filter(Boolean).join(" | ").slice(0, 900)}`] : []),
		...(lesson ? [`This session teaches ${lesson.id}: ${lesson.title}. Its concepts: ${lesson.concepts.join(", ")}.`] : []),
		...(asked.length ? ["Questions they asked while on this lesson; build on them:", ...asked] : []),
		...(docs.length ? ["Their course documents for this folder, as text files you can read with your file tools. Teach from these: use the course's own notation, examples and order, cite the page, and say when you go beyond them. The student studies in English; explain Swedish material in English and give the Swedish term once.", ...docs] : []),
		"",
		// Finding out their level is the opening principle's (shared/13-opening.md, docs/design/opening-policy.md): only when the next
		// decision turns on it, in the open or inside-the-work form. Nothing here may say "do not test them" or override it (12 Nov).
		"In this folder:",
		"- Never ask them to approve a plan or to confirm what you are about to do.",
		"- Tag this session early with `session_concepts`, reusing names already in use.",
		...(hasRunbook ? ["- This lesson has a plan in your context, and it runs the lesson: the lesson is already marked `doing`, so do not call `course_mark` or `plan_init`, and do not check anything with a round of questions."] : [
		"- If they ask for a lesson, call `mind_read`, mark it `doing` with `course_mark`, call `plan_init` with a small map of just this lesson (the questions need its node ids), and start the first section in that same turn (one section, then one activity, then wait). Do not present the map as a proposal.",
		"- If they ask a question, call `mind_read` and answer it fully, as a short complete lesson, tied to this subject, to where they are in it, and to what they have said before. Then check it with a question or two (the same small `plan_init` map applies). Do not call it a lesson of the course and do not mark progress.",
		]),
	].join("\n");
}
