/**
 * When a lesson plan is prepared (docs/LESSON_ARCHITECTURE.md 3.2): when a lesson ends (the NEXT lesson, ahead of time),
 * on demand from the API, when a lesson starts with none (it waits for it when time allows; when the work is due within
 * hours it is taught on today's path meanwhile and the plan arrives as a steer), and in the background when a plan for
 * upcoming work was written by an older planner prompt. Everything here is fire and forget and never throws into a lesson.
 */
import { blockLabel } from "../../core/block-title.ts";
import { dueWithinHours } from "../../core/assistance.ts";
import { evidenceFromTranscript } from "../../core/bkt.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { Runbook } from "../../core/contracts/runbook.ts";
import { buildLessonStartSteer } from "../../core/contracts/jobs.ts";
import { blockLessonId, lessonIdForTopic } from "../../core/runbook-shape.ts";
import { lastLearnerWords } from "../../core/start-studying.ts";
import { chatStore } from "../../store/chats.ts";
import { getFolder, getPlan } from "../../store/folders.ts";
import { appendRunbookLog, readRunbook, readRunbookByKey, readRunbookIndex, usableRunbook } from "../../store/runbooks.ts";
import { adoptRunbook } from "../lesson-map.ts";
import { planFactFor } from "../opening-facts.ts";
import { buildLabsOf } from "./demo-adapter.ts";
import { KIT_VERSION, PROMPT_VERSION } from "./evidence.ts";
import { planSaved, prepareRunbook, type PrepareOutcome } from "./index.ts";
import { prepareNextStep, type NextStepOutcome } from "./next-step.ts";
import { noteFailureShown, plannerRuns, runLive } from "./status.ts";
import type { TopicSeed } from "../../core/topic-seed.ts";

const ID = /^[a-z0-9][a-z0-9_-]*$/i;

export interface PrepareRequest { course: string; lesson?: string; topic?: string; title?: string; blockMinutes?: number; mode?: "normal" | "urgent"; buildLabs?: boolean; /** An urgent plan: what the conversation has covered so far (history.md). */ soFar?: string; /** Why it is wanted, for the log. */ reason?: string; /** An exam-style session (a mock exam or re-exam): reaches the planner as lesson.json kind. */ kind?: "exam"; /** Where a topic of their own came from (seed.md, topic-path.ts). */ origin?: TopicSeed }

/** The planner seam: tests replace it so no trigger ever reaches a live model. */
let planner: (req: PrepareRequest) => Promise<PrepareOutcome> = prepareLesson;
let stepper: typeof prepareNextStep = prepareNextStep;
export function setPlannerForTests(p?: (req: PrepareRequest) => Promise<PrepareOutcome>, step?: typeof prepareNextStep): void { planner = p ?? prepareLesson; stepper = step ?? prepareNextStep; urgentTried.clear(); autoTried.clear(); waits.clear(); }
/** Triggers are on unless switched off (LH_LESSON_PLAN=off); under the test runner only when a test installed its own planner. */
export const triggersOn = (): boolean => process.env.LH_LESSON_PLAN !== "off" && (planner !== prepareLesson || process.env.NODE_ENV !== "test");
/** Auto-prepare is "next lesson only" (the learner's choice); LH_AUTO_PREPARE=off turns the automatic triggers T1-T3 off. */
const autoPrepare = (): boolean => process.env.LH_AUTO_PREPARE !== "off";
/** A prepared runbook that nobody taught from stops counting as "ahead" after this long. */
const AHEAD_MS = 48 * 3600_000;
/** An automatic trigger leaves a lesson whose last run failed alone this long: each try is a whole Opus run. A lesson's
 *  start and the API still ask at once (the planner's own 10-minute backoff applies). */
export const AUTO_RETRY_MS = 6 * 3600_000;

/** Prepares one lesson's plan (and builds its labs when it has new ones). Resolves with the outcome; never throws. */
export async function prepareLesson(req: PrepareRequest): Promise<PrepareOutcome> {
	const folder = getFolder(req.course);
	const lessonOfFolder = req.lesson ? folder?.lessons.find((l) => l.id === req.lesson) : undefined;
	const topic = req.topic?.trim() || lessonOfFolder?.teaches || lessonOfFolder?.title || folder?.title || req.course;
	const lesson = req.lesson ?? lessonIdForTopic(topic);
	if (!ID.test(req.course) || !ID.test(lesson)) return { status: "failed", error: `Invalid course or lesson id: ${req.course}/${lesson}`, problems: [], attempts: 0 };
	return prepareRunbook({
		course: req.course, lesson, topic, title: req.title ?? lessonOfFolder?.title ?? topic,
		...(req.blockMinutes ? { blockMinutes: req.blockMinutes } : {}),
		...(req.mode ? { mode: req.mode } : {}),
		...(req.soFar ? { soFar: req.soFar } : {}),
		...(req.reason ? { reason: req.reason } : {}),
		...(req.kind ? { kind: req.kind } : {}),
		...(req.origin ? { origin: req.origin } : {}),
		afterSave: req.buildLabs === false ? undefined : async (rb) => {
			for (const o of await buildLabsOf(rb)) appendRunbookLog(req.course, lesson, { event: "lab", lab: o.id, status: o.status, ...(o.status === "rejected" ? { reason: o.reason.slice(0, 400) } : {}) });
		},
	});
}

/** The planner prompt or the lab kit changed since this runbook was written: it is re-prepared ahead of the work it serves. */
export const outdated = (rb: Runbook): boolean => rb.provenance?.promptVersion !== PROMPT_VERSION || rb.provenance?.kitVersion !== KIT_VERSION;
const refreshReason = (rb: Runbook): string => rb.provenance?.promptVersion !== PROMPT_VERSION ? `prompt version ${rb.provenance?.promptVersion ?? "?"} → ${PROMPT_VERSION}` : `lab kit ${rb.provenance?.kitVersion ?? "?"} → ${KIT_VERSION}`;

/** True when the course already holds a prepared plan for a lesson other than `target` that is neither done nor being taught: one is enough ahead. */
export function planAhead(course: string, target: string, now = Date.now()): boolean {
	const f = getFolder(course);
	const taught = new Set((f?.lessons ?? []).filter((l) => l.status !== "todo").map((l) => l.id));
	return Object.entries(readRunbookIndex(course)).some(([lesson, e]) => lesson !== target && !taught.has(lesson)
		&& (e.status === "ready" || e.status === "opening-ready" || (e.status === "preparing" && runLive(e, course, lesson)))
		&& now - Date.parse(e.at ?? "") < AHEAD_MS);
}

const autoTried = new Map<string, number>();
/**
 * Prepares `lesson` for `course` ahead of time unless one other lesson is already ahead, and at most once an hour per lesson;
 * a lesson whose last run failed waits AUTO_RETRY_MS. `refresh`: the lesson already has a plan, written by an older prompt;
 * re-preparing it adds no plan ahead, so the one-ahead rule does not apply. Fire and forget.
 */
function prepareAhead(req: PrepareRequest & { lesson: string }, now = Date.now(), refresh = false): boolean {
	try {
		if (!triggersOn() || !autoPrepare() || (!refresh && planAhead(req.course, req.lesson, now))) return false;
		const k = `${req.course}/${req.lesson}`;
		if (now - (autoTried.get(k) ?? -Infinity) < 3600_000) return false;
		const e = readRunbookIndex(req.course)[req.lesson];
		if (e?.error && now - Date.parse(e.at) < AUTO_RETRY_MS) return false;
		autoTried.set(k, now);
		void planner({ ...req, mode: "normal" }).catch(() => undefined);
		return true;
	} catch { return false; }
}

/** T1. A lesson was reported: prepare the course's next one (the first lesson not done and not this one). Fire and forget. */
export function prepareNextLesson(folder: string, justFinished: string): void {
	try {
		const f = getFolder(folder);
		if (!f) return;
		const done = new Set(f.lessons.filter((l) => l.status === "done").map((l) => l.id));
		done.add(justFinished);
		const open = f.lessons.filter((l) => !done.has(l.id));
		const next = open.find((l) => l.requires.every((r) => done.has(r))) ?? open[0];
		if (!next) return;
		prepareAhead({ course: folder, lesson: next.id, title: next.title });
	} catch { /* a lesson's end never fails on this */ }
}

/** True when a companion chat (no lesson) saw activity in the last 15 minutes: the planner stays out of the way of a conversation. */
function conversationActive(now: number): boolean {
	try { return chatStore.listChats().some((c) => c.kind === "companion" && !c.lesson && now - Date.parse(c.updatedAt) < 15 * 60_000); } catch { return false; }
}

const WITHIN_MS = 36 * 3600_000;
interface BlockLike { title: string; course: string; startMs: number; endMs?: number; kind: string; isPast?: boolean; done?: boolean; folder?: string }

/**
 * T2. A StudyFlow refresh: EVERY study block in the next 36 hours gets its plan ahead (12 Nov: the first block of a course was
 * prepared and the day's other two never were). A course with lesson pages prepares its next lesson once; a course without them
 * prepares each block under the id a lesson for the block or its task uses (blockLessonId). A plan an older planner prompt wrote
 * is re-prepared; a failed one is retried (after AUTO_RETRY_MS) and kept in the app's status while it stays failed.
 * Quiet moments only: never while a companion chat is active, and never while another plan is being written (one run at a time,
 * which keeps the background model gate and its memory limit unloaded); the next refresh takes the next block.
 */
/** True when the last refresh left a block of the day without a plan only because a run was going or the learner was talking. */
let pending = false;
export const plansPending = (): boolean => pending;
export function onStudyflowRefresh(blocks: readonly BlockLike[], now = Date.now()): number {
	let started = 0;
	pending = false;
	try {
		const quiet = !conversationActive(now) && plannerRuns().length === 0;
		const seen = new Set<string>();
		for (const b of [...blocks].sort((x, y) => x.startMs - y.startMs)) {
			// Past is read from the clock: the cached flag goes stale during the day.
			const over = b.endMs !== undefined ? b.endMs <= now : b.startMs < now - 15 * 60_000;
			if (b.kind !== "study" || b.isPast || b.done || !b.folder || over || b.startMs > now + WITHIN_MS) continue;
			const f = getFolder(b.folder);
			if (!f) continue;
			const next = f.lessons.find((l) => l.id === f.next);
			const topic = blockLabel(b.title, b.course).title;
			const req = next ? { course: b.folder, lesson: next.id, title: next.title } : { course: b.folder, lesson: blockLessonId(b.title, b.course), title: topic, topic };
			const id = `${req.course}/${req.lesson}`;
			if (seen.has(id)) continue;
			seen.add(id);
			const ready = usableRunbook(req.course, req.lesson);
			if (ready && !outdated(ready)) continue;
			const entry = readRunbookIndex(req.course)[req.lesson];
			if (entry?.status === "failed" && entry.error) noteFailureShown(req.course, req.lesson, req.title, entry.error, now);
			if (!quiet || started > 0) { pending = true; continue; } // seen, but not started now: it is not silent, the next quiet refresh takes it
			// A plan on disk that is stale (its refresh failed or was cut off) is still a plan.
			const onDisk = ready ?? readRunbook(req.course, req.lesson);
			// Each of the day's blocks needs its own plan, so the one-ahead rule does not apply.
			if (prepareAhead(onDisk && outdated(onDisk) ? { ...req, reason: refreshReason(onDisk) } : req, now, true)) started++;
		}
	} catch { /* a refresh never fails on this */ }
	return started;
}

/** T3. A course was first touched (its setup finished, or its know-check ended): its first lesson, when it has lessons. */
export function courseFirstTouched(course: string): boolean {
	try {
		const f = getFolder(course);
		const first = f?.lessons.find((l) => l.id === f.next) ?? f?.lessons.find((l) => l.status !== "done");
		if (first) return prepareAhead({ course, lesson: first.id, title: first.title });
		const mod = getPlan(course)?.modules[0];
		return mod ? prepareAhead({ course, lesson: mod.id, title: mod.title }) : false;
	} catch { return false; }
}

const urgentTried = new Set<string>();
/** Two graded answers or eight minutes: a topic born in a conversation has taken hold (T6). */
export const HOLD_ANSWERS = 2;
export const HOLD_MS = 8 * 60_000;

type UrgentRecord = Pick<ChatRecord, "folder" | "lesson" | "runbook" | "messages" | "title"> & { kind?: string; planner?: unknown; planLesson?: string; planCourse?: string; exam?: boolean };

/** The course key a chat's plan lives under: its folder, else (a topic of no course) the key pinned at its start (topic-path.ts TOPIC_HOME). */
export const planHome = (record: { folder?: string; planCourse?: string }): string | undefined => record.folder ?? record.planCourse;

/** The id a topic session's plan lives under: the one pinned at its start, else (a session from before pinning) its title's. */
export const topicPlanId = (record: { planLesson?: string; title?: string }): string => record.planLesson ?? lessonIdForTopic(record.title ?? "");

/**
 * Does this chat need its plan now? "course": a lesson of the course with no runbook (T5, at once). "topic": a topic lesson born in
 * a conversation that has taken hold (T6). "wait": a topic lesson that has not yet. "no": anything else (a companion chat never plans).
 */
export function urgentDecision(record: UrgentRecord, now = Date.now()): "course" | "topic" | "wait" | "no" {
	const home = planHome(record);
	if (!home || record.runbook || record.kind === "companion" || record.kind === "practice" || record.planner) return "no";
	if (record.lesson && record.folder) return usableRunbook(record.folder, record.lesson) ? "no" : "course";
	const started = record.messages.findIndex((m) => (m as { details?: { start?: unknown } }).details?.start === "lesson");
	if (started < 0 || !(record.planLesson || record.title?.trim())) return "no";
	if (usableRunbook(home, topicPlanId(record))) return "no";
	const answered = evidenceFromTranscript(record.messages.slice(started)).length;
	const at = Number((record.messages[started] as { timestamp?: unknown }).timestamp);
	return answered >= HOLD_ANSWERS || (Number.isFinite(at) && at > 0 && now - at >= HOLD_MS) ? "topic" : "wait";
}

const textOf = (m: { content?: unknown }): string => {
	const c = m.content;
	if (typeof c === "string") return c;
	if (!Array.isArray(c)) return "";
	return c.map((p) => (p?.type === "text" ? String(p.text ?? "") : p?.type === "toolCall" && p.name === "send_to_user" ? String(p.arguments?.message ?? "") : "")).filter(Boolean).join("\n");
};

/** What this lesson has covered so far, for the planner's history.md: both sides' words in order, clipped to the latest. */
export function lessonSoFar(messages: readonly unknown[], max = 3500): string {
	const lines: string[] = [];
	for (const raw of messages) {
		const m = raw as { role?: string; content?: unknown; details?: { start?: unknown } };
		if (m.role !== "user" && m.role !== "assistant") continue;
		const t = textOf(m).replace(/\s+/g, " ").trim();
		if (t && m.details?.start !== "lesson") lines.push(`${m.role === "user" ? "Learner" : "Teacher"}: ${t}`);
	}
	const all = lines.join("\n");
	return all.length <= max ? all : `…${all.slice(all.length - max + 1)}`;
}

/** The chat is still on this lesson: the same folder, and the same course lesson or the same pinned plan id. */
function stillOn(chatId: string, folder: string, lesson: string, kind: "course" | "topic"): boolean {
	const live = chatStore.getChat(chatId);
	return Boolean(live && planHome(live) === folder && (kind === "course" ? live.lesson === lesson : !live.lesson && topicPlanId(live) === lesson));
}

/** A plan that lands while the lesson is already being taught: the chat takes its map with the opening and the covered steps
 *  done, SILENTLY. It never starts a turn of its own (a question to the learner may be open); it shapes the teacher's next turn,
 *  after the learner's answer, and the card tells the teacher the conversation came first (runbook-context LATE_PLAN_LINE).
 *  Nothing when the chat moved on or already has a plan. */
function adoptLate(chatId: string, folder: string, lesson: string, kind: "course" | "topic", rb: Runbook): Promise<void> | undefined {
	if (!stillOn(chatId, folder, lesson, kind) || !adoptRunbook(chatStore, chatId, rb)) return undefined;
	return Promise.resolve();
}

/**
 * T5/T6: a lesson chat with no plan asks for one, once per process and chat. The teacher keeps teaching meanwhile; when the plan arrives
 * the chat takes its map with the opening and the covered steps done, and the teacher is told by an invisible steer. Fire and forget.
 * A chat whose start is waiting for its plan is left to that wait.
 */
export function urgentPlanFor(chatId: string, record: UrgentRecord, now = Date.now()): boolean {
	try {
		if (!triggersOn() || !planHome(record) || waits.has(chatId) || record.exam) return false; // a mock exam gets no plan: the paper on screen is the exam
		const decision = urgentDecision(record, now);
		if (decision !== "course" && decision !== "topic") return false;
		const lesson = decision === "course" ? record.lesson! : topicPlanId(record);
		const k = `${chatId}:${record.folder}/${lesson}`;
		if (urgentTried.has(k)) return false;
		urgentTried.add(k);
		// The plan's id is pinned now, so a retitle while it is written cannot lose it.
		if (decision === "topic" && !record.planLesson) { try { chatStore.patchChat(chatId, { planLesson: lesson }); } catch { /* the title still names it */ } }
		const folder = planHome(record)!;
		void planner({ course: folder, lesson, mode: "urgent", soFar: lessonSoFar(record.messages), ...(decision === "topic" ? { topic: record.title, title: record.title } : {}), ...(record.exam ? { kind: "exam" as const } : {}) }).then((out) => {
			if (out.status !== "generated" && out.status !== "cached") return;
			return adoptLate(chatId, folder, lesson, decision, out.runbook);
		}).catch(() => undefined);
		return true;
	} catch { return false; /* the lesson goes on without a plan */ }
}

/**
 * T8 (12 Nov opening policy, move 4): their level was just found out (a scoped probe_next stopped, or they ended it). A plan for what
 * comes next that was not written on evidence (planFact: none, prepared or stale) is written again now, from what they showed, and
 * taken silently when it lands; until then the teacher teaches the first hard part at the level they showed. A fitted plan is left as
 * written, and so is a plan already under way (the next-step writer moves it with them). Once per chat and lesson; fire and forget.
 */
export function planFromEvidence(chatId: string): "asked" | "fitted" | "no" {
	try {
		const rec = chatStore.getChat(chatId);
		if (!rec || !triggersOn() || rec.exam) return "no";
		const home = planHome(rec);
		if (!home) return "no";
		if (rec.runbook?.done.some((d) => d !== "opening")) return "no";
		if (planFactFor(rec).state === "fitted") return "fitted";
		const fromKey = rec.runbook ? rec.runbook.key.slice(rec.runbook.key.indexOf("/") + 1) : undefined;
		const lesson = rec.lesson ?? fromKey ?? rec.planLesson ?? (rec.folder ? rec.atLesson ?? getFolder(rec.folder)?.next : undefined);
		if (!lesson) return "no";
		const k = `fit:${chatId}:${home}/${lesson}`;
		if (urgentTried.has(k)) return "no";
		urgentTried.add(k);
		const kind: "course" | "topic" = rec.lesson ? "course" : "topic";
		const topic = kind === "topic" ? { topic: rec.title, title: rec.title } : {};
		void planner({ course: home, lesson, mode: "urgent", soFar: lessonSoFar(rec.messages), reason: "fitted to what they just showed", ...topic }).then((out) => {
			if (out.status !== "generated" && out.status !== "cached") return;
			const live = chatStore.getChat(chatId);
			if (!live || planHome(live) !== home || live.runbook?.done.some((d) => d !== "opening")) return;
			// The unfitted plan it may carry is put down first; the fitted one is taken silently, like any plan that lands mid-lesson.
			if (live.runbook) chatStore.patchChat(chatId, { runbook: undefined });
			adoptRunbook(chatStore, chatId, out.runbook);
		}).catch(() => undefined);
		return "asked";
	} catch { return "no"; }
}

/**
 * T7 (stage 2 of the plan): a chat on a stage-1 plan prepares its next step while the current one is taught. With `at` on a step
 * that is prepared, the first step of the outline (the one after it) is written now; with `at` on an outline step (a plan that
 * moved faster than the preparer), that step is. At most one run per step (next-step.ts); nothing for a chat with no plan or a
 * full one. Fire and forget; returns the step asked for, for tests.
 */
export function reachStep(record: { folder?: string; runbook?: { key: string; at: string }; messages: readonly unknown[] }): Promise<NextStepOutcome> | undefined {
	try {
		if (!triggersOn() || !record.runbook || !record.folder) return undefined;
		const rb = readRunbookByKey(record.runbook.key);
		const outline = rb?.outline;
		if (!rb || rb.stage === "full" || !outline?.length) return undefined;
		const target = outline.find((o) => o.id === record.runbook!.at) ?? outline[0]!;
		const k = record.runbook.key.indexOf("/");
		const course = record.runbook.key.slice(0, k);
		const lesson = record.runbook.key.slice(k + 1);
		return stepper({ course, lesson, stepId: target.id, soFar: lessonSoFar(record.messages) }).catch((e): NextStepOutcome => ({ status: "failed", error: String(e) }));
	} catch { return undefined; }
}

// ─── T4: a lesson starts ────────────────────────────────────────────────────

/** A lesson waits this long, silently, for the first stage of its plan (the opening and the first step, under ~4,000 tokens);
 *  then it starts without one and takes the plan when it lands. */
export const PLAN_WAIT_MAX_MS = 0;

/** What the teacher is told when the plan failed: one plain line, then the lesson goes on without it. */
export const PLAN_FAILED_TEXT = "Before anything else, say one plain line to me, in these words: \"I could not prepare this one. We start without it.\" Then start the lesson as you would without a plan. ";

/** The chats whose start waits for its plan (globalThis-backed: the Study route and the chat route are different entries). */
const waits: Map<string, { course: string; lesson: string; since: number }> = ((globalThis as typeof globalThis & { __lhPlanWaits?: Map<string, { course: string; lesson: string; since: number }> }).__lhPlanWaits ??= new Map());
export const waitingForPlan = (chatId: string): boolean => waits.has(chatId);

type Steer = ReturnType<typeof buildLessonStartSteer>;
export interface LessonStart {
	chatId: string;
	course: string;
	/** The plan's id: a course lesson's id, or the topic session's pinned planLesson. */
	lesson: string;
	kind: "course" | "topic";
	title: string;
	topic?: string;
	/** A mock exam or re-exam: the planner is told to write an exam-style session (kind: "exam"). */
	exam?: boolean;
	/** Hours until the work this lesson serves is due (the calendar's, or their own word when sooner); undefined with nothing dated. */
	hoursLeft?: number;
	/** The start steer's text, from the learner's last words at the moment it is sent. */
	startText: (carry: string | undefined) => string;
	/** A start in a chat that had another target before needs an id of its own. */
	again?: string;
	/** Puts the runbook's position on the record (from where they left it, or the start); false when it cannot. */
	attach: (rb: Runbook) => boolean;
	/** The first steer (the start's own queue): sent at once with a plan, or when the silent wait ends. */
	queue: (steer: Steer) => void;
	/** Unused since the start went silent (every start steer goes through `queue`); callers may still pass it. */
	send?: (steer: Steer) => void;
	/** How long the start waits for its plan (PLAN_WAIT_MAX_MS); a topic of their own waits longer (TOPIC_PLAN_WAIT_MS). */
	waitMs?: number;
	/** Where a topic of their own came from (seed.md): the chat it started in. */
	origin?: TopicSeed;
}

const note = (course: string, lesson: string, entry: Record<string, unknown>) => { try { appendRunbookLog(course, lesson, entry); } catch { /* the log is for reading later */ } };
const carryOf = (chatId: string) => lastLearnerWords(chatStore.getChat(chatId)?.messages ?? []);

/**
 * How a lesson starts (10 Nov, the user: a lesson must not start teaching without its plan when time allows). With a plan to
 * teach from (prepared ahead), it starts on it. Without one, it waits silently for the first stage of the plan (no wait line: the learner sees nothing, the lesson starts on the plan the
 * moment it is saved). After PLAN_WAIT_MAX_MS it starts on an older plan for it, else without one (a plan that lands later is
 * adopted); after a failure it starts without one and the teacher says so in one plain line. One planner run: never a second. Only work due within hours
 * starts at once with no plan (teach first, plan later: T5/T6). Never throws; returns the path taken.
 */
export function startWithPlan(s: LessonStart): "planned" | "waiting" | "unplanned" {
	const begin = (q: (st: Steer) => void, prefix = "", again = s.again) => q(buildLessonStartSteer(s.chatId, `${prefix}${s.startText(carryOf(s.chatId))}`, again));
	try {
		const ready = usableRunbook(s.course, s.lesson);
		if (ready && s.attach(ready)) { begin(s.queue); return "planned"; }
		if (!triggersOn() || dueWithinHours(s.hoursLeft) || s.exam === true) {
			// Due within hours: no waiting. A plan on disk that is being refreshed (or whose refresh failed) is still this task's plan.
			const older = readRunbook(s.course, s.lesson);
			if (older && s.attach(older)) { begin(s.queue); return "planned"; }
			begin(s.queue);
			// A mock exam asks for no plan at all (11 Nov): the paper on screen is the exam and the mock-exam purpose doctrine carries the marking; a plan landing later would hold a different paper.
			if (s.exam === true) note(s.course, s.lesson, { event: "lesson-started", chat: s.chatId, plan: "none", why: "mock exam: no plan asked for" });
			return "unplanned";
		}
		// A silent wait: nothing is said to the learner, and nothing starts until the first stage of the plan is saved or the wait ends.
		waits.set(s.chatId, { course: s.course, lesson: s.lesson, since: Date.now() });
		// The start's own run is the one run: urgentPlanFor (T5) must not ask a second planner run for the same chat and lesson.
		urgentTried.add(`${s.chatId}:${s.course}/${s.lesson}`);
		note(s.course, s.lesson, { event: "lesson-waits", chat: s.chatId });
		const asked = planSaved(s.course, s.lesson, () => planner({ course: s.course, lesson: s.lesson, title: s.title, ...(s.topic ? { topic: s.topic } : {}), ...(s.exam ? { kind: "exam" as const } : {}), ...(s.origin ? { origin: s.origin } : {}), mode: "urgent", reason: "a lesson is waiting for it" }));
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), s.waitMs ?? PLAN_WAIT_MAX_MS); timer.unref?.(); });
		void Promise.race([asked, late]).then((r) => {
			clearTimeout(timer);
			waits.delete(s.chatId);
			const live = chatStore.getChat(s.chatId);
			if (!live || live.runbook || !stillOn(s.chatId, s.course, s.lesson, s.kind)) return; // moved on, or it has a plan already
			if (r !== "late" && "runbook" in r && s.attach(r.runbook)) { begin(s.queue); return; }
			// No plan in time: an older plan for this lesson, when there is one, is better than none.
			const older = readRunbook(s.course, s.lesson);
			const failed = r !== "late" && "failed" in r;
			const why = r === "late" ? "not ready in time" : "failed" in r ? r.failed : "could not be attached";
			note(s.course, s.lesson, { event: "lesson-started", chat: s.chatId, plan: older ? "older" : "none", why: why.slice(0, 200) });
			if (older && s.attach(older)) { begin(s.queue); return; }
			begin(s.queue, failed ? PLAN_FAILED_TEXT : "");
			if (r === "late") void asked.then((done) => { if ("runbook" in done) return adoptLate(s.chatId, s.course, s.lesson, s.kind, done.runbook); }).catch(() => undefined);
		}).catch(() => { waits.delete(s.chatId); });
		return "waiting";
	} catch {
		waits.delete(s.chatId);
		try { begin(s.queue); } catch { /* the wake is the start's own; nothing more to do */ }
		return "unplanned";
	}
}
