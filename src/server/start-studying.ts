/**
 * start_studying, the server half (the companion's commit tool): the learner said yes to something specific, so THIS
 * conversation becomes that work. It is filed under the course, loses its companion kind (so the record makes it the teacher's:
 * core/chat-role.ts, no synthetic probe_done since 12 Nov), is retitled quietly, and the teacher's start is queued through the
 * same wake the lesson start uses. The next turn is composed from the record, so it is the teacher with the course loaded.
 * No new session, no link, nothing for the learner to press.
 */
import { shownCourseName } from "../core/course-name.ts";
import type { CatchUp } from "../core/catch-up.ts";
import { blockLabel } from "../core/block-title.ts";
import { studyflowCodeOf } from "../core/studyflow-tie.ts";
import { isMissed, ymd, type CompanionInput } from "../core/companion.ts";
import { lessonStartText } from "../core/contracts/chat.ts";
import { buildLessonStartSteer } from "../core/contracts/jobs.ts";
import { contentWords, lastLearnerWords, asksForExam, matchLesson, resolveNamed, resolveOpenLesson, type NamedCandidate, START_STUDYING_ACK, studyTitle, topicStartText, examStartText, type StartStudyingSpec } from "../core/start-studying.ts";
import { chatStore } from "../store/chats.ts";
import { getFolder, getPlan, isCourseFolder, listFolders, markLesson, releaseLesson } from "../store/folders.ts";
import { blockLessonId, lessonIdForTopic, taskLessonId } from "../core/runbook-shape.ts";
import { statedHoursLeft } from "../core/assistance.ts";
import { servedWork } from "../core/session-brief.ts";
import type { Runbook, RunbookState } from "../core/contracts/runbook.ts";
import { visibleLines } from "../core/transcript-text.ts";
import { stepRecords } from "../store/step-records.ts";
import { isExamPlan, readResume, readRunbook, saveResume, splitKey, usableRunbook } from "../store/runbooks.ts";
import { initialRunbookState } from "./runbook-context.ts";
import { startWithPlan } from "./lesson-plan/triggers.ts";
import { onTopicPath, TOPIC_HOME } from "./lesson-plan/topic-path.ts";
import { topicSeed, type TopicSeed } from "../core/topic-seed.ts";
import { bindCatchUp, folderForCourse } from "./catch-up.ts";
import { markSwitch } from "./compaction.ts";
import { findCourse } from "./companion.ts";
import { deliverJobResult } from "./jobs.ts";

/** The model-facing answer to a start for work this chat is already bound to: nothing changes, no wake, no entry messages. */
export const ALREADY_ON_THIS = "Already on this: studying that has already started in this conversation. Nothing was changed. Carry on with the work and say nothing about switching.";

type Queue = (steer: ReturnType<typeof buildLessonStartSteer>) => void;
type Rec = NonNullable<ReturnType<typeof chatStore.getChat>>;
const defaultQueue: Queue = (s) => void deliverJobResult(s).catch((err) => console.error("[start_studying] start queueing failed:", err));

/** A StudyFlow title ("Deep Work · CG: Project: Learn: OpenGL") as a person reads it ("OpenGL"); never the raw string. */
const readable = (title: string, course?: string) => blockLabel(title, course ?? "").title;
const retitle = (chatId: string, title: string) => { chatStore.renameChat(chatId, title.replace(/\s+/g, " ").trim().slice(0, 120) || "Study"); };

/** Leave the companion: from here on the record is an ordinary teaching session. */
const leaveCompanion = (chatId: string) => chatStore.patchChat(chatId, { kind: "teach" });

/** Close the target a teacher chat has now, before it is bound to another: the old lesson stops being "doing" (back to not-started;
 *  a finished one stays done), and every field that described the old target is cleared. The messages stay: it is one conversation. */
function closeTarget(chatId: string, rec: Rec) {
	if (rec.folder && rec.lesson) releaseLesson(rec.folder, rec.lesson, chatId);
	if (rec.runbook) { try { saveResume(rec.runbook); } catch { /* the position is a convenience, never a reason to refuse the move */ } }
	chatStore.patchChat(chatId, { runbook: undefined, lesson: undefined, atLesson: undefined, planLesson: undefined, planCourse: undefined, exam: undefined, studyflow: undefined, catchUp: undefined, purpose: undefined });
	chatStore.setFolder(chatId, null);
}

/** One continuous person (11 Nov): a lesson already started in ANOTHER chat of this learner is continued, never restarted. The
 *  runbook state of the most recently touched other chat on the SAME runbook (key and version) that got past its first step. */
export function progressElsewhere(chatId: string, rb: Runbook): { chat: string; state: RunbookState } | undefined {
	try {
		const first = rb.steps[0]?.id;
		let best: { chat: string; state: RunbookState; at: string } | undefined;
		for (const c of chatStore.listChats()) {
			const s = c.id === chatId ? undefined : chatStore.getChat(c.id)?.runbook; // the summary carries no runbook state
			if (!s || s.key !== rb.key || s.version !== rb.version || !rb.steps.some((x) => x.id === s.at)) continue;
			if (!s.done.some((d: string) => d !== "opening") && !s.skipped.length && s.at === first) continue;
			if (!best || c.updatedAt > best.at) best = { chat: c.id, state: s, at: c.updatedAt };
		}
		return best ? { chat: best.chat, state: best.state } : undefined;
	} catch { return undefined; }
}

/** The one line that tells the teacher where the learner stopped in the earlier chat: the step they were on, how many are done,
 *  and the step records they left there (the titles of the closed steps). Empty when nothing is inherited. */
export function stoppedLine(chatId: string, course: string, lessonId: string): string {
	try {
		const rb = readRunbook(course, lessonId);
		const from = rb ? progressElsewhere(chatId, rb) : undefined;
		if (!rb || !from) return "";
		const at = rb.steps.find((s) => s.id === from.state.at);
		const closed = stepRecords({ chat: from.chat }).filter((r) => r.node !== "opening").map((r) => r.title);
		const did = closed.length ? ` Steps they closed there: ${[...new Set(closed)].join("; ")}.` : "";
		// What they chose and said there (their picks and typed answers, newest last), so the lesson builds on THEIR choices, never on a default.
		const lines = visibleLines(chatStore.getChat(from.chat)?.messages ?? []);
		const said: string[] = [];
		lines.forEach((l, i) => { if (l.who === "answer" || l.who === "learner") { const q = l.who === "answer" ? lines.slice(0, i).reverse().find((x) => x.who === "card")?.text.replace(/^\w+:\s*/, "").slice(0, 90) : undefined; said.push(`${q ? `(${q}) ` : ""}"${l.text.slice(0, 160)}"`); } });
		const chose = said.length ? ` What they chose and said there, newest last (build on these, never on a default of yours): ${said.slice(-6).join(" | ")}.` : "";
		return `This lesson was already started in an earlier conversation and is continued here, never restarted: the learner stopped at the step "${at?.title ?? from.state.at}" (${from.state.done.filter((d) => d !== "opening").length} of ${rb.steps.length} steps done).${did} Open at that step with one line saying where they stopped; do not redo earlier steps.${chose} `;
	} catch { return ""; }
}

/** Put a lesson's runbook on the chat: from the saved position (`resume`) when the learner left it before, else from the start.
 *  Whether the start waits for a plan, or goes on without one, is lesson-plan/triggers.ts startWithPlan. */
export function attachPlan(chatId: string, course: string, lessonId: string, rb: Runbook): boolean {
	try {
		if (!splitKey(rb.key) || !rb.steps.length) return false;
		const saved = progressElsewhere(chatId, rb)?.state ?? readResume(course, lessonId);
		const state = saved && saved.version === rb.version && rb.steps.some((s) => s.id === saved.at)
			? { ...saved, done: [...new Set([...saved.done, "opening"])] }
			: initialRunbookState(rb);
		chatStore.patchChat(chatId, { runbook: state });
		return true;
	} catch { return false; /* no plan, no harm */ }
}

/** Hours until the work this start serves is due: its own task's date, else the course's dated work its names point at
 *  (servedWork); what the learner said about time counts when it is sooner. Undefined when nothing is dated. */
export function hoursLeftFor(input: CompanionInput, messages: readonly unknown[], taskId: string | undefined, code: string | undefined, names: (string | undefined)[]): number | undefined {
	const now = input.now.getTime();
	const own = taskId ? input.work.find((w) => w.taskId === taskId) : undefined;
	const ownDue = own ? (own.dueAtMs ?? (own.daysLeft !== undefined ? now + own.daysLeft * 86_400_000 : undefined)) : undefined;
	const due = ownDue ?? servedWork(input.work.filter((w) => !code || w.course === code), names, now)?.dueAtMs;
	const calendar = due !== undefined ? Math.max(0, (due - now) / 3_600_000) : undefined;
	const said = statedHoursLeft(messages, now);
	return said === undefined ? calendar : calendar === undefined ? said : Math.min(said, calendar);
}

/** How long a topic of their own waits for its plan before the first reply: not at all (12 Nov opening policy, "never wait, never
 *  gate": the first reply needs no plan; the sandbox's topic start took 204 s). Its plan, with the research pass, is asked for at once
 *  and taken silently when it lands; the first reply answers and finds out what the plan's start turns on. */
export const TOPIC_PLAN_WAIT_MS = 0;

/** Where a topic of their own came from, for its planner (seed.md): this conversation, as it stands at the start. */
export function chatOrigin(chatId: string, topic: string, focus?: string): TopicSeed | undefined {
	try {
		const rec = chatStore.getChat(chatId);
		if (!rec) return undefined;
		return topicSeed({ topic, ...(focus ? { focus } : {}), ...(rec.title ? { chatTitle: rec.title } : {}), chatId, lines: visibleLines(rec.messages), detours: rec.runbook?.detours ?? [] });
	} catch { return undefined; }
}

/** The tool's answer: the lesson starts now, whatever the plan's state (nothing waits for a plan). */
const ackFor = (_path: ReturnType<typeof startWithPlan>) => ({ text: START_STUDYING_ACK });

/** Is the target already this chat's own? A second start for the same work changes nothing. */
const sameTarget = (rec: Rec, slug: string | undefined, lessonId: string | undefined, topic: string | undefined) =>
	rec.kind !== "companion" && (rec.folder ?? undefined) === slug && (rec.lesson ?? undefined) === lessonId && !rec.catchUp
	&& (lessonId !== undefined || (topic !== undefined && (rec.title === topic || rec.title === studyTitle(topic))));

/** What a learner's words may point at in one course: its open StudyFlow work and its plan's lessons. Prepared plans are NOT here: they are
 *  named by the companion through start_studying's `plan` key, never guessed from words (11 Nov). */
export function namedInCourse(slug: string, words: string, input: Pick<CompanionInput, "work">): NamedCandidate | undefined {
	const slugOf = (code: string) => findCourse(code)?.slug ?? folderForCourse(code);
	const work = input.work.filter((w) => slugOf(w.course) === slug);
	const cands: NamedCandidate[] = [];
	for (const w of work) cands.push({ kind: "work", lesson: taskLessonId(w.title, w.course), labels: [w.title] });
	for (const l of getFolder(slug)?.lessons ?? []) cands.push({ kind: "plan", lesson: l.id, labels: [l.title] });
	const f = getFolder(slug);
	return resolveOpenLesson(words, cands, [f?.title, f?.studyflowCourse, f?.studyflowCode, slug].filter(Boolean).join(" "));
}

export function startStudying(chatId: string, spec0: StartStudyingSpec, input: CompanionInput, send: Queue = defaultQueue): { text: string } | { error: string } {
	let spec = spec0;
	const err = (error: string) => ({ error });
	const rec = chatStore.getChat(chatId);
	if (!rec) return err("This conversation is gone.");
	if (rec.kind === "practice" || rec.planner) return err("This conversation is not a lesson, so it cannot move to other work.");
	// What came before this binding is compacted at the wake's turn start when it is large (server/compaction.ts markSwitch).
	const before = rec.messages.length;
	const carry = lastLearnerWords(rec.messages);
	const queue: Queue = (steer) => { markSwitch(chatId, before); send(steer); };
	const moving = rec.kind !== "companion"; // a teacher chat rebinds: the old target is closed first
	const again = moving ? String(Date.now()) : undefined;
	const close = () => { if (moving) closeTarget(chatId, rec); };
	// A mock exam or re-exam is a session of its own: never matched to a lesson, block or task by shared words (11 Nov: "make me a fake exam" opened an unrelated lesson).
	// An existing plan named by key (from the companion's context) is that plan: continued where the learner stopped, or reused.
	let pinnedPlan: string | undefined;
	let planTitle: string | undefined;
	let planIsExam = false;
	if (spec.plan) {
		const k = splitKey(spec.plan) ?? (spec.course ? splitKey(`${findCourse(spec.course)?.slug ?? ""}/${spec.plan}`) : undefined);
		const rb = k ? usableRunbook(k.course, k.lesson) : null;
		if (!k || !rb || !getFolder(k.course)) return err(`No plan "${spec.plan}". Use a plan key exactly as listed in your context, or leave plan out to start something new.`);
		pinnedPlan = k.lesson; planTitle = rb.lesson.title; planIsExam = isExamPlan(k.course, k.lesson);
		spec = { ...spec, course: k.course };
	}
	// A plan decides whether this is an exam; otherwise the model's flag or their words do.
	const exam = pinnedPlan ? planIsExam : (spec.exam ?? asksForExam([spec.topic, spec.title, carry].filter(Boolean).join(" ")));
	const topic = spec.topic?.trim() || planTitle || (exam ? "Mock exam" : undefined);
	let blk = spec.block ? input.blocks.find((b) => b.id === spec.block) : undefined;
	if (spec.block && !blk) return err(`No calendar block "${spec.block}". Use a block id from your context or calendar_range.`);
	// The teacher names things in words, the companion by id: ONE resolver turns the words into the same block, work or course.
	let workTask: { course: string; taskId: string } | undefined;
	if (!blk && !spec.lesson && topic && !pinnedPlan) {
		// The learner's words beat the model's course guess: resolve the topic across ALL courses first.
		const want = spec.course ? findCourse(spec.course)?.slug : undefined;
		const slugOf = (code: string) => findCourse(code)?.slug ?? folderForCourse(code);
		const found = exam ? undefined : resolveNamed(topic, input.blocks, input.work, input.now.getTime());
		// Several courses fit: the model's own course may settle it; otherwise nothing moves and the model asks.
		const r = !exam && found && "ambiguous" in found && want ? resolveNamed(topic, input.blocks, input.work, input.now.getTime(), (code) => slugOf(code) === want) : found;
		if (r && "ambiguous" in r) return err(`"${topic}" fits more than one course (${r.ambiguous.join(", ")}). Ask the learner which one, in one short question.`);
		if (r && "block" in r) { blk = input.blocks.find((b) => b.id === r.block.id); spec = { ...spec, course: undefined }; }
		else if (r && "work" in r) { spec = { ...spec, course: r.work.course }; workTask = { course: r.work.course, taskId: r.work.taskId }; }
		else {
			const words = contentWords(topic);
			const named = listFolders().filter((f) => [f.slug, f.title, f.studyflowCode, f.studyflowCourse].some((c) => c && words.includes(c.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim())));
			if (named.length > 1 && !(want && named.some((f) => f.slug === want))) return err(`"${topic}" fits more than one course (${named.map((f) => f.title).join(", ")}). Ask the learner which one, in one short question.`);
			if (named.length === 1) spec = { ...spec, course: named[0]!.slug };
			else if (named.length > 1) spec = { ...spec, course: want };
		}
	}
	// A topic that NARROWS something already there (a prepared lesson, an open item of the course, a lesson of its plan) is that
	// thing: its steps cover the topic and no new plan is written. Only a topic that matches nothing becomes a topic lesson.
	if (!exam && !pinnedPlan && !blk && !workTask && !spec.lesson && topic && spec.course) {
		const slug0 = findCourse(spec.course)?.slug;
		const hit = slug0 ? namedInCourse(slug0, [topic, spec.title, carry].filter(Boolean).join(" "), input) : undefined;
		if (hit) {
			if (hit.kind === "plan") spec = { ...spec, lesson: hit.lesson };
			else {
				const w = input.work.find((x) => (findCourse(x.course)?.slug ?? folderForCourse(x.course)) === slug0 && taskLessonId(x.title, x.course) === hit.lesson);
				if (w) workTask = { course: w.course, taskId: w.taskId };
			}
		}
	}
	if (!blk && !spec.course && !topic) return err("Say what they chose: a block, a course (with a lesson) or a topic.");

	// 1. A missed block: catch up on it.
	if (blk && (spec.catchUp ?? isMissed(blk, input.studied, input.now))) {
		const link: CatchUp = {
			course: blk.course,
			item: { id: blk.id, kind: blk.kind === "lecture" ? "lecture" : "block", title: blk.title, date: ymd(blk.startMs) },
			minutes: Math.max(10, Math.min(120, Math.round(blk.durationMin || 45))),
			block: blk.id,
		};
		close();
		bindCatchUp(chatId, link, moving ? (st) => queue(buildLessonStartSteer(chatId, String(st.content), again)) : queue, carry);
		leaveCompanion(chatId);
		retitle(chatId, `Catch-up: ${readable(blk.title, blk.course)}`);
		return { text: START_STUDYING_ACK };
	}
	if (spec.catchUp) return err("Catching up needs the missed block: pass its id as block.");

	// 2. Which course, if any.
	let slug: string | undefined;
	if (spec.course) {
		const f = findCourse(spec.course);
		if (!f) return err(`No course matches "${spec.course}". Courses: ${listFolders().filter(isCourseFolder).map((x) => x.title).join("; ") || "none yet"}.`);
		slug = f.slug;
	} else if (blk?.course) {
		slug = findCourse(blk.course)?.slug ?? folderForCourse(blk.course);
	}
	const sf = blk ? { course: blk.course, blockId: blk.id, ...(blk.taskId ? { taskId: blk.taskId } : {}) } : workTask ?? undefined;

	if (!slug) {
		// 3. A topic of no course: a plain teaching session, no folder.
		const t = topic ?? (blk ? readable(blk.title, blk.course) : undefined);
		if (!t) return err("Say what they chose to study.");
		if (sameTarget(rec, undefined, undefined, t)) return err(ALREADY_ON_THIS);
		// Where it came from is read before anything moves: the chat as the learner left it.
		const origin = exam ? undefined : chatOrigin(chatId, t, carry);
		close();
		leaveCompanion(chatId);
		retitle(chatId, studyTitle(t, spec.title));
		if (exam) {
			chatStore.patchChat(chatId, { purpose: "mock-exam", exam: true });
			queue(buildLessonStartSteer(chatId, examStartText(t, carry), again));
			return { text: START_STUDYING_ACK };
		}
		// A topic of no course gets the same planner as a course lesson (12 Nov core audit, finding 2: it got a 30-second plain chat),
		// with where it came from, their own projects and a research pass (lesson-plan/topic-path.ts). Its plan lives under TOPIC_HOME.
		const planLesson = lessonIdForTopic(t);
		chatStore.patchChat(chatId, { planCourse: TOPIC_HOME, planLesson });
		return ackFor(startWithPlan({
			chatId, course: TOPIC_HOME, lesson: planLesson, kind: "topic", title: studyTitle(t, spec.title), topic: t,
			hoursLeft: hoursLeftFor(input, rec.messages, undefined, undefined, [t, spec.title]),
			startText: (c) => stoppedLine(chatId, TOPIC_HOME, planLesson) + topicStartText(t, false, c ?? carry), ...(again ? { again } : {}),
			waitMs: TOPIC_PLAN_WAIT_MS, ...(origin ? { origin } : {}),
			attach: (rb) => attachPlan(chatId, TOPIC_HOME, planLesson, rb), queue, send,
		}));
	}

	const folder = getFolder(slug)!;
	// A folder of their own or a course made from a topic: planned on the topic path, with a wait for its plan (TOPIC_PLAN_WAIT_MS).
	const topicPath = !exam && onTopicPath(slug, folder, getPlan(slug));
	const wantsTopic = topic !== undefined && !spec.lesson;
	const lesson = wantsTopic || !folder.lessons.length ? undefined
		: spec.lesson ? matchLesson(folder.lessons, spec.lesson) : folder.lessons.find((l) => l.id === folder.next);
	if (spec.lesson && !wantsTopic && folder.lessons.length && !lesson) {
		return err(`No lesson "${spec.lesson}" in ${shownCourseName(folder)}. Lessons: ${folder.lessons.map((l) => `${l.id}. ${l.title}`).join("; ")}.`);
	}
	if (sameTarget(rec, slug, lesson?.id, lesson ? undefined : (topic ?? (blk ? readable(blk.title, blk.course) : shownCourseName(folder))))) return err(ALREADY_ON_THIS);
	const origin = topicPath ? chatOrigin(chatId, topic ?? shownCourseName(folder), carry) : undefined;
	const pathWait = topicPath ? { waitMs: TOPIC_PLAN_WAIT_MS, ...(origin ? { origin } : {}) } : {};
	close();
	chatStore.setFolder(chatId, slug);
	let path: ReturnType<typeof startWithPlan> = "unplanned";
	if (lesson) {
		// 4. A lesson of the course: the same binding Study makes (app/api/chats/route.ts).
		markLesson(slug, lesson.id, "doing", { chatId });
		chatStore.patchChat(chatId, { lesson: lesson.id, purpose: "lesson", ...(sf ? { studyflow: sf } : {}) });
		leaveCompanion(chatId);
		retitle(chatId, readable(lesson.title, folder.studyflowCourse ?? folder.title));
		path = startWithPlan({
			chatId, course: slug, lesson: lesson.id, kind: "course", title: lesson.title, ...pathWait,
			hoursLeft: hoursLeftFor(input, rec.messages, sf?.taskId, blk?.course ?? workTask?.course ?? studyflowCodeOf(folder), [lesson.title, blk?.title, spec.title]),
			startText: (c) => stoppedLine(chatId, slug, lesson.id) + lessonStartText(c ?? carry), ...(again ? { again } : {}),
			attach: (rb) => attachPlan(chatId, slug, lesson.id, rb), queue, send,
		});
	} else {
		// 5. A topic inside the course (or a course with no lesson plan yet).
		const t = topic ?? (blk ? readable(blk.title, blk.course) : shownCourseName(folder));
		// The plan's id: the StudyFlow block's or task's own (the one prepared ahead for it), else the topic's. Pinned, so a
		// retitle never moves it (10 Nov: the start's topic, the block and a later title made three ids for one task).
		const work = workTask ? input.work.find((w) => w.taskId === workTask!.taskId) : undefined;
		// An exam plan is fresh every time: its id carries the moment it was asked for.
		const examId = exam && !pinnedPlan ? `${lessonIdForTopic(t).slice(0, 28).replace(/-+$/g, "")}-${input.now.getTime().toString(36)}` : undefined;
		const planLesson = examId ?? pinnedPlan ?? (blk ? blockLessonId(blk.title, blk.course) : work ? taskLessonId(work.title, work.course) : lessonIdForTopic(t));
		chatStore.patchChat(chatId, { ...(folder.next ? { atLesson: folder.next } : {}), planLesson, ...(exam ? { exam: true, purpose: "mock-exam" as const } : {}), ...(sf ? { studyflow: sf } : {}) });
		leaveCompanion(chatId);
		retitle(chatId, studyTitle(t, spec.title));
		path = startWithPlan({
			chatId, course: slug, lesson: planLesson, kind: "topic", title: studyTitle(t, spec.title), topic: t, ...(exam ? { exam: true } : {}), ...pathWait,
			hoursLeft: hoursLeftFor(input, rec.messages, sf?.taskId, blk?.course ?? workTask?.course ?? studyflowCodeOf(folder), [t, blk?.title, work?.title, spec.title]),
			startText: (c) => stoppedLine(chatId, slug, planLesson) + (exam ? examStartText(t, c ?? carry) : topicStartText(t, true, c ?? carry)), ...(again ? { again } : {}),
			attach: (rb) => attachPlan(chatId, slug, planLesson, rb), queue, send,
		});
	}
	return ackFor(path);
}
