"use client";

import { englishEventTitle } from "@/src/core/event-title";
import { blockLabel, hasSubTasks, subTaskOf, taskTitle } from "@/src/core/block-title";
import { fmtDate, fmtDueParts, fmtHours, fmtTime, isSatExam } from "@/src/core/when";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withClock } from "@/src/core/studyflow-clock";
import { useRouter } from "next/navigation";
import { CheckIcon, FileTextIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { useStudyTimer, type StudyTarget } from "@/components/study-timer";
import { targetFor } from "@/components/study-target";
import { sessionPath } from "@/components/study-session";
import { sameTarget } from "@/components/study-timer-guard";
import { cn } from "@/lib/utils";
import { dedupedFetch } from "@/lib/dedupe-fetch";
import { useStudyflowWatch } from "@/components/studyflow-watch";

export interface SfBlock {
	id: string; title: string; course: string; startMs: number; endMs: number; durationMin: number;
	taskId?: string; status?: string; kind: "study" | "lecture" | "exam" | "deadline" | "event" | "other"; isPast: boolean; isActive: boolean; folder?: string;
	done?: boolean; doc?: { id: string; title: string };
}
export interface SfWork {
	taskId: string; course: string; title: string; remainingHours?: number; daysLeft?: number; dueAtMs?: number; kind?: string; status?: string;
	passport?: { courseId: string; nodeId: string; label?: string }; folder?: string; doc?: { id: string; title: string };
}
export interface SfToday {
	connected: boolean; ok: boolean; error?: string; fetchedAt?: string;
	/** The newest read failed: what is shown is the last good plan, read at lastOkAt. */
	stale?: { error: string; lastOkAt: string };
	refreshing?: boolean;
	blocks: SfBlock[]; work: SfWork[]; exams: SfBlock[]; courses: string[]; courseFolders: Record<string, string>;
	outbox: number; execUrl: string | null;
	/** Updates not yet in StudyFlow: waiting for it to answer. Sent by themselves (the relay timer). */
	pending: { id?: string; queue?: "outbox" | "sync"; label: string; tries: number; lastError: string | null; state?: "waiting"; course?: string }[];
	/** Updates StudyFlow refused for good: Try again or Drop. */
	refused?: { id: string; queue: "outbox" | "sync"; label: string; why: string | null; course?: string }[];
}

/** Every update not yet in StudyFlow, said plainly, with Try again / Drop for the ones StudyFlow refused. Shown on Today and each course. */
export function RelayStatus({ data, onChange, course }: { data: SfToday; onChange: () => void; /** A course's page shows only the updates of that course; Today (no course) shows all. */ course?: string }) {
	const [busy, setBusy] = useState<string | null>(null);
	const mine = (x: { course?: string }) => !course || x.course?.toUpperCase() === course.toUpperCase();
	const pending = (data.pending ?? []).filter(mine);
	const refused = (data.refused ?? []).filter(mine);
	if (!pending.length && !refused.length) return null;
	const waiting = pending;
	const act = (r: { id: string; queue: string }, how: "retry" | "drop") => {
		setBusy(r.id);
		void fetch("/api/studyflow", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [how]: r.id, queue: r.queue }) })
			.catch(() => undefined).finally(() => { setBusy(null); onChange(); });
	};
	const reason = waiting.find((w) => w.lastError)?.lastError;
	// Calm by design (user, 11 Nov: raw red error text is alarming and technical): one small amber mark, a plain sentence, the two choices; StudyFlow's own reason sits behind "Why".
	const line = "flex items-baseline gap-2.5 text-base text-[#a3a3a3]";
	const mark = <span aria-hidden className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-amber-500/80" />;
	return (
		<div className="flex flex-col gap-2" data-testid="sf-relay">
			{waiting.length > 0 && <p className={line} data-testid="sf-pending" title={reason ?? undefined}>{mark}<span>{waiting.length === 1 ? "One update is" : `${waiting.length} updates are`} on the way to StudyFlow. {waiting.length === 1 ? "It is" : "They are"} sent by {waiting.length === 1 ? "itself" : "themselves"} as soon as it answers.</span></p>}
			{refused.length > 0 && (
				<ul className="flex flex-col gap-2" data-testid="sf-refused">
					{refused.map((r) => (
						<li key={`${r.queue}-${r.id}`} className={line}>
							{mark}
							<span className="min-w-0">
								One update has not reached StudyFlow: &ldquo;{r.label}&rdquo;.
								<button type="button" disabled={busy === r.id} onClick={() => act(r, "retry")} className="ml-3 text-foreground underline decoration-muted-foreground/60 underline-offset-[3px] hover:decoration-foreground" data-testid="sf-refused-retry">Try again</button>
								<button type="button" disabled={busy === r.id} onClick={() => act(r, "drop")} className="ml-3 text-muted-foreground hover:text-foreground" data-testid="sf-refused-drop" title="Give this update up: it is not sent again">Discard</button>
								{r.why && (
									<details className="mt-1 text-sm text-muted-foreground">
										<summary className="cursor-pointer list-none hover:text-foreground [&::-webkit-details-marker]:hidden">Why</summary>
										<p className="mt-1">{r.why.replace(/[.\s]+$/, "")}.</p>
									</details>
								)}
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

export function useStudyflow() {
	const [raw, setData] = useState<SfToday | null>(null);
	// Time-derived fields (past, now, days left) follow the clock while the page stays open, not the moment of the last read.
	const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
	useEffect(() => { const t = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 60_000); return () => clearInterval(t); }, []);
	const data = useMemo(() => (raw ? withClock(raw, Math.max(Date.now(), minute * 60_000)) : raw), [raw, minute]);
	const [loading, setLoading] = useState(false);
	/** `fresh`: ask the server to re-read StudyFlow (?fresh=1, slow; the refresh button only). `live`: a server event, so skip the shared answer of the last second. */
	const load = useCallback(async (fresh = false, live = false) => {
		setLoading(true);
		try {
			const res = await dedupedFetch(`/api/studyflow${fresh ? "?fresh=1" : ""}`, { cache: "no-store", fresh, shareMs: live ? 0 : undefined });
			if (res.ok) setData((await res.json()) as SfToday);
		} finally {
			setLoading(false);
		}
	}, []);
	useEffect(() => void load(), [load]);
	// The server answered with the last good plan while it reads again: ask once more in a few seconds, a handful of times.
	const again = useRef(0);
	useEffect(() => {
		if (!data?.refreshing) { again.current = 0; return; }
		if (again.current++ >= 8) return;
		const t = setTimeout(() => void load(false, true), 4000);
		return () => clearTimeout(t);
	}, [data, load]);
	useServerEvent("chats-changed", () => void load(false, true));
	useStudyflowWatch(Boolean(data?.execUrl));
	return { data, loading, reload: load };
}

const hm = (ms: number) => fmtTime(ms);

export { targetFor };

/** One StudyFlow block or piece of work: when it is leads, the work is the line, and Study is a quiet word at the end that opens its document (or its course) here and runs the timer for it. */
function Row({ lead, title, sub, folder, doc, done, target, past, fixed }: { /** The first column: the block's hours, or the day the work is due. */ lead?: string; fixed?: boolean; title: string; sub: string; folder?: string; doc?: { id: string; title: string }; done?: boolean; target: StudyTarget; past?: boolean }) {
	const router = useRouter();
	const timer = useStudyTimer();
	// Another piece of work is being timed: its minutes are credited to it and the timer moves here (never a question, never dropped).
	const running = timer.state;
	const same = Boolean(running && sameTarget(running.target, target));
	const study = () => {
		if (!same) timer.switchTo(target);
		// A course with a next lesson opens it as a running session; anything else its folder or document.
		const to = doc ? `/doc/${encodeURIComponent(doc.id)}` : folder ? `/folder/${folder}` : null;
		if (to) void sessionPath(to, target, Boolean(doc)).then((p) => router.push(p));
	};
	return (
		<li className={cn("lh-row", (past || done) && "opacity-55")} data-testid="sf-row" data-done={done ? "1" : undefined}>
			<span className="lh-row-lead">{lead}</span>
			<div className="min-w-0 flex-1">
				<span className="lh-copy block truncate">{title}</span>
				<span className="lh-sub truncate">
					{done && <span className="mr-1.5 inline-flex items-center gap-1 text-foreground/80" data-testid="sf-done"><CheckIcon className="size-3.5" />Done.</span>}
					{sub}
				</span>
				{doc && (
					<button type="button" onClick={() => router.push(`/doc/${encodeURIComponent(doc.id)}`)} className="lh-sub flex max-w-full items-center gap-1.5 text-left hover:text-foreground" data-testid="sf-doc" title="The document this work is about">
						<FileTextIcon className="size-3.5 shrink-0" /> <span className="truncate">{doc.title}</span>
					</button>
				)}
			</div>
			{!fixed && <button
				type="button"
				onClick={study}
				className={cn("lh-row-go", same && "lh-row-go-on")}
				data-testid="sf-study"
				title={doc ? `Open “${doc.title}” and start the timer for this work` : "Open the course here and start the timer for this work"}
			>
				{same && <i aria-hidden className="size-[7px] rounded-full bg-primary" />}{same ? "Studying" : "Study"}
			</button>}
		</li>
	);
}

/** The second line of a row: its facts joined as one phrase, first letter capital, no separator dots. */
const sentence = (parts: (string | undefined | false)[]) => { const t = parts.filter(Boolean).join(", "); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ""; };

/** StudyFlow's plan, for one course (folder page) or for the day (Today). */
export function StudyflowPlan({ course, data, reload, loading, hideBlock, unpassed, quiet, nameOf }: { /** A course code as the learner reads it (core/course-name.ts courseNamer); the code itself when not given. */ nameOf?: (code: string, folder?: string) => string; /** The course page: no notices (the page shows them under its main step), and nothing at all when there is nothing planned. */ quiet?: boolean; course?: string; data: SfToday | null; reload: (fresh?: boolean) => void; loading: boolean; /** A block shown elsewhere on the page (the Now card): not listed a second time. */ hideBlock?: string; /** Parts of this course not passed yet (course facts): said next to an empty task list. */ unpassed?: readonly string[] }) {
	const [allWork, setAllWork] = useState(false);
	if (!data?.connected) return null;
	const blocks = data.blocks.filter((b) => (!course || b.course === course) && b.id !== hideBlock);
	// An exam whose day has gone by was sat: never listed as work to do (the course's facts hold what came of it).
	const inCourse = data.work.filter((w) => (!course || w.course === course) && !isSatExam(w));
	// A parent task StudyFlow splits into sub-tasks ("X" and "X: Part") has no hours of its own; the sub-tasks carry the work, so the parent row would only repeat them. A task already listed above as a planned block is not listed again.
	const shownTasks = new Set(blocks.map((b) => b.taskId).filter(Boolean));
	const work = inCourse.filter((w) => !shownTasks.has(w.taskId)).sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999));
	const workOf = new Map(data.work.map((w) => [w.taskId, w]));
	const exams = data.exams.filter((e) => !course || e.course === course).slice(0, 3);
	// The course page says the course once, in its heading: its rows do not repeat it.
	const named = (code: string, folder?: string) => (quiet ? "" : nameOf ? nameOf(code, folder) : code);
	if (quiet && !data.stale && !data.error && !blocks.length && !work.length && !exams.length) return null;
	// A course page lists its open work under the day's blocks; Today keeps every course's open work behind one line until asked.
	const workOpen = Boolean(course) || blocks.length === 0 || allWork;
	const workShown = work.slice(0, course ? 12 : 20);
	return (
		<section data-testid="sf-plan">
			<div className="lh-section-head">
				<h2 className="lh-label">{quiet ? "Planned in StudyFlow" : course ? `Planned in StudyFlow for ${nameOf ? nameOf(course) : course}` : "Planned today"}</h2>
				<button type="button" onClick={() => reload(true)} disabled={loading} aria-label="Read StudyFlow again" className="ml-auto text-sm text-muted-foreground hover:text-foreground disabled:opacity-60" data-testid="sf-refresh">{loading ? "Reading" : "Read again"}</button>
			</div>
			{data.stale && <p className="lh-sub mb-2" data-testid="sf-stale">StudyFlow is not answering. This is what was last read, at {fmtTime(Date.parse(data.stale.lastOkAt))}.</p>}
			{data.error && <p className="lh-sub mb-2" data-testid="sf-error">StudyFlow could not be read. Choose Read again; if it keeps failing, check the StudyFlow address in Settings.</p>}
			{!quiet && <div className="mb-2 empty:hidden"><RelayStatus data={data} onChange={() => reload(true)} {...(course ? { course } : {})} /></div>}
			{exams.length > 0 && (
				<ul className="mb-2 flex flex-wrap gap-x-5 gap-y-1" data-testid="sf-exams">
					{exams.map((e) => {
						const days = Math.round((new Date(e.startMs).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
						return (
							<li key={e.id} className="text-[15px]">
								{englishEventTitle(e.title)}
								<span className="ml-1.5 text-sm text-muted-foreground">{fmtDate(e.startMs, { weekday: "short", day: "numeric", month: "short" })}, {days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}</span>
							</li>
						);
					})}
				</ul>
			)}
			{blocks.length > 0 && (
				<ul className="lh-rows">
					{blocks.map((b) => (
						b.kind === "event" ? <Row key={b.id} fixed lead={`${hm(b.startMs)}–${hm(b.endMs)}`} title={englishEventTitle(b.title)} sub="Your event" past={b.isPast} target={targetFor({ ...b }, undefined)} /> :
						<Row key={b.id} lead={`${hm(b.startMs)}–${hm(b.endMs)}`} title={blockLabel(b.title, b.course).title} sub={sentence([blockLabel(b.title, b.course).context, named(b.course, b.folder), b.kind !== "study" && b.kind !== "other" ? b.kind : ""])} folder={b.folder} doc={b.doc} done={b.done} past={b.isPast} target={targetFor({ ...b, title: `${b.title} (${hm(b.startMs)})`, ...(b.taskId ? { taskId: b.taskId } : {}) }, b.taskId ? workOf.get(b.taskId) : undefined)} />
					))}
				</ul>
			)}
			{work.length > 0 && !workOpen && <button type="button" onClick={() => setAllWork(true)} className="lh-quiet-link mt-2.5" data-testid="sf-work-open">Show the {work.length} open {work.length === 1 ? "task" : "tasks"} in every course</button>}
			{work.length > 0 && workOpen && (
				<div className={cn(blocks.length > 0 && "mt-9")} data-testid="sf-work">
					{(blocks.length > 0 || !quiet) && <div className="lh-section-head"><h3 className="lh-label">Open work{course ? "" : " in every course"}</h3><span className="ml-auto text-sm text-muted-foreground">{work.length} {work.length === 1 ? "task" : "tasks"}</span></div>}
					<ul className="lh-rows">
						{workShown.map((w) => {
							const part = subTaskOf(w, data.work);
							const due = fmtDueParts(w.dueAtMs, w.daysLeft);
							return <Row key={w.taskId} lead={due?.date ?? ""} title={taskTitle(part?.step ?? w.title)} sub={sentence([named(w.course, w.folder), part ? `part of ${taskTitle(part.parent.title)}` : hasSubTasks(w, data.work) ? "hand-in" : "", fmtHours(w.remainingHours) ? `${fmtHours(w.remainingHours)} to do` : "", due?.when])} folder={w.folder} doc={w.doc} target={targetFor(w, w)} />;
						})}
					</ul>
					{work.length > workShown.length && <p className="lh-sub mt-2.5">{work.length - workShown.length} more are in StudyFlow.</p>}
				</div>
			)}
			{!data.error && !data.stale && blocks.length === 0 && work.length === 0 && <p className="lh-copy border-y py-3 text-muted-foreground" data-testid="sf-empty">{emptyPlanText(course, data, loading, unpassed)}</p>}
		</section>
	);
}

/** The line under an empty plan. While a read is pending the plan is not known, so it never says "nothing"; with a course it says what is left in the course's own facts. */
export function emptyPlanText(course: string | undefined, data: Pick<SfToday, "refreshing">, loading: boolean, unpassed?: readonly string[]): string {
	if (data.refreshing || loading) return "Reading StudyFlow…";
	if (!course) return "Nothing planned in StudyFlow today.";
	if (!unpassed) return "Reading StudyFlow…"; // the course's own facts have not arrived: not known yet
	const n = unpassed.length;
	if (!n) return "No open tasks in StudyFlow for this course.";
	return `No open tasks in StudyFlow. ${n} ${n === 1 ? "part is" : "parts are"} not passed yet: ${unpassed.join(", ")}.`;
}
