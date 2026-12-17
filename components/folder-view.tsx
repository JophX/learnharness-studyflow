"use client";

import { ReadAloudButton } from "@/components/read-aloud";
import { nextStepSpeech } from "@/lib/auto-read";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpIcon, CheckIcon, PlayIcon, RepeatIcon } from "lucide-react";
import { MoreMenu } from "@/components/more-menu";
import { LibrarySection } from "@/components/library-section";
import { CourseOffers } from "@/components/course-offers";
import { CourseGlossary } from "@/components/course-glossary";
import { useStudyflow } from "@/components/studyflow-panel";
import { studyflowCodeOf } from "@/src/core/studyflow-tie";
import { useStudyTimer } from "@/components/study-timer";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { MessageResponse } from "@/components/ai-elements/message";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { SessionRow } from "@/components/sidebar";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { SkeletonRows } from "@/components/ui/states";
import { PageFrame } from "@/components/page-frame";
import { cn } from "@/lib/utils";
import { dedupedFetch } from "@/lib/dedupe-fetch";
import { courseView, type CourseAction, type CourseContext, type CourseFacts, type CourseView } from "@/src/core/course-state";
import { courseLede, ledeText } from "@/src/core/course-lede";
import { passRows, partName, runwayModel, todayDay, type CourseOverview, type CoursePlanOverview, type OverviewModule, type PassRow, type RunwayModel, type SetupSteps } from "@/src/core/course-overview";
import { shownCourseName } from "@/src/core/course-name";
import { fmtDate, fmtDue, fmtHours, isSatExam } from "@/src/core/when";
import type { ChatListItem, FolderLesson, FolderSummary } from "@/src/core";
import { failAction } from "@/components/action-notice";
import { folderRole } from "@/src/core/folder-role";
import { pickCourseNext } from "@/components/today-continue";
import { sessionPath } from "@/components/study-session";

/** How many of a folder's chats the page lists before "All N". */
const CHATS_SHOWN = 4;
const lessonMessage = (l: FolderLesson) => `Teach me the lesson "${l.title}" (${l.id}).`;
/** What the quiet links under the ask box open below the page. */
type Drawer = "files" | "chats" | "why";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const shortDay = (ms: number) => fmtDate(ms, { day: "numeric", month: "short" });
const weekDay = (ms: number) => fmtDate(ms, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
const dayMs = (day: string) => { const [y, m, d] = day.split("-").map(Number) as [number, number, number]; return new Date(y, m - 1, d).getTime(); };
const minutesText = (min: number) => (min < 60 ? `about ${Math.max(5, Math.round(min / 5) * 5)} min` : fmtHours(min / 60) ?? "");

/**
 * One folder's page. A course (user, 13 Nov: "How about the course plan is there available instead of the files?")
 * is one centred frame: its name and exam, the runway from the plan's start to the exam, then two columns: the one thing to do now
 * and the whole plan under it (left); what is left to pass and the ask box (right). Files, earlier chats, the concept map and how the
 * plan was made sit behind quiet links. The learner's own folder and the review bucket keep a plain column: chats and files.
 */
export function FolderView({ initial }: { initial: FolderSummary }) {
	const router = useRouter();
	const [folder, setFolder] = useState(initial);
	const [chats, setChats] = useState<ChatListItem[]>([]);
	const [chatsLoaded, setChatsLoaded] = useState(false);
	const [dueHere, setDueHere] = useState(0);
	const [question, setQuestion] = useState("");
	const [starting, setStarting] = useState(false);
	const [failed, setFailed] = useState(false);
	const { state, reload: reloadState } = useCourseState(initial.slug);
	const [resultOpen, setResultOpen] = useState(false);
	const [allChats, setAllChats] = useState(false);
	const [drawer, setDrawer] = useState<Drawer | null>(null);
	const [keeping, setKeeping] = useState(false);
	const [resultSaved, setResultSaved] = useState<ResultSaved | null>(null);
	const starter = useRef(new SessionStarter());
	const sf = useStudyflow();
	const timer = useStudyTimer();
	const sfCourse = studyflowCodeOf(folder, sf.data?.courseFolders);

	/** Each block takes its own answer the moment it arrives; the big concept list never holds up the folder or the chats. `live`: a server event, so skip the shared answers. */
	const refresh = useCallback(async (live = false) => {
		const share = live ? 0 : undefined;
		await Promise.all([
			fetch(`/api/folders/${initial.slug}`, { cache: "no-store" }).then(async (f) => {
				if (f.status === 404) { router.push("/"); return; }
				if (f.ok) setFolder(((await f.json()) as { folder: FolderSummary }).folder);
			}),
			dedupedFetch("/api/chats", { cache: "no-store", shareMs: share }).then(async (c) => {
				if (c.ok) { setChats(((await c.json()) as { chats: ChatListItem[] }).chats); setChatsLoaded(true); }
			}),
			// Only how many of the course's ideas are due for review: the ideas themselves live on the concept map.
			fetch(`/api/concepts?folder=${initial.slug}`, { cache: "no-store" }).then(async (k) => {
				if (!k.ok) return;
				const all = ((await k.json()) as { concepts: { folders?: string[]; review?: { due: string } }[] }).concepts;
				const now = new Date().toISOString();
				setDueHere(all.filter((c) => (c.folders ?? []).includes(initial.slug) && c.review && c.review.due <= now).length);
			}),
		]);
	}, [initial.slug, router]);
	useEffect(() => void refresh(), [refresh]);
	// A lesson plan being written (New course): the page watches it, and takes the finished plan in as soon as it lands.
	const planning = state?.facts.setup === "running";
	const wasPlanning = useRef(false);
	useEffect(() => {
		if (planning) { wasPlanning.current = true; const t = setInterval(() => reloadState(), 3000); return () => clearInterval(t); }
		if (wasPlanning.current) { wasPlanning.current = false; void refresh(true); }
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [planning]);
	useServerEvent("chats-changed", () => void refresh(true));
	useServerEvent("turn-settled", () => void refresh(true));
	useServerResync(() => void refresh(true));

	const here = useMemo(() => chats.filter((c) => c.folder === folder.slug), [chats, folder.slug]);
	const alive = useMemo(() => new Set(here.map((c) => c.id)), [here]);
	const lessonChats = useMemo(() => new Set(folder.lessons.map((l) => l.chatId)), [folder.lessons]);
	const others = here.filter((c) => !lessonChats.has(c.id));

	const start = useCallback(async (body: { title: string; lesson?: string; displayTitle?: string; kind?: "practice"; planner?: boolean; purpose?: "course-probe" | "reexam"; studyflow?: { course?: string; taskId?: string; blockId?: string } }) => {
		setStarting(true);
		setFailed(false);
		try {
			router.push(await starter.current.start({ ...body, folder: folder.slug }, fetch));
		} catch {
			setFailed(true);
			setStarting(false);
		}
	}, [folder.slug, router]);

	const openLesson = useCallback((l: FolderLesson) => {
		if (l.chatId && alive.has(l.chatId)) router.push(`/chat/${l.chatId}`);
		else void start({ title: lessonMessage(l), lesson: l.id, displayTitle: l.title });
	}, [alive, router, start]);

	const next = folder.lessons.find((l) => l.id === folder.next);
	const askText = useRef("");
	askText.current = question;
	const ask = () => {
		const text = askText.current.trim();
		if (text) void start({ title: text });
	};
	const dictation = useDictation({
		append: (t) => setQuestion((q) => {
			const joined = joinDictation(q, t);
			askText.current = joined;
			return joined;
		}),
	});
	const sendQuestion = () => {
		if (dictation.active) void dictation.finish().then(ask);
		else ask();
	};
	const remove = async () => {
		if (!window.confirm(`Delete the folder "${folder.title}" and its plan? Its sessions stay, loose in the sidebar.`)) return;
		let res: Response | null = null;
		try { res = await fetch(`/api/folders/${folder.slug}`, { method: "DELETE" }); } catch (err) { console.error("delete course failed:", err); }
		if (!res || !res.ok) { failAction(`Deleting "${folder.title}"`, res); return; }
		router.push("/");
	};

	const shown = shownCourseName(folder);
	const startPractice = () => void start({
		title: `Give me practice problems on what I have studied in "${folder.title}".`,
		displayTitle: `Practice: ${shown}`,
		kind: "practice",
	});
	/**
	 * What this folder IS decides what its page shows (core/folder-role.ts), never which blocks happen to have data (11 Nov: "if I go
	 * into a folder of a class, I see whatever is loaded in there"). A course page is the course: its exam, the one next step, the
	 * plan, what is left to pass. The learner's own folder is its chats and files. The review bucket and a StudyFlow calendar label
	 * are neither, and say so.
	 */
	const role = folderRole(folder);
	const isReview = role === "review";
	const isCourse = role === "course";
	/** The practice a re-exam gets is a study session on the parts not passed (purpose "reexam"), not the generic practice. */
	const startReexam = () => void start({
		title: `Get me ready for the re-exam in "${folder.title}": work through the parts I have not passed.`,
		displayTitle: `Re-exam: ${shown}`,
		purpose: "reexam",
	});
	/** Studying a course with no lesson plan yet: one session in the course. What the learner holds is found out inside it, never asked for here. */
	const startStudy = (exam: boolean) => void start({
		title: exam ? `Get me ready for the exam in "${folder.title}".` : `Start studying "${folder.title}" with me.`,
		displayTitle: `Study: ${shown}`,
	});
	/**
	 * The course's real next thing (12 Nov: "the default button is study for the exam ... what"): what StudyFlow has planned
	 * today or due soonest in this course, picked the way Today picks it. A chat already opened for it is carried on, never doubled.
	 */
	const courseNext = isCourse ? pickCourseNext(sf.data, folder, Date.now()) : null;
	const byNewest = [...others].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	const nextTask = courseNext?.pick.target.studyflow?.taskId;
	const taskChat = nextTask ? byNewest.find((c) => c.studyflow?.taskId === nextTask) : undefined;
	const lastChat = byNewest.find((c) => c.id !== taskChat?.id && c.kind !== "practice" && c.id !== state?.context.checkChat);
	/** A setup under way (a course of the learner's own being planned has no lessons yet, so it is not a "course" by role) still shows its one step. */
	const settingUp = Boolean(state && state.facts.setup !== "idle");
	// StudyFlow's plan decides what leads on a StudyFlow course: until it is read the step holds its place, so "Study for the exam" never flashes first.
	const sfWait = isCourse && Boolean(folder.studyflowCode ?? folder.studyflowCourse) && !sf.data && sf.loading;
	const view = state && (isCourse || settingUp) && !sfWait ? courseView(state.facts, {
		...state.context,
		...(next ? { lesson: { title: next.title, started: next.status === "doing", first: folder.done === 0 } } : {}),
		...(courseNext ? { next: { label: courseNext.label, detail: courseNext.detail, ...(courseNext.dueAtMs !== undefined ? { dueAtMs: courseNext.dueAtMs } : {}), ...(courseNext.workHours ? { workHours: courseNext.workHours } : {}) } } : {}),
		...(lastChat ? { lastChat: { title: lastChat.title } } : {}),
	}) : null;
	/** Work of the learner's own (an assignment, a project step, a part to pass): one chat for that item. The tutor guides; it never writes graded work (the tutor's own rules). */
	const openWork = (name: string, existing: ChatListItem | undefined, studyflow?: { course?: string; taskId?: string; blockId?: string }) => {
		if (existing) { router.push(`/chat/${existing.id}`); return; }
		void start({ title: `Work with me on "${name}" in "${folder.title}". It is my own work: guide me, do not do it for me.`, displayTitle: name, ...(studyflow ? { studyflow } : {}) });
	};
	const runTask = async () => {
		if (!courseNext) return;
		const { pick } = courseNext;
		timer.switchTo(pick.target);
		if (taskChat) { router.push(`/chat/${taskChat.id}`); return; }
		setStarting(true);
		// A course with a lesson plan opens its lesson for the block (as Today does); a document opens the document; else a chat for the item.
		const to = await sessionPath(pick.to, pick.target, pick.hasDoc).catch(() => pick.to);
		if (to !== `/folder/${folder.slug}`) { router.push(to); return; }
		setStarting(false);
		openWork(pick.from?.kind === "work" ? pick.from.work.title : pick.title, undefined, pick.target.studyflow);
	};
	/** A course made from a topic whose planning stopped: carry on from the last finished step, here on the page. */
	const retryPlan = async () => {
		setStarting(true);
		try {
			const res = await fetch("/api/course-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start", folder: folder.slug }) });
			if (!res.ok) failAction("Writing the lesson plan again", res);
		} catch { failAction("Writing the lesson plan again"); }
		setStarting(false);
		reloadState();
	};
	/** The yes to a written plan: the same apply the setup page's confirm sends (server/course-setup applySetup). */
	const keepPlan = async () => {
		setKeeping(true);
		try {
			const res = await fetch("/api/course-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "apply", folder: folder.slug }) });
			if (!res.ok) failAction("Keeping the plan", res);
		} catch { failAction("Keeping the plan"); }
		setKeeping(false);
		reloadState();
		void refresh(true);
	};
	const changePlan = () => router.push(`/course/new?folder=${folder.slug}`);
	const overview = state?.overview;
	const confirming = overview?.plan?.stage === "confirm" && state?.facts.setup === "awaiting-confirm";
	/** The view's actions. It has no know-check: nothing asks the learner what they know (core/course-state.ts). While the plan waits for its yes, "Look at your plan" is the plan itself, on this page. */
	const actions = view ? { primary: view.primary, secondary: view.secondary.filter((a) => !(confirming && a.kind === "setup")) } : null;
	const offered = actions ? [actions.primary, ...actions.secondary] : [];
	/** One course action: a lesson, a study session or practice starts here, the rest are pages. */
	const run = (a: CourseAction) => {
		if (state?.context.own && a.kind === "progress") reloadState(); // this page is the progress: it shows the step it is on
		else if (state?.context.own && a.kind === "retry-setup") void retryPlan();
		else if (a.kind === "add-files") { setDrawer("files"); document.querySelector<HTMLElement>("[data-testid=upload-docs]")?.click(); }
		else if (a.kind === "task") void runTask();
		else if (a.kind === "part" && a.subject) openWork(a.subject, byNewest.find((c) => c.title === a.subject));
		else if (a.kind === "chat" && lastChat) router.push(`/chat/${lastChat.id}`);
		else if (a.kind === "lesson" && next) openLesson(next);
		else if (a.kind === "study") { if (view?.flags.resit) startReexam(); else startStudy(Boolean(view?.flags.examPrep)); }
		else if (a.kind === "practice") { if (view?.flags.resit) startReexam(); else startPractice(); }
		else if (a.kind === "result") setResultOpen(true);
		else if (a.kind === "studyflow") { const u = sf.data?.execUrl; if (u) window.open(u, "_blank", "noopener"); }
		else router.push(a.href);
	};
	const nowMs = Date.now();
	const now = new Date(nowMs);
	const lede = view && state ? courseLede(view, state.context, folder.examDate, now) : [];
	// StudyFlow's own words are shown only when the link itself needs saying (lost, not answering, a rename waiting); dates and parts are in the sentence and the list.
	const linkNote = state && view?.factsLine && (state.facts.link === "lost" || state.facts.link === "unreachable") ? view.factsLine : state?.context.pendingRename;
	const unpassed = state?.context.unpassed ?? [];
	const speech = view && actions ? nextStepSpeech({ goal: ledeText(lede) || view.goal, factsLine: unpassed.length ? `Left to pass: ${unpassed.join("; ")}` : undefined, primary: [actions.primary.label, actions.primary.detail].filter(Boolean).join(". ") }) : "";
	const toReview = () => router.push(isReview ? "/review" : `/review?folder=${folder.slug}`);

	/* ---- What is left to pass, and the runway: StudyFlow's parts and dated work of this course, the plan's modules and mocks ---- */
	const leading = actions?.primary.kind === "task" ? actions.primary.label : undefined;
	const courseWork = useMemo(() => (sf.data?.work ?? []).filter((w) => sfCourse && w.course.toUpperCase() === sfCourse.toUpperCase() && !isSatExam(w)), [sf.data, sfCourse]);
	const pass = state ? passRows({
		passed: state.context.passed ?? [], unpassed, exams: state.context.unpassedExams ?? [],
		work: courseWork, now: nowMs,
		...(state.context.dateAt !== undefined ? { examAtMs: state.context.dateAt } : {}),
		...(leading ? { leading } : {}),
	}) : [];
	if (state && !pass.length && folder.examDate && view?.flags.examPrep) pass.push({ key: "exam", title: view.flags.resit ? "Re-exam" : "Exam", at: dayMs(folder.examDate), kind: "part", passed: false, exam: true, hot: false });
	const runway = isCourse && folder.examDate && view?.flags.examPrep ? runwayModel({
		today: todayDay(nowMs), exam: folder.examDate, plan: overview?.plan,
		deadlines: pass.filter((r) => r.at !== undefined && !r.exam && !r.passed).map((r) => ({ title: r.title, at: r.at! })),
		...(leading && courseNext?.dueAtMs !== undefined ? { hotAt: courseNext.dueAtMs } : {}),
		short: shortDay,
	}) : null;

	const menu = (
		<>
			{dueHere > 0 && (
				<Button variant="quiet" size="sm" onClick={toReview} data-testid="folder-review">
					<RepeatIcon className="size-3.5" />
					Review, {dueHere} due
				</Button>
			)}
			<MoreMenu iconOnly label="Folder options" testid="folder-menu" items={[
				...(!isReview ? [{ label: "Practice what you have studied", onSelect: startPractice, disabled: starting, testid: "folder-practice" }] : []),
				...(dueHere === 0 ? [{ label: "Review", onSelect: toReview, testid: "folder-review" }] : []),
				...(!timer.running && !isReview ? [{ label: "Time my study here", onSelect: () => timer.start({ folder: folder.slug, label: shown }), testid: "study-timer-start" }] : []),
				...(!isReview && sfCourse && sf.data?.connected ? [{ label: "Read StudyFlow again", onSelect: () => void sf.reload(true), testid: "folder-sf-refresh" }] : []),
				{ label: "Delete folder…", danger: true, onSelect: () => void remove(), testid: "folder-delete" },
			]} />
		</>
	);

	const askBox = (placeholder: string, label: string, tall: boolean) => (
		<section aria-label="Ask a question">
			<form
				onSubmit={(e) => { e.preventDefault(); sendQuestion(); }}
				className={cn("flex items-center gap-2 rounded-[14px] border border-rule-strong bg-card pl-4 pr-2 focus-within:border-foreground/45", tall ? "h-[58px] pl-5" : "h-[50px]")}
				data-testid="folder-ask"
			>
				<input
					data-testid="folder-question"
					value={question}
					disabled={starting}
					onChange={(e) => setQuestion(e.target.value)}
					placeholder={placeholder}
					aria-label={label}
					className={cn("min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground", tall ? "text-[17px]" : "text-[15.5px]")}
				/>
				<Button type="submit" aria-label="Ask" disabled={starting || (!question.trim() && !dictation.active)} title={starting ? "Starting your chat" : !question.trim() && !dictation.active ? "Type a question first" : "Ask"} variant={question.trim() ? "default" : "quiet"} size="icon" className="size-[34px] rounded-[9px]"><ArrowUpIcon className="size-[17px]" /></Button>
			</form>
			{(dictation.active || dictation.error) && <div className="mt-1"><DictationBar dictation={dictation} /></div>}
			{!isCourse && failed && <p className="lh-meta mt-2" role="alert">That chat could not be started. Try again.</p>}
		</section>
	);

	const chatList = (
		<section aria-label="Questions and other sessions" data-testid="folder-chats">
			<div className="lh-section-head">
				<h2 className="lh-label">{isCourse ? "Earlier chats in this course" : isReview ? "Review chats" : "Chats"}</h2>
				{others.length > CHATS_SHOWN && <button type="button" onClick={() => setAllChats((v) => !v)} className="ml-auto text-sm text-muted-foreground hover:text-foreground" data-testid="folder-chats-all">{allChats ? "Show fewer" : `All ${others.length}`}</button>}
			</div>
			<div className="lh-rows">
				{(allChats ? others : others.slice(0, CHATS_SHOWN)).map((c) => (
					<div key={c.id} className="py-0.5">
						<div className="-mx-3 [&>*]:mb-0">
							{c.atLesson && <span className="lh-meta block px-3 pt-1">Asked during {folder.lessons.find((x) => x.id === c.atLesson)?.title ?? c.atLesson}</span>}
							<SessionRow chat={c} active={false} onOpen={() => router.push(`/chat/${c.id}`)} />
						</div>
					</div>
				))}
			</div>
		</section>
	);

	/* ---- The learner's own folder, the review bucket, a calendar label: one plain column ---- */
	if (!isCourse && !settingUp) {
		return (
			<PageFrame width="page" bare testid="folder-view" title={shown} actions={menu}>
				<div className="mx-auto flex w-full max-w-[42rem] flex-col gap-11" data-testid="folder-plain">
					<header>
						<h1 className="lh-title" data-testid="folder-title">{shown}</h1>
						{isReview && <p className="lh-lede mt-3">Questions that mix your courses.</p>}
						{role === "calendar" && <p className="lh-lede mt-3" data-testid="folder-calendar">This is a calendar in StudyFlow, not a course. Its events show up in your day; there is nothing to study here.</p>}
						{folder.goal && <div className="lh-copy mt-3 text-muted-foreground"><MessageResponse>{folder.goal}</MessageResponse></div>}
					</header>
					{role !== "review" && role !== "calendar" && askBox("Ask anything here", "Ask a question here", true)}
					{isReview && chatsLoaded && others.length === 0 && <p className="lh-copy text-muted-foreground" data-testid="review-empty">No mixed review yet. Open the menu and choose Review to be asked about what is due across your courses.</p>}
					{others.length > 0 && chatList}
					{role !== "review" && role !== "calendar" && <LibrarySection folder={folder} />}
				</div>
			</PageFrame>
		);
	}

	/* ---- A course ---- */
	const plan = overview?.plan;
	const intro = plan ? planIntro(plan) : "";
	const now_ = actions && view ? nowCard(actions.primary, view, state!.facts, state!.context, { courseNext, next, steps: overview?.steps, confirming, intro, nowMs }) : null;
	const howMade = Boolean(state?.context.checkChat || plan?.fit || state?.facts.setup !== "idle" || folder.why || folder.goal);
	const confirmButtons = (line: boolean) => (
		<>
			<Button variant={line ? "outline" : "default"} className={line ? "h-[34px] rounded-[9px] px-3.5 text-[14px]" : "h-[42px] rounded-[10px] pl-4 pr-[18px] text-[15px]"} disabled={keeping || plan?.canKeep === false} onClick={() => void keepPlan()} data-testid="plan-keep" title={plan?.canKeep === false ? "StudyFlow did not accept it yet: open Change it to see why" : undefined}>
				{!line && <CheckIcon className="size-3.5" />}Keep this plan
			</Button>
			<Button variant="quiet" className={cn("rounded-[9px] font-normal text-foreground/75", line ? "h-[34px] px-2 text-[14px]" : "h-[42px] px-3.5 text-[15px]")} disabled={keeping} onClick={changePlan} data-testid="plan-change">Change it</Button>
		</>
	);

	return (
		<PageFrame width="page" bare testid="folder-view" title={shown} actions={menu}>
			<div className="mx-auto w-full max-w-[68rem] pt-0" data-testid="course-page">
				<header className="-mt-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
					<div className="flex min-w-0 items-start gap-3">
						<h1 className="lh-title min-w-0" data-testid="folder-title">{shown}</h1>
						{speech && <ReadAloudButton lang="auto" label="Read this aloud" chunks={[{ id: "next-step", text: speech }]} />}
					</div>
					{lede.length > 0 && (
						<p className="max-w-[30rem] pb-1 text-[18px] leading-[1.35] text-foreground/75 @4xl:text-right" data-testid="folder-goal">
							{lede.map((p, i) => (p.strong ? <strong key={i} className="font-semibold text-foreground">{p.text}</strong> : <span key={i}>{p.text}</span>))}
						</p>
					)}
				</header>
				{linkNote && <p className="lh-meta mt-2" data-testid="folder-facts">{linkNote}</p>}

				{runway && <CourseRunway model={runway} examDay={folder.examDate!} resit={Boolean(view?.flags.resit)} />}

				<div data-testid="folder-columns" className={cn("grid grid-cols-1 items-start gap-x-16 gap-y-10 @4xl:grid-cols-[minmax(0,1fr)_minmax(17rem,21.5rem)]", runway ? "mt-5" : "mt-8")}>
					<div data-testid="folder-col-main" className="flex min-w-0 flex-col gap-6">
						<section aria-label="Next step" data-testid="folder-next-step" className="rounded-2xl border bg-card px-[22px] pb-[18px] pt-[18px]">
							{actions && now_ ? (
								<>
									{now_.eyebrow && <p className="text-[13px] font-semibold text-primary" data-testid="folder-now-when">{now_.eyebrow}</p>}
									<h2 className="mt-1 font-display text-[27px] font-medium leading-[1.2] tracking-[-0.01em]" data-testid="folder-now-title">{now_.title}</h2>
									{now_.text && <p className="mt-1.5 max-w-[68ch] text-[15.5px] leading-[1.45] text-foreground/75" data-testid="folder-next-detail">{now_.text}</p>}
									<div className="mt-3.5 flex flex-wrap items-center gap-1.5">
										{now_.confirm ? confirmButtons(false) : (
											<Button className="h-[42px] rounded-[10px] pl-4 pr-[18px] text-[15px]" data-testid={actions.primary.kind === "lesson" ? "folder-continue" : "folder-next-action"} disabled={starting} onClick={() => run(actions.primary)}>
												{(["lesson", "study", "practice", "task", "part", "chat"] as const).includes(actions.primary.kind as "lesson") && <PlayIcon className="size-3 fill-current" />}
												{now_.button}
											</Button>
										)}
										{actions.secondary.map((a) => <Button key={a.kind} variant="quiet" className="h-[42px] rounded-[10px] px-3.5 text-[15px] font-normal text-foreground/75" data-testid={`folder-also-${a.kind}`} disabled={starting} onClick={() => run(a)}>{a.label}</Button>)}
									</div>
									{resultSaved ? <ResultSavedRow folder={folder.slug} saved={resultSaved} onDone={() => { setResultSaved(null); setResultOpen(false); reloadState(); }} /> : resultOpen && offered.some((a) => a.kind === "result") && <ResultChoice folder={folder.slug} onSaved={(r) => { setResultSaved(r); reloadState(); }} onCancel={() => setResultOpen(false)} />}
									{offered.some((a) => a.kind === "studyflow" && /date/.test(a.label)) && sf.data?.execUrl && <div className="mt-3"><ExamDateSetter folder={folder.slug} /></div>}
								</>
							) : <SkeletonRows rows={2} />}
							{failed && <p className="lh-meta mt-3" role="alert">That session could not be started. Try again.</p>}
						</section>

						{state && <PlanSection
							overview={overview ?? {}}
							facts={state.facts}
							intro={intro}
							confirmRow={confirming && !now_?.confirm ? confirmButtons(true) : null}
							nowMs={nowMs}
							open={(m) => {
								const l = folder.lessons.find((x) => x.id === m.lesson) ?? folder.lessons.find((x) => x.id === m.id);
								if (l && !starting) openLesson(l);
							}}
						/>}
					</div>

					<aside data-testid="folder-col-side" className="flex min-w-0 flex-col">
						{pass.length > 0 && <PassSection rows={pass} passed={state?.context.passed?.length ?? 0} total={state?.context.partsTotal ?? pass.filter((r) => r.kind === "part").length} nowMs={nowMs} />}
						<div className={cn(pass.length > 0 && "mt-6")}>{askBox("Ask anything about this course", "Ask a question about this course", false)}</div>
						<div className="mt-4 empty:hidden"><CourseOffers folder={folder.slug} part="offers" /></div>
						<nav aria-label="More about this course" className="mt-[18px] flex flex-wrap gap-x-[18px] gap-y-1.5" data-testid="folder-links">
							<QuietLink on={drawer === "files"} onClick={() => setDrawer((d) => (d === "files" ? null : "files"))} testid="folder-link-files">Files</QuietLink>
							{others.length > 0 && <QuietLink on={drawer === "chats"} onClick={() => setDrawer((d) => (d === "chats" ? null : "chats"))} testid="folder-link-chats">Earlier chats</QuietLink>}
							<QuietLink onClick={() => router.push(`/concepts?course=${folder.slug}`)} testid="folder-concepts-map">Concept map</QuietLink>
							{howMade && <QuietLink on={drawer === "why"} onClick={() => setDrawer((d) => (d === "why" ? null : "why"))} testid="folder-link-why">How the plan was made</QuietLink>}
						</nav>
					</aside>
				</div>

				{/* Behind the quiet links. Always mounted (hidden when closed): the add-files step clicks the files box's upload. */}
				<div className={cn("mt-12 border-t pt-8", !drawer && "hidden")} data-testid="folder-drawer">
					<div hidden={drawer !== "files"} data-testid="folder-files" className="flex flex-col gap-10">
						<CourseOffers folder={folder.slug} part="receipts" />
						<LibrarySection folder={folder} />
						<CourseGlossary folder={folder.slug} />
					</div>
					{drawer === "chats" && others.length > 0 && chatList}
					{drawer === "why" && (
						<section aria-label="How the plan was made" className="flex max-w-[46rem] flex-col gap-3" data-testid="folder-why">
							<h2 className="lh-label">How the plan was made</h2>
							{intro && <p className="lh-copy text-foreground/80">{intro}</p>}
							{folder.goal && <div className="lh-copy text-muted-foreground"><MessageResponse>{folder.goal}</MessageResponse></div>}
							{folder.why && <div className="lh-copy text-muted-foreground"><MessageResponse>{folder.why}</MessageResponse></div>}
							{!state?.context.own && <p><button type="button" className="lh-quiet-link" onClick={changePlan} data-testid="folder-why-setup">See every step of the setup</button></p>}
						</section>
					)}
				</div>
			</div>
		</PageFrame>
	);
}

function QuietLink({ children, onClick, on, testid }: { children: ReactNode; onClick: () => void; on?: boolean; testid: string }) {
	return <button type="button" onClick={onClick} aria-expanded={on} className={cn("lh-quiet-link", on && "text-foreground")} data-testid={testid}>{children}</button>;
}

/** How the plan was fitted, in one sentence: from the course check (and what is already held, so short), or without one. */
function planIntro(plan: CoursePlanOverview): string {
	const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
	if (plan.fit === "check") return `Made from your course check.${plan.knownIn.length ? ` You already know parts of ${list(plan.knownIn.slice(0, 4))}${plan.knownIn.length > 4 ? " and more" : ""}, so those are short.` : ""}`;
	if (plan.fit === "none") return "Made without a course check, so the first lessons find out what you already know.";
	return "";
}

interface NowCard { eyebrow?: string; title: string; text?: string; button: string; confirm?: boolean }

/** The one thing to do now, as a card: when, what, a sentence, one button. Worded from the view's lead action and the facts behind it. */
function nowCard(p: CourseAction, view: CourseView, facts: CourseFacts, ctx: CourseContext, o: { courseNext: ReturnType<typeof pickCourseNext>; next: FolderLesson | undefined; steps: SetupSteps | undefined; confirming: boolean; intro: string; nowMs: number }): NowCard {
	const detail = p.detail;
	if (p.kind === "task") {
		const title = p.label.replace(/^(Work on|Continue:)\s*/, "");
		const short = partName(title).title;
		const due = o.courseNext?.dueAtMs !== undefined ? fmtDue(o.courseNext.dueAtMs, undefined, o.nowMs) : undefined;
		const eyebrow = /^Continue:/.test(p.label) ? "Planned today" : due ? cap(due.replace(/,\s*in \d+ days$/, "")) : "Next in StudyFlow";
		// What the detail adds beyond the name and the date: the hours left, the parent task.
		const rest = (detail ?? "").split(" · ").filter((s) => s && !/^(due|was due|planned|on now)\b/i.test(s) && !norm(s).startsWith(norm(short)));
		return { eyebrow, title, ...(rest.length ? { text: cap(rest.join(". ")) + "." } : {}), button: p.label.replace(title, short) };
	}
	if (p.kind === "lesson" && o.next) return { eyebrow: o.next.status === "doing" ? "Your lesson" : "Next lesson", title: o.next.title, ...(o.next.hours ? { text: `About ${o.next.hours} h.` } : {}), button: o.next.status === "doing" ? "Continue the lesson" : "Start the lesson" };
	if (p.kind === "setup" && o.confirming) return { eyebrow: "Your plan is ready", title: "Look over your plan to the exam", text: `${o.intro ? `${o.intro} ` : ""}Keep it, or change what does not fit.`.trim(), button: "Keep this plan", confirm: true };
	if (p.kind === "progress" && facts.setup === "awaiting-probe") return { eyebrow: "Step 2 of 3", title: "Find out what you already know", text: "A short conversation about the course. Your plan is written from it, so nothing you know is taught twice.", button: cap(p.label.replace(/^Continue setting up:\s*/i, "")) };
	if (p.kind === "progress") {
		const s = o.steps;
		const title = s?.read === "running" ? "Reading the course" : s?.check === "running" ? "Finding out what you already know" : s?.write === "running" ? "Writing your plan" : ctx.own ? "Writing your lesson plan" : "Setting up the course";
		return { eyebrow: "Setting up", title, ...(detail ?? ctx.setupNote ? { text: detail ?? ctx.setupNote } : {}), button: "See how far it is" };
	}
	if (p.kind === "retry-setup") return { eyebrow: "Setup stopped", title: ctx.own ? "The lesson plan stopped" : "The setup stopped", ...(detail ? { text: detail } : {}), button: "See why and try again" };
	if (p.kind === "setup") return { eyebrow: "Start here", title: p.label, text: "Gather the course's files, find out what you already know, then get a plan up to the exam.", button: p.label };
	const eyebrow: Partial<Record<CourseAction["kind"], string>> = { study: view.flags.examPrep ? "Up next" : "Start", part: "Left to pass", chat: "Carry on", practice: "Practice", review: "Review", result: "The exam is over", walk: "Your course's files", "add-files": "Your course's files", "refresh-plan": "Your plan", studyflow: "In StudyFlow" };
	return { ...(eyebrow[p.kind] ? { eyebrow: eyebrow[p.kind] } : {}), title: p.label, ...(detail ? { text: detail } : {}), button: p.label };
}

const SETUP_STEPS: { key: keyof SetupSteps; text: string }[] = [
	{ key: "read", text: "Read the course: slides, old exams and assignments" },
	{ key: "check", text: "Find out what you already know" },
	{ key: "write", text: "Write the plan, module by module, up to the exam" },
];

/** The plan to the exam: one line per module, only the current one says more. Before a plan exists, the steps that make it. */
function PlanSection({ overview, facts, intro, confirmRow, nowMs, open }: { overview: CourseOverview; facts: CourseFacts; intro: string; confirmRow: ReactNode; nowMs: number; open: (m: OverviewModule) => void }) {
	const plan = overview.plan;
	if (!plan) {
		const s = overview.steps ?? { read: "todo", check: "todo", write: "todo" };
		const cur = SETUP_STEPS.find((x) => s[x.key] !== "done")?.key;
		return (
			<section aria-label="Your plan" data-testid="folder-plan">
				<div className="flex items-baseline gap-3 border-b pb-2">
					<h2 className="lh-label">Your plan to the exam</h2>
					<span className="ml-auto text-[13px] text-muted-foreground">{facts.setup === "failed" ? "Waiting for the setup" : "Written after the conversation"}</span>
				</div>
				<ul className="pb-0.5 pt-1.5" data-testid="folder-plan-steps">
					{SETUP_STEPS.map((x) => {
						const st = s[x.key];
						return (
							<li key={x.key} className={cn("flex h-[34px] items-center gap-3 text-[15px]", st === "done" ? "text-muted-foreground" : x.key === cur ? "text-foreground" : "text-foreground/75")}>
								<StepMark state={st === "done" ? "done" : x.key === cur ? "cur" : "todo"} />
								{x.text}
							</li>
						);
					})}
				</ul>
				<ul className="mt-2 border-t" aria-hidden>
					{[0.62, 0.48, 0.7, 0.55, 0.4].map((w, i) => (
						<li key={i} className="grid min-h-[35px] grid-cols-[22px_20px_1fr] items-center gap-x-2.5 border-b">
							<span className="size-3.5 justify-self-center rounded-full ring-[1.5px] ring-inset ring-border" />
							<span />
							<span className="h-[9px] rounded-full bg-accent" style={{ width: `${w * 100}%` }} />
						</li>
					))}
				</ul>
			</section>
		);
	}
	const today = todayDay(nowMs);
	const done = plan.modules.filter((m) => m.status === "done").length;
	const behind = plan.modules.some((m) => m.status !== "done" && m.due && m.due < today);
	const allDone = done === plan.modules.length;
	const aside = plan.stage === "confirm" ? `${plan.modules.length} modules, ${minutesText(plan.minutes)}` : `${done} of ${plan.modules.length} done${behind ? "" : ", on schedule"}`;
	const mocks = plan.mocks;
	const tail = mocks.length ? `Revise, then ${mocks.length === 1 ? "a mock exam" : mocks.length === 2 ? "two mock exams" : `${mocks.length} mock exams`}` : "Revise for the exam";
	const tailWhen = mocks.length ? (mocks.length === 1 ? shortDay(dayMs(mocks[0]!)) : rangeText(dayMs(mocks[0]!), dayMs(mocks[mocks.length - 1]!))) : "";
	return (
		<section aria-label="Your plan" data-testid="folder-plan">
			<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b pb-2">
				<h2 className="lh-label">{plan.stage === "confirm" ? "Your plan to the exam, ready for a yes" : "Your plan to the exam"}</h2>
				<span className="ml-auto flex items-center gap-3.5 text-[13px] text-muted-foreground">
					<span data-testid="folder-plan-status">{aside}</span>
					<span className="inline-flex items-center gap-1.5"><Dot known />you know it</span>
					<span className="inline-flex items-center gap-1.5"><Dot known={false} />to learn</span>
				</span>
			</div>
			{confirmRow && (
				<div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b py-3" data-testid="plan-confirm">
					<p className="min-w-[16rem] flex-1 text-[14.5px] leading-[1.45] text-foreground/75">{intro || "Read it through and keep it, or change it."}</p>
					<div className="flex items-center gap-1">{confirmRow}</div>
				</div>
			)}
			<ul data-testid="folder-plan-modules">
				{plan.modules.map((m, i) => {
					const cur = m.id === plan.current && !allDone;
					const st = m.status === "done" ? "done" : cur ? "cur" : "todo";
					const clickable = plan.stage === "live";
					const held = m.known.filter(Boolean).length;
					const more = cur ? currentLine(m, plan.stage, held) : "";
					return (
						<li
							key={m.id}
							data-testid="folder-plan-module"
							data-state={st}
							{...(clickable ? { role: "button", tabIndex: 0, onClick: () => open(m), onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter") open(m); } } : {})}
							className={cn("grid min-h-[35px] grid-cols-[22px_20px_minmax(0,1fr)_auto_52px] items-center gap-x-2.5 border-b py-0.5", clickable && "cursor-pointer hover:bg-accent/60", cur && "bg-[linear-gradient(90deg,rgb(233_196_106/0.06),transparent_70%)]")}
						>
							<StepMark state={st} />
							<span className="text-right text-[13px] tabular-nums text-muted-foreground">{i + 1}</span>
							<span className="flex min-w-0 items-center text-[15.5px]">
								<span className="min-w-0 truncate">
									<span className={cn(st === "done" ? "text-foreground/75" : "font-medium text-foreground")}>{m.name}</span>
									{m.sub && <span className="text-muted-foreground"> {m.sub}</span>}
								</span>
								{m.big && st !== "done" && <span className="ml-2 shrink-0 rounded-full border border-rule-strong px-2 py-px text-[12px] text-foreground/75" data-testid="folder-plan-big">big on the exam</span>}
							</span>
							<span className="flex justify-end gap-1" aria-label={`${held} of ${m.known.length} parts known`}>
								{(st === "done" ? m.known.map(() => true) : m.known).map((k, j) => <Dot key={j} known={k} />)}
							</span>
							<span className={cn("text-right text-[13px] tabular-nums", cur ? "text-primary" : "text-muted-foreground")}>{m.due ? shortDay(dayMs(m.due)) : ""}</span>
							{more && <span className="col-start-3 col-end-6 -mt-0.5 pb-1.5 text-[14px] leading-[1.4] text-foreground/75">{more}</span>}
						</li>
					);
				})}
				<li className={cn("grid min-h-[35px] grid-cols-[22px_20px_minmax(0,1fr)_auto_52px] items-center gap-x-2.5 border-b py-0.5", allDone && "bg-[linear-gradient(90deg,rgb(233_196_106/0.06),transparent_70%)]")} data-testid="folder-plan-tail">
					<StepMark state={allDone ? "cur" : "todo"} />
					<span />
					<span className="truncate text-[15.5px] text-foreground/75">{tail}</span>
					<span className={cn("col-span-2 whitespace-nowrap text-right text-[13px] tabular-nums", allDone ? "text-primary" : "text-muted-foreground")}>{tailWhen}</span>
				</li>
			</ul>
		</section>
	);
}

/** The sentence under the module the learner is on: how long, by when, how much of it they already hold. */
function currentLine(m: OverviewModule, stage: CoursePlanOverview["stage"], held: number): string {
	const n = m.known.length;
	const by = m.due ? `, by ${weekDay(dayMs(m.due))}` : "";
	const hold = held === 0 ? "" : held === n ? " You already know all of it, so it is a short check." : ` You already know ${held} of its ${n} parts.`;
	return `${stage === "confirm" ? "First up. " : ""}${cap(minutesText(m.minutes))}${by}.${hold}`;
}

const rangeText = (a: number, b: number) => {
	const da = new Date(a), db = new Date(b);
	return da.getMonth() === db.getMonth() ? `${da.getDate()}–${shortDay(b)}` : `${shortDay(a)} – ${shortDay(b)}`;
};

function Dot({ known }: { known: boolean }) {
	return <i aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", known ? "bg-foreground/75" : "ring-[1.25px] ring-inset ring-muted-foreground/80")} />;
}

function StepMark({ state }: { state: "done" | "cur" | "todo" }) {
	if (state === "done") return <span className="grid size-3.5 shrink-0 place-items-center justify-self-center text-foreground/75"><CheckIcon className="size-3.5" strokeWidth={2.5} aria-label="Done" /></span>;
	if (state === "cur") return <span className="relative size-3.5 shrink-0 justify-self-center rounded-full ring-2 ring-inset ring-primary" aria-label="Now"><span className="absolute inset-1 rounded-full bg-primary" /></span>;
	return <span className="size-3.5 shrink-0 justify-self-center rounded-full ring-[1.5px] ring-inset ring-muted-foreground/60" />;
}

/** What is left to pass: the course's parts and its dated work in one list, with dates and points. Only the work to do now is marked. */
function PassSection({ rows, passed, total, nowMs }: { rows: PassRow[]; passed: number; total: number; nowMs: number }) {
	const today = todayDay(nowMs);
	const when = (r: PassRow) => {
		if (r.passed) return "Passed";
		if (r.at === undefined) return "";
		const d = todayDay(r.at);
		if (d === today) return "Today";
		if (d === todayDay(nowMs + 86_400_000)) return "Tomorrow";
		return weekDay(r.at);
	};
	return (
		<section aria-label="To pass the course" data-testid="folder-parts">
			<div className="flex items-baseline gap-3 border-b pb-2">
				<h2 className="lh-label">To pass the course</h2>
				{total > 0 && <span className="ml-auto text-[13px] text-muted-foreground" data-testid="folder-parts-count">{passed} of {total} passed</span>}
			</div>
			<ul>
				{rows.map((r) => (
					<li key={r.key} className="grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-3 border-b py-2.5" data-testid="folder-part" data-hot={r.hot || undefined}>
						{r.passed ? <CheckIcon className="mt-[3px] size-3.5 text-foreground/75" strokeWidth={2.5} aria-label="Passed" />
							: r.kind === "deadline" ? <span />
							: <span aria-hidden className="mt-[3px] size-3.5 rounded-full ring-[1.5px] ring-inset ring-muted-foreground/80" />}
						<div className="min-w-0">
							<p className={cn("text-[15px] leading-[1.3]", r.passed ? "text-muted-foreground" : "font-medium")}>{r.title}</p>
							{r.sub && <p className="mt-0.5 text-[13px] text-muted-foreground">{r.sub}</p>}
						</div>
						<span className={cn("whitespace-nowrap pt-px text-right text-[13px]", r.hot ? "font-semibold text-primary" : r.passed ? "text-muted-foreground" : "text-foreground/75")}>{when(r)}</span>
					</li>
				))}
			</ul>
		</section>
	);
}

/** The course from the plan's start to the exam: modules as numbered segments, deadlines pinned above, a dot for today, the exam a ring at the end. */
function CourseRunway({ model, examDay, resit }: { model: RunwayModel; examDay: string; resit: boolean }) {
	const track = "(100% - 112px)";
	const fill: Record<string, string> = { done: "bg-foreground/55", cur: "bg-primary", todo: "bg-input" };
	const dashed = (on: number, gap: number) => ({ backgroundImage: `repeating-linear-gradient(90deg, var(--input) 0 ${on}px, transparent ${on}px ${gap}px)` });
	return (
		<div className="relative mt-[22px] h-[92px]" data-testid="folder-runway" role="img" aria-label={`The course from the start of the plan to the ${resit ? "re-exam" : "exam"}`}>
			{model.pins.map((p) => {
				const right = p.at > 0.82;
				return (
					<div
						key={p.key}
						className={cn("absolute bottom-[42px] flex h-[50px] max-w-[14rem] flex-col whitespace-nowrap border-rule-strong", right ? "items-end border-r pr-2 text-right" : "border-l pl-2")}
						style={right ? { right: `calc(${1 - p.at} * ${track} + 112px)` } : { left: `calc(${p.at} * ${track})` }}
						data-testid="folder-runway-pin"
					>
						<b className={cn("max-w-full truncate text-[13px] font-medium leading-[1.3]", p.hot ? "text-primary" : p.past ? "text-muted-foreground/60" : "text-foreground/75")}>{p.title}</b>
						<span className={cn("max-w-full truncate text-[12px] leading-[1.3]", p.past ? "text-muted-foreground/60" : "text-muted-foreground")}>{p.sub}</span>
					</div>
				);
			})}
			<div className="absolute left-0 right-[112px] top-[50px] h-1.5">
				{model.segments.map((s) => (
					<div key={s.key}>
						<div
							className={cn("absolute top-0 h-1.5 rounded-[3px]", fill[s.state])}
							style={{ left: `calc(${s.from * 100}% + 1.5px)`, width: `max(0px, calc(${(s.to - s.from) * 100}% - 3px))`, ...(s.state === "revise" ? dashed(6, 10) : s.state === "ghost" ? dashed(4, 9) : {}) }}
						/>
						{s.label && <span className={cn("absolute top-3.5 -translate-x-1/2 text-[12px] tabular-nums", s.state === "cur" ? "font-semibold text-primary" : s.state === "done" ? "text-foreground/75" : "text-muted-foreground")} style={{ left: `${((s.from + s.to) / 2) * 100}%` }}>{s.label}</span>}
					</div>
				))}
				<span className="absolute -top-1 -ml-[7px] size-3.5 rounded-full bg-primary shadow-[0_0_0_5px_rgb(233_196_106/0.16)]" style={{ left: `${model.today * 100}%` }} data-testid="folder-runway-today" aria-hidden />
			</div>
			<div className="absolute right-0 top-[38px] flex w-[104px] items-center gap-2.5">
				<span className="-ml-[7px] size-3.5 shrink-0 rounded-full ring-2 ring-inset ring-foreground" />
				<div className="leading-[1.25]">
					<b className="block text-[14px] font-semibold">{resit ? "Re-exam" : "Exam"}</b>
					<span className="text-[12px] text-muted-foreground">{weekDay(dayMs(examDay))}</span>
				</div>
			</div>
		</div>
	);
}

/** The course's facts from StudyFlow and the app together (src/server/course-facts.ts) and its plan overview; the view is derived from them in the page. */
function useCourseState(slug: string) {
	const [state, setState] = useState<{ facts: CourseFacts; context: CourseContext; overview?: CourseOverview } | null>(null);
	const load = useCallback(async () => {
		const res = await fetch(`/api/course-state?folder=${encodeURIComponent(slug)}`, { cache: "no-store" }).catch(() => null);
		if (res?.ok) setState((await res.json()) as { facts: CourseFacts; context: CourseContext; overview?: CourseOverview });
	}, [slug]);
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => void load());
	useServerEvent("turn-settled", () => void load());
	return { state, reload: () => void load() };
}

/** The exam date given here goes into StudyFlow (which owns dates); the folder shows it once StudyFlow has it. */
function ExamDateSetter({ folder }: { folder: string }) {
	const [date, setDate] = useState("");
	const [busy, setBusy] = useState(false);
	const [said, setSaid] = useState<string | null>(null);
	const send = async () => {
		if (!date || busy) return;
		setBusy(true);
		try {
			const r = await fetch("/api/studyflow/exam", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, date }) });
			const b = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
			setSaid(b.error ?? b.message ?? (r.ok ? null : "That did not go through. Try again."));
		} catch { setSaid("The app could not be reached."); } finally { setBusy(false); }
	};
	if (said) return <span className="lh-meta" data-testid="folder-exam-sent">{said}</span>;
	return (
		<span className="flex items-center gap-1.5" data-testid="folder-exam-set">
			<input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Exam date" className="lh-input rounded border bg-background px-1.5 py-0.5 text-xs" />
			<Button variant="outline" size="xs" disabled={!date || busy} onClick={() => void send()}>Add to StudyFlow</Button>
		</span>
	);
}

type ResultSaved = { step: "passed" | "failed" | "komplettering"; undo?: { nodeId: string; attempt?: number | string } };

/** How the sat exam went: three plain choices, written to StudyFlow (which holds results). Nothing else is shown. */
function ResultChoice({ folder, onSaved, onCancel }: { folder: string; onSaved: (saved: ResultSaved) => void; onCancel: () => void }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const send = async (step: ResultSaved["step"]) => {
		setBusy(true);
		setError(null);
		try {
			const r = await fetch("/api/course-result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, step }) });
			const b = (await r.json().catch(() => ({}))) as { error?: string; undo?: ResultSaved["undo"] };
			if (r.ok) onSaved({ step, ...(b.undo ? { undo: b.undo } : {}) }); else setError(b.error ?? "StudyFlow did not take it.");
		} catch { setError("The app could not be reached."); } finally { setBusy(false); }
	};
	return (
		<div className="mt-3 flex flex-wrap items-center gap-2" data-testid="folder-result">
			<span className="lh-meta">How did it go?</span>
			<Button variant="outline" size="sm" disabled={busy} data-testid="folder-result-passed" onClick={() => void send("passed")}>Passed</Button>
			<Button variant="outline" size="sm" disabled={busy} data-testid="folder-result-failed" onClick={() => void send("failed")}>Failed</Button>
			<Button variant="outline" size="sm" disabled={busy} data-testid="folder-result-komplettering" onClick={() => void send("komplettering")}>Needs completing</Button>
			<Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Not now</Button>
			{error && <span className="lh-meta" role="alert">{error}</span>}
		</div>
	);
}

/**
 * The answer was written on the click; this is where it can be taken back. It is owned by the page, not by the chooser: the write
 * changes the course's facts, the "Enter the result" offer goes away, and the chooser unmounts with it (F-B-12: Undo never showed).
 */
export function ResultSavedRow({ folder, saved, onDone, post = fetch }: { folder: string; saved: ResultSaved; onDone: () => void; post?: typeof fetch }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const undo = async () => {
		if (!saved.undo) return;
		setBusy(true);
		try {
			const r = await post("/api/course-result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, step: saved.step, undo: saved.undo }) });
			if (r.ok) onDone(); else setError("StudyFlow did not take it back.");
		} catch { setError("The app could not be reached."); } finally { setBusy(false); }
	};
	return (
		<div className="mt-3 flex flex-wrap items-center gap-2" data-testid="folder-result-saved">
			<span className="lh-meta">Saved: {saved.step === "komplettering" ? "needs completing" : saved.step}.</span>
			{saved.undo && <Button variant="outline" size="sm" disabled={busy} data-testid="folder-result-undo" onClick={() => void undo()}>Undo</Button>}
			<Button variant="ghost" size="sm" disabled={busy} data-testid="folder-result-ok" onClick={onDone}>Done</Button>
			{error && <span className="lh-meta" role="alert">{error}</span>}
		</div>
	);
}
