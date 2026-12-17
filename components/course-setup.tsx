"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, CircleDotIcon, CircleIcon, Loader2Icon, MinusIcon, TriangleAlertIcon } from "lucide-react";
import { FindMaterial } from "@/components/find-material-panel";
import { CanvasExplore } from "@/components/canvas-explore-panel";
import { setupWording, type CourseFacts, type SetupWording } from "@/src/core/course-state";
import { LibrarySection, useFolderDocs } from "@/components/library-section";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SetupOptions, SetupState, Stage } from "@/src/server/course-setup";
import { plainFailure, runningText } from "@/src/server/course-setup/watch";

const STAGE_LABEL: Record<Stage, string> = {
	roles: "Sort the documents",
	exams: "Read the old exams",
	skills: "List what the material teaches",
	tags: "Match exam questions to topics",
	blueprint: "Weigh topics by the exam",
	probe: "A short conversation about what you know",
	plan: "Write the course plan from it",
	preview: "Preview for StudyFlow",
};
const STAGE_ORDER = Object.keys(STAGE_LABEL) as Stage[];
/** The three phases the learner sees (user, 12 Nov): gather the course, create the plan (the check first), preview and confirm. */
export const PHASES: readonly { id: "gather" | "plan" | "confirm"; title: string; stages: readonly Stage[] }[] = [
	{ id: "gather", title: "1. Gather the course", stages: ["roles", "exams", "skills", "tags", "blueprint"] },
	{ id: "plan", title: "2. Create the plan", stages: ["probe", "plan"] },
	{ id: "confirm", title: "3. Preview and confirm", stages: ["preview"] },
];

export interface SetupViewProps {
	folders: { slug: string; title: string }[];
	folder?: string | undefined;
	state: SetupState | null;
	running: boolean;
	error?: string | undefined;
	onPick(slug: string): void;
	/** Names a brand-new course: the folder is created, then setup opens for it. */
	onCreate?(title: string): void;
	onStart(options?: SetupOptions): void;
	/** Plan without the check (only on the learner's word): the plan is marked not fitted. */
	onSkipProbe(): void;
	/** Create the plan: opens the check (or carries on with a finished one). Also fits a plan made without it. */
	onCreatePlan?(): void;
	/** Opens a chat started from the setup page. */
	onOpen(href: string): void;
	onApply(): void;
	/** The folder's files section, drawn right under the heading so the course's files come first. */
	files?: ReactNode;
	/** How many documents the folder holds; undefined while unknown. 0 disables the start. */
	docCount?: number | undefined;
	/** The clock for the elapsed time of a running stage (ms); the page ticks it, a test fixes it. */
	now?: number | undefined;
	/** Wording by link state (core/course-state.ts setupWording); without it the plain StudyFlow wording is used. */
	wording?: SetupWording | undefined;
	/** The find-course-material box: part of phase 1, which gathers the material. */
	find?: ReactNode;
	/** StudyFlow already holds parts for this course: setup can start from them without files. */
	hasSfParts?: boolean | undefined;
	/** The guided Canvas walk, drawn under the files. */
	walk?: ReactNode;
	/** What StudyFlow says the course is for ("Get ready for the exam 15 Dec"), shown before setup starts. */
	goal?: string | undefined;
}

function StageIcon({ status }: { status: string }) {
	if (status === "done") return <CheckIcon className="size-4 text-emerald-600" />;
	if (status === "running") return <Loader2Icon className="size-4 animate-spin" />;
	if (status === "failed") return <TriangleAlertIcon className="size-4 text-red-600" />;
	if (status === "waiting") return <CircleDotIcon className="size-4 text-amber-600" />;
	if (status === "skipped") return <MinusIcon className="size-4 text-muted-foreground" />;
	return <CircleIcon className="size-4 text-muted-foreground" />;
}

const hoursOf = (m: { skills: { plannedMin: number }[] }) => Math.round((m.skills.reduce((a, s) => a + s.plannedMin, 0) / 60) * 10) / 10;

/** The name field for a new course, above the list of existing folders. */
function NewCourseField({ onCreate, error }: { onCreate?: ((title: string) => void) | undefined; error?: string | undefined }) {
	const [title, setTitle] = useState("");
	const name = title.trim();
	return (
		<form className="space-y-2" data-testid="new-course-form" onSubmit={(e) => { e.preventDefault(); if (name) onCreate?.(name); }}>
			<h2 className="text-lg font-medium">Start a new course</h2>
			<div className="flex gap-2">
				<input aria-label="New course name" data-testid="new-course-name" placeholder="Course name" value={title} onChange={(e) => setTitle(e.target.value)} className="lh-input min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm outline-none" />
				<Button type="submit" disabled={!name}>Create course</Button>
			</div>
			{error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
		</form>
	);
}

/** Every state of the setup, from the saved state alone; nothing here fetches. */
export function CourseSetupView({ folders, folder, state, running, error, onPick, onCreate, onStart, onSkipProbe, onCreatePlan, onOpen, onApply, files, docCount, now = Date.now(), wording, hasSfParts, walk, find, goal }: SetupViewProps) {
	if (!folder) {
		return (
			<div className="space-y-3">
				<NewCourseField onCreate={onCreate} error={error} />
				<h2 className="text-lg font-medium">Or choose an existing course folder</h2>
				<p className="text-sm text-muted-foreground">Setup reads whatever the folder has: the course syllabus, lecture material, old exams, lab instructions. It also works from just the course name, StudyFlow's calendar, a search for course material, or a short check of what you know, and you can add material at any point.</p>
				<ul className="space-y-1">
					{folders.map((f) => (
						<li key={f.slug}><button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => onPick(f.slug)}>{f.title}</button></li>
					))}
				</ul>
			</div>
		);
	}
	const title = folders.find((f) => f.slug === folder)?.title ?? folder;
	const failed = state ? STAGE_ORDER.find((s) => state.stages[s].status === "failed") : undefined;
	const applied = state?.applied;
	const stageRow = (s: Stage) => {
		// An older setup's auto-skipped check is not a choice the learner made: it shows as still to come.
		const st: SetupState["stages"][Stage] = s === "probe" && checkFirst ? { status: "pending" } : state!.stages[s];
		return (
			<li key={s} data-stage={s} data-status={st.status} className="flex items-start gap-2 text-sm">
				<span className="mt-0.5"><StageIcon status={st.status} /></span>
				<span>
					<span className={cn(st.status === "pending" && "text-muted-foreground")}>{STAGE_LABEL[s]}</span>
					{st.status === "running"
							? <span className="ml-2 text-muted-foreground" data-testid="stage-progress">{runningText(st, now)}</span>
							: st.note ? <span className="ml-2 text-muted-foreground">{st.note}</span> : null}
					{st.error ? (
						<span className="ml-2 block text-amber-700" data-testid="stage-error">
							{plainFailure(st.error, s)}
							{(st.detail ?? (plainFailure(st.error, s) !== st.error ? st.error : undefined)) ? <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Details</summary><span className="break-words">{st.detail ?? st.error}</span></details> : null}
						</span>
					) : null}
				</span>
			</li>
		);
	};
	const gathered = Boolean(state && PHASES[0]!.stages.every((s) => ["done", "skipped"].includes(state.stages[s].status)));
	/** A setup an older version planned without asking (the check auto-skipped) and that has no plan yet: phase 2 starts with the check like any other. */
	const checkFirst = Boolean(state && !state.plan && !state.applied && !state.options.skipProbe && !state.options.own && state.stages.probe.status === "skipped" && !running);
	const waitingForPlan = state?.awaiting === "probe" || checkFirst;
	/** A plan written without the check (they skipped it, or an older setup did): it can still be fitted to them, with its content kept. */
	const unfitted = Boolean(state?.plan && state.plan.fit?.by !== "check" && !running && state.stages.probe.status !== "waiting");
	const phaseHead = (i: number, active: boolean) => <h3 data-phase={PHASES[i]!.id} className={cn("font-medium", !active && "text-muted-foreground")}>{PHASES[i]!.title}</h3>;
	return (
		<div className="space-y-5">
			<div>
				<h2 className="text-lg font-medium">{title}</h2>
				<p className="text-sm text-muted-foreground">{docCount ? "Setup reads the course's files (slides, notes, old exams)." : "Setup uses the course's files: add them below (slides, notes, old exams), or let me find them."} Anything added later is picked up on its own. <a className="underline hover:text-foreground" href={`/folder/${folder}`}>Open the course</a></p>
			</div>
			{!state && wording && wording.previewHeading !== "Your plan" ? (
				<p className="text-sm" data-testid="setup-link-state">{wording.previewHeading}{goal ? ` · ${goal}` : ""}</p>
			) : null}
			{phaseHead(0, !gathered)}
			{files}
			{walk}
			{find}
			{error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
			{!state ? (
				docCount === 0 && !hasSfParts ? (
					<Button disabled>Add the course's files first, or let me find them below</Button>
				) : (
					<Button disabled={running} onClick={() => onStart()}>Gather the course</Button>
				)
			) : (
				<ol className="space-y-1.5">{PHASES[0]!.stages.map(stageRow)}</ol>
			)}
			{failed && PHASES[0]!.stages.includes(failed) ? <Button variant="outline" disabled={running} onClick={() => onStart()}>Resume</Button> : null}
			<section className="space-y-2" data-testid="phase-plan">
				{phaseHead(1, gathered)}
				{state && gathered ? <ol className="space-y-1.5">{PHASES[1]!.stages.map(stageRow)}</ol> : null}
				{waitingForPlan ? (
					<div className="space-y-2">
						<p className="text-sm">I don't know yet what you already know, so first a short conversation about it: up to about twenty questions on the course, often fewer, and &quot;I don&apos;t know&quot; is a fine answer. The plan is written from it: where it starts, how it is pitched, and where the time goes.</p>
						<div className="flex flex-wrap items-center gap-3">
							<Button disabled={running} onClick={() => onCreatePlan?.()} data-testid="create-plan">{state?.probeChat ? "Continue the conversation" : "Create the plan"}</Button>
							<button type="button" className="text-sm text-muted-foreground underline-offset-2 hover:underline" disabled={running} onClick={onSkipProbe} data-testid="skip-check">Plan without it</button>
						</div>
					</div>
				) : null}
				{unfitted && !applied ? <UnfittedNote onFit={onCreatePlan} /> : null}
				{failed && !checkFirst && !PHASES[0]!.stages.includes(failed) && failed !== "preview" ? <Button variant="outline" disabled={running} onClick={() => onStart()}>Resume</Button> : null}
			</section>
			<section className="space-y-2" data-testid="phase-confirm">
				{phaseHead(2, Boolean(state?.plan))}
				{state?.plan ? <ol className="space-y-1.5">{PHASES[2]!.stages.map(stageRow)}</ol> : null}
				{failed === "preview" ? <Button variant="outline" disabled={running} onClick={() => onStart()}>Resume</Button> : null}
			</section>
			{state?.plan && !applied ? (
				<section className="space-y-3">
					<h3 className="font-medium">The plan</h3>
					<p className="text-sm">{state.plan.goal.statement}</p>
					<ol className="space-y-2">
						{state.plan.modules.map((m) => (
							<li key={m.id} className="text-sm">
								<span className="font-medium">{m.title}</span> <span className="text-muted-foreground">{hoursOf(m)} h</span>
								<div className="text-muted-foreground">{m.brief.tieTogether}</div>
							</li>
						))}
					</ol>
				</section>
			) : null}
			{state?.preview && !applied ? (
				<section className="space-y-3">
					<h3 className="font-medium">{wording?.previewHeading ?? "What goes to StudyFlow"}</h3>
					{wording ? <p className="text-sm" data-testid="preview-summary">{wording.previewSummary(state.preview.modules.filter((m) => !m.link).length, state.preview.modules.filter((m) => m.link).length)}</p> : null}
					{wording && wording.previewHeading === "Your plan" ? null : <p className={cn("text-sm", !state.preview.dryRun.ok && "text-red-600")}>{state.preview.dryRun.summary}</p>}
					{state.preview.dryRun.warnings.map((w) => <p key={w} className="text-sm text-amber-700">{w}</p>)}
					<ul className="space-y-1 text-sm">
						{state.preview.modules.map((m) => (
							<li key={m.id}>
								<span className="font-medium">{m.title}</span>{" "}
								{m.link
									? <span className="text-muted-foreground">linked to your StudyFlow part &quot;{m.link.name}&quot;{m.link.done ? ", done" : ", not done"}</span>
									: <span className="text-muted-foreground">new part</span>}
							</li>
						))}
					</ul>
					{state.awaiting === "confirm" || !state.preview.dryRun.ok ? <Button disabled={!state.preview.dryRun.ok || running} onClick={onApply}>{wording?.confirmLabel ?? "Yes, write it to StudyFlow"}</Button> : null}
				</section>
			) : null}
			{applied && state?.plan ? (
				<section className="space-y-2">
					<h3 className="font-medium">{wording?.appliedHeading ?? "Written to StudyFlow"}</h3>
					<ul className="text-sm">
						{state.plan.modules.map((m) => <li key={m.id}>{m.title} <span className="text-muted-foreground">{hoursOf(m)} h</span></li>)}
					</ul>
					{unfitted ? <UnfittedNote onFit={onCreatePlan} /> : null}
					<a className="text-sm underline" href={`/folder/${folder}`}>Open the course</a>
				</section>
			) : null}
		</div>
	);
}

/** A plan made without the check: said once, with the way to fit it (the check; the plan's content is kept). */
function UnfittedNote({ onFit }: { onFit?: (() => void) | undefined }) {
	return (
		<div className="flex flex-wrap items-center gap-3 text-sm" data-testid="plan-unfitted">
			<span className="text-muted-foreground">This plan is not fitted to what you know yet; the lessons fit it as you go.</span>
			{onFit ? <Button size="sm" variant="outline" onClick={onFit} data-testid="fit-plan">Fit it to what I know</Button> : null}
		</div>
	);
}

/** True while the saved state still changes by itself: a stage runs, or setup waits for the probe to finish. */
export const watching = (state: SetupState | null): boolean => Boolean(state && (state.awaiting === "probe" || Object.values(state.stages).some((s) => s.status === "running")));

/** The page's logic: reads the saved state, starts and resumes setup, watches it while it runs. */
export function CourseSetup({ folders, initialFolder, walk: walkFirst }: { folders: { slug: string; title: string }[]; initialFolder?: string; walk?: boolean }) {
	const router = useRouter();
	const [folder, setFolder] = useState(initialFolder);
	const [state, setState] = useState<SetupState | null>(null);
	const [running, setRunning] = useState(false);
	const [error, setError] = useState<string>();
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const [now, setNow] = useState(() => Date.now());
	const [facts, setFacts] = useState<{ link: CourseFacts["link"]; sfPlan: CourseFacts["sfPlan"] } | null>(null);
	const [goal, setGoal] = useState<string | undefined>();
	const [walkOpen, setWalkOpen] = useState(Boolean(walkFirst));
	useEffect(() => {
		if (!folder) return;
		void fetch(`/api/course-state?folder=${encodeURIComponent(folder)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((b: { facts: CourseFacts; view?: { goal?: string } } | null) => { if (b) { setFacts(b.facts); setGoal(b.view?.goal); } }).catch(() => undefined); // the page works without the facts card; the next change asks again
	}, [folder, state?.applied]);
	useEffect(() => {
		if (!running) return;
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [running]);

	const read = useCallback(async (slug: string) => {
		// One watch chain at a time; a read started while another is waiting replaces it.
		clearTimeout(timer.current);
		let again = false;
		try {
			const res = await fetch(`/api/course-setup?folder=${encodeURIComponent(slug)}`, { cache: "no-store" });
			const body = (await res.json()) as { state: SetupState | null; running: boolean; error?: string };
			if (!res.ok) throw new Error(body.error ?? "Could not read the setup.");
			setState(body.state);
			setRunning(body.running);
			setError(undefined);
			// While it runs, a stage shows as running, or it waits for the probe (the server carries on once the probe is done), keep watching.
			again = body.running || watching(body.state);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			again = true; // a failed read must not end the watch: the next one shows the progress made meanwhile
		}
		if (again) timer.current = setTimeout(() => void read(slug), 1500);
	}, []);
	useEffect(() => {
		if (folder) void read(folder);
		return () => clearTimeout(timer.current);
	}, [folder, read]);

	const post = async (body: Record<string, unknown>) => {
		if (!folder) return;
		setError(undefined);
		try {
			const res = await fetch("/api/course-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, ...body }) });
			const out = (await res.json()) as { error?: string };
			if (!res.ok) throw new Error(out.error ?? "The server refused.");
			clearTimeout(timer.current);
			await read(folder);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};
	const starter = useRef(new SessionStarter());
	/** Create the plan: with a finished check setup writes the plan now; otherwise the check's chat opens (the one already open, or a new one). */
	const createPlan = async () => {
		if (!folder) return;
		setError(undefined);
		try {
			const res = await fetch("/api/course-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, action: "plan" }) });
			const out = (await res.json()) as { check?: boolean; chat?: string; error?: string };
			if (!res.ok) throw new Error(out.error ?? "The server refused.");
			if (!out.check) { clearTimeout(timer.current); await read(folder); return; }
			if (out.chat) { router.push(`/chat/${out.chat}`); return; }
			const name = folders.find((f) => f.slug === folder)?.title ?? folder;
			const href = await starter.current.start({ title: `Find out what I already know in ${name}, so my plan starts where I am.`, displayTitle: `Course check: ${name}`, folder, purpose: "course-probe" }, fetch);
			await fetch("/api/course-setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, action: "check-open", chatId: href.split("/").pop() }) });
			router.push(href);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};
	/** Same call the sidebar's "New course" makes; an existing title returns that folder. Nothing goes to StudyFlow. */
	const create = async (title: string) => {
		setError(undefined);
		try {
			const res = await fetch("/api/folders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
			const out = (await res.json()) as { folder?: { slug: string }; error?: string };
			if (!res.ok || !out.folder) throw new Error(out.error ?? "Could not create the course.");
			router.push(`/course/new?folder=${encodeURIComponent(out.folder.slug)}`);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};
	const view = (docCount?: number) => (
		<CourseSetupView
			folders={folders} folder={folder} state={state} running={running} error={error} now={now}
			onPick={(slug) => router.push(`/course/new?folder=${encodeURIComponent(slug)}`)}
			onCreate={(title) => void create(title)}
			onStart={(options) => void post({ action: "start", ...(options ? { options } : {}) })}
			onSkipProbe={() => void post({ action: "start", options: { skipProbe: true } })}
			onCreatePlan={() => void createPlan()}
			onOpen={(href) => router.push(href)}
			onApply={() => void post({ action: "apply" })}
			docCount={docCount}
			{...(facts ? { wording: setupWording(facts.link, folders.find((f) => f.slug === folder)?.title ?? folder ?? ""), hasSfParts: facts.sfPlan !== "none", ...(goal ? { goal } : {}) } : {})}
			find={folder ? <FindMaterial key={folder} folder={folder} onDone={() => setTimeout(() => void read(folder), 800)} /> : null}
			walk={folder ? (walkOpen ? <CanvasExplore key={`walk-${folder}`} folder={folder} onDone={() => setTimeout(() => void read(folder), 800)} /> : (docCount ? null : <Button variant="outline" size="sm" data-testid="canvas-walk-open" onClick={() => setWalkOpen(true)}>Walk me through Canvas</Button>)) : null}
			files={folder ? (docCount ? <FilesSummary count={docCount} folder={folder} /> : <LibrarySection key={`docs-${folder}`} folder={{ slug: folder, title: folders.find((f) => f.slug === folder)?.title ?? folder, kind: "topic", lessons: [], done: 0 }} />) : null}
		/>
	);
	return (
		<div className="space-y-5">
			{/* A new course starts empty: its files go in right here (slides, notes, old exams), above the setup button. */}
			{folder ? <WithDocCount key={folder} folder={folder} render={view} /> : view()}
		</div>
	);
}

/** Once the course has files, setup shows how many it will use and leaves managing them to the course page: one place for the files, not two. */
function FilesSummary({ count, folder }: { count: number; folder: string }) {
	return (
		<p className="text-sm text-muted-foreground" data-testid="setup-files">
			{count === 1 ? "1 document" : `${count} documents`} in this course will be used. <a className="underline hover:text-foreground" href={`/folder/${folder}`}>Add or change them on the course page</a>
		</p>
	);
}

/** Knows how many documents the folder holds (the same hook the files section uses) so the start can wait for them. */
function WithDocCount({ folder, render }: { folder: string; render(docCount?: number): ReactNode }) {
	const { docs, loaded } = useFolderDocs(folder);
	return <>{render(loaded ? docs.length : undefined)}</>;
}
