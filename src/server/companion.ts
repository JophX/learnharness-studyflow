/**
 * The companion's data (docs/design/COMPANION_CHAT.md): gathers what the pure context needs from StudyFlow's cached
 * reads, the course folders, the concept index, the retention plan and the session list. Reads only; StudyFlow is
 * never written. Never waits for StudyFlow: the last good reading answers while a fresh one is on its way.
 */
import { markMaterialAsked, materialAsked } from "../store/material-asks.ts";
import { plansForCourse } from "./course-plans.ts";
import { appLinkHref, appLinkMarkdown, companionContext, materialGap, weekSnapshot, describeRange, isAppLink, notAnsweringNote, plannedHours, PLANNED_HOURS_NOTE, ymd, type CalBlock, type CompanionCourse, type CompanionInput, type LinkSpec } from "../core/companion.ts";
import { getFolder, isCourseFolder, listFolders } from "../store/folders.ts";
import { profileBlock } from "../core/profile.ts";
import { getProfile } from "../store/learner.ts";
import { preferencesBlock } from "../store/learner-memory.ts";
import { retrievedContext } from "../store/learner-facts.ts";
import { coreNotes } from "../store/learner-memory.ts";
import { stores } from "./stores.ts";
import { shownCourseName } from "../core/course-name.ts";
import { conceptIndex } from "./learner-model.ts";
import { levelTag } from "../core/learner-model.ts";
import { retentionFor } from "./retention.ts";
import { todayConcepts } from "./concept-slim.ts";
import { studyNextQuick } from "./study-next.ts";
import { listDocs, reviewQueue } from "./library.ts";
import { readingPlaces } from "../store/reading.ts";
import type { CompanionTodayContext } from "../agent/tools/companion-today.ts";
import { checkStudyflowEpoch, studyflowQuick, studyflowRange, studyflowRangeFor, studySessions, type StudyflowBlock, type StudyflowWork } from "./studyflow.ts";
import { studiedInStudyflow } from "./studyflow-progress.ts";
import { historyWindowsText } from "./studyflow-relay.ts";
import { materialsLine, materialsSummary, lookUpText, deliverableNote, type LookUpAsk } from "./look-up.ts";
import { recallAll } from "../store/learner-facts.ts";

/** The concept index as the learner model knows it: the companion's every word on what they hold comes from here. */
const conceptMap = () => conceptIndex(stores.chatStore.listChats());

/** Everything the companion has been told, as the pure context's input. Injectable for tests. */
export interface CompanionSources {
	range: () => Promise<{ blocks: readonly StudyflowBlock[]; stale: boolean; connected: boolean; down?: { lastOkAt: string } }>;
	work: () => readonly StudyflowWork[];
	/** Minutes StudyFlow counted beyond this app's sessions (its ledger, deduped); absent in tests = none. */
	studiedThere?: (sinceIso: string) => Promise<readonly { dayMs: number; course: string; minutes: number }[]>;
	/** The calendar's past days [fromMs, toMs) with how each block stands (the plain read holds today only); null = not read in time. Absent in tests = none. */
	past?: (fromMs: number, toMs: number) => Promise<readonly StudyflowBlock[] | null>;
}

/** Days of the calendar's past the companion is given with every turn (planned vs done, per course). */
export const COMPANION_PAST_DAYS = 14;

const live: CompanionSources = {
	range: () => studyflowRange(new Date(), 6000),
	work: () => studyflowQuick().value?.work ?? [],
	studiedThere: (since) => studiedInStudyflow(since),
	// stale-while-revalidate (studyflowRangeFor): a read of these days within the last two minutes answers at once; the first one
	// waits a few seconds at most and goes on in the background, so the next turn has it.
	past: async (fromMs, toMs) => {
		const r = await Promise.race([studyflowRangeFor(fromMs, toMs).catch(() => null), new Promise<null>((res) => setTimeout(() => res(null), 6000))]);
		return r && !r.error ? r.blocks : null;
	},
};

const toCal = (b: StudyflowBlock): CalBlock => ({
	id: b.id, title: b.title, course: b.course, startMs: b.startMs, endMs: b.endMs, durationMin: b.durationMin, kind: b.kind,
	...(b.taskId ? { taskId: b.taskId } : {}), ...(b.done ? { done: true } : {}), ...(b.reflection ? { reflection: b.reflection } : {}),
});

export function courseName(code: string): string {
	const f = listFolders().find((x) => [x.studyflowCode, x.studyflowCourse].some((c) => c?.toUpperCase() === code.toUpperCase()));
	return f ? shownCourseName(f) : code;
}

function courses(now: Date): CompanionCourse[] {
	const index = conceptMap();
	const plan = retentionFor(index, now);
	const fading = [...plan.due, ...plan.fading];
	return listFolders().filter(isCourseFolder).map((f) => {
		const mine = [...index.values()].filter((c) => (c.folders ?? []).includes(f.slug));
		const next = f.lessons.find((l) => l.id === f.next);
		return {
			slug: f.slug, title: shownCourseName(f), ...(f.studyflowCode ?? f.studyflowCourse ? { code: f.studyflowCode ?? f.studyflowCourse } : {}),
			...(f.examDate ? { examDate: f.examDate.slice(0, 10) } : {}),
			lessonsDone: f.done, lessonsTotal: f.lessons.length, ...(next ? { nextLesson: next.title } : {}),
			...(materialsSummary(f.slug) ? { materials: materialsSummary(f.slug) } : {}),
			docCount: listDocs(f.slug).length, oldExams: listDocs(f.slug).filter((d) => d.role === "old_exam" || d.role === "exam_solutions").length,
			...((): { plans?: CompanionCourse["plans"] } => { const plans = plansForCourse(f.slug); return plans.length ? { plans } : {}; })(),
			shaky: mine.filter((c) => c.state === "shaky").map((c) => c.name),
			held: mine.filter((c) => c.known?.level === "solid").map((c) => c.name),
			saidOnly: mine.filter((c) => c.known?.level === "claim").map((c) => c.name),
			fading: fading.filter((i) => mine.some((c) => c.name === i.name)).map((i) => i.name),
		};
	});
}

export async function companionInput(now = new Date(), src: CompanionSources = live): Promise<CompanionInput> {
	const range = await src.range();
	// The plain read is today's stream only; the days before it are read from StudyFlow too, so "last week" is seen, not guessed.
	const today0 = new Date(now); today0.setHours(0, 0, 0, 0);
	const pastFrom = new Date(today0); pastFrom.setDate(pastFrom.getDate() - COMPANION_PAST_DAYS);
	const earlier = range.connected && src.past ? await src.past(pastFrom.getTime(), today0.getTime()).catch(() => null) : null;
	const have = new Set(range.blocks.map((b) => b.id));
	const blocks = [...(earlier ?? []).filter((b) => !have.has(b.id) && b.startMs < today0.getTime() && b.kind !== "other"), ...range.blocks];
	const codeOf = (slug?: string) => { const f = slug ? listFolders().find((x) => x.slug === slug) : undefined; return f?.studyflowCode ?? f?.studyflowCourse; };
	const sessions = studySessions(new Date(now.getTime() - 30 * 86_400_000).toISOString());
	const titleOf = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	return {
		now, connected: range.connected, stale: range.stale,
		...(range.down && Number.isFinite(Date.parse(range.down.lastOkAt)) ? { down: { lastOkAt: Date.parse(range.down.lastOkAt) } } : {}),
		blocks: blocks.map(toCal),
		work: src.work().map((w) => ({ taskId: w.taskId, course: w.course, title: w.title, ...(w.remainingHours !== undefined ? { remainingHours: w.remainingHours } : {}), ...(w.daysLeft !== undefined ? { daysLeft: w.daysLeft } : {}), ...(w.dueAtMs !== undefined ? { dueAtMs: w.dueAtMs } : {}), ...(w.kind ? { kind: w.kind } : {}) })),
		studied: [
			...sessions.map((s) => ({ atMs: Date.parse(s.at), minutes: s.minutes, label: s.label, ...((s.studyflow?.course ?? codeOf(s.folder)) ? { course: s.studyflow?.course ?? codeOf(s.folder)! } : {}), ...(s.studyflow?.blockId ? { blockId: s.studyflow.blockId } : {}), ...(s.studyflow?.taskId ? { taskId: s.studyflow.taskId } : {}) })),
			...(await (src.studiedThere?.(new Date(now.getTime() - 30 * 86_400_000).toISOString()) ?? Promise.resolve([])).catch(() => [])).map((t) => ({ atMs: t.dayMs + 12 * 3_600_000, minutes: t.minutes, label: courseName(t.course), course: t.course, source: "studyflow" as const })),
		],
		courses: courses(now),
		materialAsked: materialAsked(),
		recent: stores.chatStore.listChats().filter((c) => c.kind !== "companion" && !c.planner).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8)
			.map((c) => ({ title: c.title, ...(c.folder && titleOf.get(c.folder) ? { course: titleOf.get(c.folder)! } : {}), atMs: Date.parse(c.updatedAt) })),
		courseName,
		deliverable: deliverableNote,
	};
}

/** The most the companion is shown from the long tail of memory; it plans across courses, so a little less than a lesson. */
export const COMPANION_LATELY_CHARS = 1000;

/** The text the companion's system prompt carries each turn. */
export async function companionContextFor(now = new Date(), src: CompanionSources = live, chatId?: string, messages?: readonly unknown[]): Promise<string> {
	let input = await companionInput(now, src);
	const thread = messages ?? (chatId ? stores.chatStore.getChat(chatId)?.messages : undefined) ?? [];
	const talk = recentTalk(thread, "user", 3);
	input = { ...input, talk };
	// A gap not tied to an exam in the conversation counts as asked once its line is shown (a real turn only, never a preview).
	// A gap about the exam being discussed is marked only when the reply really asked: the next turn sees it in the companion's last words.
	if (chatId) {
		const gap = materialGap(input.courses, input.materialAsked ?? [], now, talk);
		if (gap) {
			const said = ASKED_FOR_FILES.test(recentTalk(thread, "assistant", 1));
			if (said || !gap.asking) markMaterialAsked(gap.key);
			if (said) input = { ...input, materialAsked: [...(input.materialAsked ?? []), gap.key] };
		}
	}
	return [profileBlock(coreNotes(), preferencesBlock(now)), retrievedContext((chatId ? stores.chatStore.getChat(chatId) : undefined) ?? undefined, now, chatId, getProfile(), COMPANION_LATELY_CHARS) || undefined, companionContext(input)].filter(Boolean).join("\n\n---\n\n");
}

/** Days ahead within which an exam counts as near for the teacher's old-exams line. */
const EXAM_NEAR_DAYS = 30;

/**
 * State for the TEACHER (11 Nov: four runs of an exam-anxious lesson never asked for old exams, with a prompt bullet): one line
 * when the lesson's course has no old exams on file, its exam is near or their words mention it, and the ask has not been made.
 * The same gap, key and "said" rule as the companion's (materialGap, material-asks.ts): whoever asks first, the other does not repeat it.
 * Marks the ask made once the teacher's last message mentions old/past exams. Never throws; "" when there is nothing to say.
 */
export function oldExamsLineFor(slug: string | undefined, messages: readonly unknown[], now: Date = new Date()): string {
	try {
		const f = slug ? getFolder(slug) : undefined;
		if (!f || !slug || !isCourseFolder(f) || !f.examDate) return "";
		const docs = listDocs(slug);
		const course: CompanionCourse = { slug, title: shownCourseName(f), ...(f.studyflowCode ?? f.studyflowCourse ? { code: f.studyflowCode ?? f.studyflowCourse } : {}), examDate: f.examDate.slice(0, 10), lessonsDone: 0, lessonsTotal: 0, docCount: docs.length, oldExams: docs.filter((d) => d.role === "old_exam" || d.role === "exam_solutions").length, shaky: [], fading: [] };
		if (course.oldExams) return "";
		// Their words name the course implicitly: the lesson is in it. materialGap then sets `asking` when they mention the exam.
		const talk = `${recentTalk(messages, "user", 3)} ${f.title}`;
		const gap = materialGap([course], materialAsked(), now, talk);
		if (!gap) return "";
		if (ASKED_FOR_FILES.test(recentTalk(messages, "assistant", 1))) { markMaterialAsked(gap.key); return ""; }
		const days = (Date.parse(`${gap.examDate}T00:00:00`) - now.getTime()) / 86_400_000;
		if (!gap.asking && !(days <= EXAM_NEAR_DAYS)) return "";
		return `- Old exams: none on file for ${f.title} (exam ${gap.examDate}); ask for them once in this lesson, in a clause, and go on. Do not push or repeat it.`;
	} catch { return ""; }
}

/** The companion's words that make the material ask (old exams / add files). */
export const ASKED_FOR_FILES = /\b(?:old|past|previous|earlier) exams?\b|\bexam papers?\b|\badd files\b/i;

/** The text of the last `n` messages of one role, joined. */
export function recentTalk(messages: readonly unknown[], role: "user" | "assistant", n: number): string {
	const out: string[] = [];
	for (let i = messages.length - 1; i >= 0 && out.length < n; i--) {
		const m = messages[i] as { role?: string; content?: unknown };
		if (m.role !== role) continue;
		const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? (m.content as { type?: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ") : "";
		if (text.trim()) out.push(text);
	}
	return out.join(" ");
}

/** "Your workspace" for every session (8 Nov 2026): what the learner has, known before the first word, so the assistant
 * never asks what folders or sessions exist or answers "I don't know what the app has". Short: titles and counts only. */
export function workspaceContextFor(chatId: string, now = new Date()): string {
	try {
		const folders = listFolders();
		const chats = stores.chatStore.listChats().filter((c) => !c.planner);
		const here = chats.find((c) => c.id === chatId);
		const titleOf = new Map(folders.map((f) => [f.slug, shownCourseName(f)]));
		const count = new Map<string, number>();
		for (const c of chats) if (c.folder) count.set(c.folder, (count.get(c.folder) ?? 0) + 1);
		const ago = (iso: string) => { const d = Math.round((now.getTime() - Date.parse(iso)) / 86_400_000); return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`; };
		const lines = ["# Your workspace (what the learner has here; change it with workspace, folder_file, change_setting)"];
		lines.push(`- This session: "${here?.title ?? "new session"}"${here?.folder && titleOf.get(here.folder) ? `, in "${titleOf.get(here.folder)}"` : ", not in a folder yet"}.`);
		lines.push(`- Folders: ${folders.map((f) => `${f.title} (${isCourseFolder(f) ? "course" : "folder"}${f.studyflowCourse ? `, calendar: ${f.studyflowCourse}` : ""}, ${count.get(f.slug) ?? 0} sessions)`).join("; ") || "none yet"}.`);
		const recent = chats.filter((c) => c.id !== chatId && c.kind !== "companion").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
		if (recent.length) lines.push(`- Recent sessions: ${recent.map((c) => `"${c.title}"${c.folder && titleOf.get(c.folder) ? ` (${titleOf.get(c.folder)})` : ""} ${ago(c.updatedAt)}`).join("; ")}.`);
		return lines.join("\n");
	} catch { return ""; }
}

/** "Your week" for every non-companion session; empty when StudyFlow is not connected. Never throws: a failed read is no snapshot. */
export async function weekContextFor(now = new Date(), src: CompanionSources = live, folder?: string): Promise<string> {
	try {
		const f = folder ? listFolders().find((x) => x.slug === folder) : undefined;
		const week = weekSnapshot(await companionInput(now, src), f?.studyflowCode ?? f?.studyflowCourse);
		// "How far can I look": the relay registry's standing windows, so the assistant knows what it can read back.
		return week ? `${week}\n${historyWindowsText()}` : "";
	} catch { return ""; }
}

/**
 * The calendar_range answer for ANY two dates: the range is read from StudyFlow itself (startDateMs/endDateMs, cached per
 * range), so "last week" or "next month" works. Never blocks long: a range not yet read waits for its first answer only.
 */
export async function calendarText(from: string, to: string, src: CompanionSources = live): Promise<string> {
	const a = Date.parse(`${from}T00:00:00`), b = Date.parse(`${to}T00:00:00`);
	const input = await companionInput(new Date(), src);
	if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || b - a > 30 * 86_400_000) return describeRange(input, from, to); // its own plain errors
	// A change made in StudyFlow since the last look drops the caches first (at most one check per 25 s), and an expired range is
	// read again rather than served: the assistant answers from the calendar as it is now.
	await checkStudyflowEpoch().catch(() => false);
	const read = await studyflowRangeFor(a, b + 86_400_000, { fresh: true });
	if (read.error) {
		// Unreadable now: the last reading, said to be one, with when it was seen (F-C-05). Never mixed with a fresh read: after a
		// replan the same work sits in new blocks with new ids, so an id merge would show it twice, in its old place and its new one.
		const note = input.down ? notAnsweringNote(input.down.lastOkAt, input.now) : "StudyFlow isn't answering; this is the last reading, which may be out of date";
		return `${note}. Say that first when you pass any of it on.\n${describeRange(input, from, to)}`;
	}
	const end = b + 86_400_000;
	const blocks = [...read.blocks.map(toCal), ...input.blocks.filter((x) => x.startMs < a || x.startMs >= end)];
	return describeRange({ ...input, blocks }, from, to);
}

// ─── What the companion's tools answer ────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A course by slug, StudyFlow code or (part of) its title. */
export function findCourse(q: string) {
	const n = norm(q);
	if (!n) return undefined;
	const all = listFolders();
	return all.find((f) => f.slug === q || norm(f.title) === n || [f.studyflowCode, f.studyflowCourse].some((c) => c && norm(c) === n))
		?? all.find((f) => norm(f.title).includes(n) || n.includes(norm(f.title)));
}

export function coursePlanText(q: string, input: CompanionInput): string {
	const f = findCourse(q);
	if (!f) throw new Error(`No course matches "${q}". Courses: ${listFolders().filter(isCourseFolder).map((x) => x.title).join("; ") || "none yet"}.`);
	const code = f.studyflowCode ?? f.studyflowCourse;
	const mine = (c: string) => Boolean(code) && c.toUpperCase() === code!.toUpperCase();
	const c = input.courses.find((x) => x.slug === f.slug);
	const L = [`${f.title}${code ? ` [${code}]` : ""}${f.examDate ? `, exam ${f.examDate.slice(0, 10)}` : ""}. ${f.goal ? `Goal: ${f.goal}` : ""}`];
	L.push(f.lessons.length ? `Lessons (${f.done}/${f.lessons.length} done):\n` + f.lessons.map((l) => `- ${l.id}. ${l.title} (${l.hours}h) ${l.status}${f.next === l.id ? " <- next" : ""}${l.note ? ` | ${l.note}` : ""}`).join("\n") : "No lesson plan yet.");
	const material = materialsLine(f.slug);
	if (material) L.push(material);
	const work = input.work.filter((w) => mine(w.course));
	if (work.length) L.push(`Open work in StudyFlow:\n` + work.map((w) => `- ${w.title}${w.daysLeft !== undefined ? `, ${w.daysLeft} days left` : ""}${w.remainingHours !== undefined ? plannedHours(w.remainingHours) : ""} [task ${w.taskId}]`).join("\n") + (work.some((w) => w.remainingHours !== undefined) ? `\n${PLANNED_HOURS_NOTE}` : ""));
	const blocks = input.blocks.filter((b) => mine(b.course) && b.kind !== "other" && b.startMs >= input.now.getTime() - 7 * 86_400_000).sort((a, b) => a.startMs - b.startMs).slice(0, 12);
	if (blocks.length) L.push(`Calendar (last 7 days and ahead):\n` + describeRange({ ...input, blocks }, ymd(blocks[0]!.startMs), ymd(Math.min(blocks[blocks.length - 1]!.startMs, blocks[0]!.startMs + 30 * 86_400_000))));
	if (c?.shaky.length) L.push(`Shaky: ${c.shaky.join(", ")}`);
	if (c?.fading.length) L.push(`Fading: ${c.fading.join(", ")}`);
	L.push(`[course ${f.slug}]`);
	return L.join("\n");
}

/** look_up: the course's documents, earlier sessions and notes, and StudyFlow's task titles, searched in one call (or one page read). An unknown course name is an error that lists the courses. */
export async function lookUpFor(ask: LookUpAsk, chatId?: string, input?: CompanionInput): Promise<string> {
	let folder: string | undefined;
	if (ask.course) {
		const f = findCourse(ask.course);
		if (!f) throw new Error(`No course matches "${ask.course}". Courses: ${listFolders().filter(isCourseFolder).map((x) => x.title).join("; ") || "none yet"}.`);
		folder = f.slug;
	}
	return lookUpText(ask, folder, input ?? await companionInput(), (q) => recallAll(q, new Date(), chatId));
}

export function conceptStateText(name: string, now = new Date()): string {
	const index = conceptMap();
	const n = norm(name);
	const hit = index.get(name.toLowerCase()) ?? [...index.values()].find((c) => norm(c.name) === n || (c.aliases ?? []).some((a) => norm(a) === n))
		?? [...index.values()].find((c) => norm(c.name).includes(n));
	if (!hit) {
		const near = [...index.values()].filter((c) => n.split(" ").some((w) => w.length > 3 && norm(c.name).includes(w))).slice(0, 6).map((c) => c.name);
		throw new Error(`No concept "${name}" in the learner's index.${near.length ? ` Close: ${near.join(", ")}.` : ""}`);
	}
	const titleOf = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	const item = [...retentionFor(index, now).due, ...retentionFor(index, now).upcoming, ...retentionFor(index, now).fading].find((i) => i.name === hit.name);
	return [
		`${hit.name}: ${hit.state}${hit.lastSeen ? `, last seen ${hit.lastSeen.slice(0, 10)}` : ""}.`,
		hit.known ? `What the app knows: ${levelTag(hit.known)} (${hit.known.why}).` : "",
		hit.folders?.length ? `In: ${hit.folders.map((s) => titleOf.get(s) ?? s).join(", ")}.` : "",
		hit.review ? `Review card: due ${hit.review.due.slice(0, 10)}, ${hit.review.reps} reviews, ${hit.review.lapses} lapses${hit.review.recall !== undefined ? `, about ${Math.round(hit.review.recall * 100)}% recall now` : ""}.` : "No review card yet.",
		item ? `Retention: ${item.why}` : "",
		hit.lessons.length ? `Taught in: ${hit.lessons.slice(0, 5).map((l) => `${l.folderTitle} ${l.id} ${l.title} (${l.status})`).join("; ")}.` : "",
		`[concept ${hit.name}]`,
	].filter(Boolean).join("\n");
}

/** A link the learner can press, checked against what exists; an error tells the model what to fix. */
export function resolveLink(spec: LinkSpec, input: CompanionInput): { markdown: string } | { error: string } {
	const err = (error: string) => ({ error });
	const label = spec.label.trim();
	if (!label) return err("A link needs a short label.");
	let s: LinkSpec = { ...spec, label };
	if (spec.kind === "course" || spec.kind === "study" || spec.kind === "catch-up") {
		const f = spec.course ? findCourse(spec.course) : undefined;
		if (!f) return err(`No course matches "${spec.course ?? ""}". Use the course name or code from your context.`);
		const code = f.studyflowCode ?? f.studyflowCourse;
		if (spec.kind === "course") s = { ...s, course: f.slug };
		else {
			if (!code) return err(`${f.title} is not tied to a StudyFlow course, so it has no study link. Offer the course page instead.`);
			s = { ...s, course: code };
			const blk = spec.block ? input.blocks.find((b) => b.id === spec.block) : undefined;
			if (spec.block && !blk) return err(`No calendar block "${spec.block}". Use a block id from your context or calendar_range.`);
			if (spec.kind === "study" && blk) s = { ...s, ...(blk.taskId ? { task: blk.taskId } : {}) };
			if (spec.kind === "catch-up") {
				if (!blk) return err("A catch-up link needs the missed block's id.");
				s = { ...s, minutes: Math.max(10, Math.min(120, Math.round(spec.minutes ?? blk.durationMin ?? 45))), item: { id: blk.id, kind: blk.kind === "lecture" ? "lecture" : "block", title: blk.title, date: ymd(blk.startMs) } };
			}
		}
	} else if (spec.kind === "concept" || spec.kind === "path") {
		const hit = [...conceptMap().values()].find((c) => norm(c.name) === norm(spec.name ?? "") || (c.aliases ?? []).some((a) => norm(a) === norm(spec.name ?? "")));
		if (!hit) return err(`No concept "${spec.name ?? ""}" in the learner's index. Look it up with concept_state first.`);
		s = { ...s, name: hit.name };
	}
	const href = appLinkHref(s);
	if (!href || !isAppLink(href)) return err("That link could not be made from what was given.");
	return { markdown: appLinkMarkdown(label, href) };
}

/** What the Today page reads, for the companion's read-only tools: the same functions /api/review, /api/next, /api/library and /api/concepts?today=1 call. */
export function companionTodayContext(now = () => new Date()): CompanionTodayContext {
	const titleOf = () => { const t = new Map(listFolders().map((f) => [f.slug, f.title])); return (f: string) => t.get(f) ?? f; };
	return {
		review: () => { const r = reviewQueue(undefined, now()); return { due: r.due, later: r.later, exams: r.exams }; },
		next: () => studyNextQuick(6, now()),
		reading: () => {
			const places = readingPlaces();
			return listDocs().filter((d) => places[d.id]).sort((a, b) => places[b.id]!.at.localeCompare(places[a.id]!.at)).slice(0, 5).map((d) => ({ title: d.title, ...places[d.id]! }));
		},
		bridges: () => todayConcepts([...conceptMap().values()], titleOf()).bridges,
		readiness: () => {
			const { concepts } = todayConcepts([...conceptMap().values()], titleOf());
			const name = titleOf();
			return listFolders().flatMap((f) => {
				const mine = concepts.filter((c) => c.folders?.includes(f.slug));
				const n = (state: string) => mine.filter((c) => c.state === state).length;
				return mine.length ? [{ course: name(f.slug), solid: n("solid"), learning: n("learning"), shaky: n("shaky"), planned: n("planned") }] : [];
			});
		},
	};
}
