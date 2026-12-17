"use client";

import { Button } from "@/components/ui/button";
import { readableDocTitle } from "@/src/core/doc-title";
import { ConceptName } from "@/components/concept-name";
import { fmtDate, fmtDue } from "@/src/core/when";
import { dueText } from "@/src/core/moved-today";
import { NEXT_RETRY_MS, shouldRefetchNext } from "@/src/core/refetch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpIcon, CheckIcon, ChevronRightIcon, PlayIcon } from "lucide-react";
import { SavedLine } from "@/components/saved-view";
import { useServerEvent } from "@/components/server-events";
import { TopBar } from "@/components/top-bar";
import { useSidebar } from "@/components/sidebar";
import { StudyflowPlan, useStudyflow } from "@/components/studyflow-panel";
import { courseNamer, shownCourseName } from "@/src/core/course-name";
import { sessionPath } from "@/components/study-session";
import { useStudyTimer } from "@/components/study-timer";
import { pickContinue, pickNextDue } from "@/components/today-continue";
import { StateDot } from "@/components/concept-panel";
import { daysUntil, type ConceptSummary, type FolderSummary, type LibraryDoc } from "@/src/core";
import { SessionStarter } from "@/components/start-session";
import { SkeletonRows } from "@/components/ui/states";
import { dedupedFetch } from "@/lib/dedupe-fetch";

interface Session { id: string; at: string; minutes: number; label: string; folder?: string; studyflow?: unknown; waiting?: boolean }
/** Minutes StudyFlow's own Focus, ticks or logs counted today, beyond what was studied here (counted once). */
interface StudiedThere { dayMs: number; course: string; minutes: number; folder?: string }
interface NextIdea { name: string; state: ConceptSummary["state"]; courses: string[]; reasons: string[] }

const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`);

/**
 * Today: where a study day starts, and only that (11 Nov: "you're mixing up different pages"). One box to start a chat, the
 * thing to do now, what is due next, and the day's plan behind "Your day". Courses live in the sidebar and on their own pages;
 * links between courses live on the concept map. The last line says what is saved and leads to the Saved page.
 */
export function TodayView() {
	const router = useRouter();
	const sf = useStudyflow();
	const [folders, setFolders] = useState<FolderSummary[]>([]);
	const [docs, setDocs] = useState<LibraryDoc[]>([]);
	const [reading, setReading] = useState<Record<string, { section: string; index: number; of: number; at: string }>>({});
	const [sessions, setSessions] = useState<Session[]>([]);
	const [studiedThere, setStudiedThere] = useState<StudiedThere[]>([]);
	const [due, setDue] = useState<number | null>(null);
	const [next, setNext] = useState<NextIdea[]>([]);
	const [nextWaiting, setNextWaiting] = useState(true); // true until the first answer: Study next holds its place
	const nextTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const alive = useRef(true);
	const [want, setWant] = useState("");
	const timer = useStudyTimer();
	const [starting, setStarting] = useState(false);
	const [chatting, setChatting] = useState(false);
	// The next thing to study, judged from the plan, the open work and the exams: one tap starts it as a running session.
	const cont = useMemo(() => pickContinue(sf.data, folders, Date.now()), [sf.data, folders]);
	/** Courses are named, not coded, wherever Today says one (core/course-name.ts). */
	const nameOf = useMemo(() => courseNamer(folders, sf.data?.courseFolders), [folders, sf.data?.courseFolders]);
	const carryOn = async () => {
		if (!cont || starting) return;
		setStarting(true);
		timer.switchTo(cont.target);
		try { router.push(await sessionPath(cont.to, cont.target, cont.hasDoc)); } finally { setStarting(false); }
	};
	useEffect(() => { alive.current = true; return () => { alive.current = false; if (nextTimer.current) clearTimeout(nextTimer.current); }; }, []);
	/** /api/next answers from StudyFlow's last read; while a fresh read is under way (pending/stale) ask again, a few times. */
	const loadNext = useCallback(async (tries = 0, fresh = false): Promise<void> => {
		if (nextTimer.current) { clearTimeout(nextTimer.current); nextTimer.current = null; }
		try {
			const res = await dedupedFetch("/api/next", { cache: "no-store", shareMs: fresh || tries > 0 ? 0 : undefined });
			if (!res.ok || !alive.current) return;
			const b = (await res.json()) as { next: NextIdea[]; stale?: boolean; pending?: boolean };
			if (!alive.current) return;
			setNext(b.next);
			const again = shouldRefetchNext(b, tries);
			setNextWaiting(Boolean(b.pending) && b.next.length === 0 && again);
			if (again) nextTimer.current = setTimeout(() => void loadNext(tries + 1), NEXT_RETRY_MS);
		} catch { if (alive.current) setNextWaiting(false); }
	}, []);
	const load = useCallback(async (fresh = false, only?: "sf") => {
		// Each source fills its own part as soon as it arrives; /api/next can take seconds and nothing waits for it.
		const get = async <T,>(url: string, use: (body: T) => void) => {
			try { const res = await dedupedFetch(url, { cache: "no-store", shareMs: fresh ? 0 : undefined }); if (res.ok) use((await res.json()) as T); } catch { /* this part stays as it was */ }
		};
		await Promise.all(only === "sf" ? [
			get<{ folders: FolderSummary[] }>("/api/folders", (b) => setFolders(b.folders)),
			loadNext(0, true),
		] : [
			get<{ folders: FolderSummary[] }>("/api/folders", (b) => setFolders(b.folders)),
			get<{ docs: LibraryDoc[]; reading?: Record<string, { section: string; index: number; of: number; at: string }> }>("/api/library", (b) => { setDocs(b.docs); setReading(b.reading ?? {}); }),
			get<{ sessions: Session[]; studyflow?: StudiedThere[] }>("/api/study", (b) => { setSessions(b.sessions); setStudiedThere(b.studyflow ?? []); }),
			get<{ due: unknown[] }>("/api/review", (b) => setDue(b.due.length)),
			loadNext(0, fresh),
			]);
	}, [loadNext]);
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => void load(true));
	// Reading StudyFlow fills in the folders' exam dates: read the courses and Study next again, so they
	// show the exams rather than change a moment after the page appears.
	const sfRead = sf.data?.fetchedAt;
	useEffect(() => { if (sfRead) void load(true, "sf"); }, [sfRead, load]); // only what StudyFlow changes: the courses (exam dates) and Study next

	const exams = folders.filter((f) => f.examDate).map((f) => ({ f, days: daysUntil(f.examDate!) })).filter((e) => e.days >= 0).sort((a, b) => a.days - b.days);
	// Where you stopped reading, newest first; with nothing read yet, what is new in the library.
	const read = docs.filter((d) => reading[d.id]).sort((a, b) => reading[b.id]!.at.localeCompare(reading[a.id]!.at)).slice(0, 5);
	const recent = read.length ? read : [...docs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
	const when = (iso: string) => {
		const t = new Date(iso);
		const d = -daysUntil(`${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`);
		return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
	};

	const sPlan = (
		<>
						{!sf.data ? <SkeletonRows rows={3} label="Reading your StudyFlow" /> : <StudyflowPlan data={sf.data} nameOf={nameOf} reload={(fresh) => void sf.reload(fresh)} loading={sf.loading} />}
		</>
	);
	const head = (title: string) => <div className="lh-section-head"><h2 className="lh-label">{title}</h2></div>;
	const sReview = (
		<>
						{due === null || due > 0 ? (
							<section data-testid="today-review-row">
								{head("Review")}
								<div className="lh-rows">
									<div className="lh-row">
										<div className="min-w-0 flex-1">
											<span className="lh-copy block" data-testid="today-due">{dueText(due)}</span>
											{exams[0] && <span className="lh-sub">{exams.slice(0, 2).map((e) => `${shownCourseName(e.f)} exam ${e.days === 0 ? "today" : e.days === 1 ? "tomorrow" : `in ${e.days} days`}`).join(", ")}</span>}
										</div>
										{due !== null && (
											<span className="flex shrink-0 items-center gap-4 text-sm">
												<button type="button" onClick={() => router.push("/review?listen=1")} className="text-muted-foreground hover:text-foreground" title="Review by ear: hear each question, answer out loud, hear the answer" data-testid="today-listen">Listen</button>
												<button type="button" onClick={() => router.push("/review")} className="lh-act" data-testid="today-review">Review</button>
											</span>
										)}
									</div>
								</div>
							</section>
						) : null}
		</>
	);
	const sNext = (
		<>
						{next.length === 0 && nextWaiting && (
							<section data-testid="today-next-loading">
								{head("Study next")}
								<SkeletonRows rows={3} className="mt-2" label="Reading your StudyFlow" />
							</section>
						)}
						{next.length > 0 && (
							<section data-testid="today-next">
								{head("Study next")}
								<ul className="lh-rows">
									{next.map((x) => (
										<li key={x.name} className="lh-row" data-testid="today-next-item">
											<StateDot state={x.state} />
											<div className="min-w-0 flex-1">
												<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(x.name)}`)} className="lh-copy block max-w-full truncate text-left hover:underline hover:decoration-rule-strong hover:underline-offset-[3px]"><ConceptName name={x.name} /></button>
												<span className="lh-sub truncate" data-testid="today-next-why">{x.reasons.join(", ")}</span>
											</div>
											<button type="button" onClick={() => router.push(`/path/${encodeURIComponent(x.name)}`)} className="lh-row-go" title="What to learn first, in order">Path</button>
										</li>
									))}
								</ul>
							</section>
						)}
		</>
	);
	const sReading = (
		<>
						{recent.length > 0 && (
							<section>
								{head(read.length ? "Pick up reading" : "New in your library")}
								<ul className="lh-rows" data-testid="today-reading">
									{recent.map((d) => {
										const at = reading[d.id];
										return (
											<li key={d.id} className="lh-row">
												<button type="button" onClick={() => router.push(at ? `/doc/${d.id}?s=${encodeURIComponent(at.section)}` : `/doc/${d.id}`)} className="min-w-0 flex-1 text-left" data-testid="today-reading-doc">
													<span className="lh-copy block truncate">{readableDocTitle(d.title)}</span>
													{at && <span className="lh-sub">{at.of > 1 ? `Part ${at.index + 1} of ${at.of}, ` : ""}{when(at.at)}</span>}
												</button>
												{at && <button type="button" onClick={() => router.push(`/doc/${d.id}?s=${encodeURIComponent(at.section)}&listen=1`)} className="lh-row-go" title="Listen from where you stopped" aria-label={`Listen to ${readableDocTitle(d.title)} from where you stopped`} data-testid="today-reading-listen">Listen</button>}
											</li>
										);
									})}
								</ul>
							</section>
						)}
		</>
	);
	const sStudied = (
		<>
						{(sessions.length > 0 || studiedThere.length > 0) && (
							<section>
								{head("Studied today")}
								<ul className="lh-rows">
									{sessions.map((s) => (
										<li key={s.id} className="lh-row">
											<span className="lh-row-lead">{dur(s.minutes)}</span>
											<span className="lh-copy min-w-0 flex-1 truncate">{s.label}</span>
											{s.studyflow ? (s.waiting
												? <span className="flex shrink-0 items-center gap-2 text-sm text-primary" title="Not in StudyFlow yet. It is sent by itself as soon as StudyFlow answers." data-testid="today-session-waiting"><i aria-hidden className="size-[7px] rounded-full ring-[1.5px] ring-inset ring-primary" />On the way to StudyFlow</span>
												: <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground"><CheckIcon className="size-3.5 text-foreground/70" />In StudyFlow</span>) : null}
										</li>
									))}
									{studiedThere.map((t) => (
										<li key={`${t.dayMs}-${t.course}`} className="lh-row" data-testid="today-studied-there">
											<span className="lh-row-lead">{dur(t.minutes)}</span>
											<span className="lh-copy min-w-0 flex-1 truncate">{nameOf(t.course, t.folder)}</span>
											<span className="shrink-0 text-sm text-muted-foreground">Studied in StudyFlow</span>
										</li>
									))}
								</ul>
							</section>
						)}
		</>
	);

	// Studied today in one visible line (this app's sessions and StudyFlow's own minutes, counted once); the list is under "Your day".
	const studiedHere = sessions.reduce((n, s) => n + s.minutes, 0);
	const studiedInSf = studiedThere.reduce((n, t) => n + t.minutes, 0);
	const nextDue = useMemo(() => pickNextDue(sf.data, Date.now()), [sf.data]);
	const nextDueText = nextDue ? fmtDue(nextDue.dueAtMs, nextDue.daysLeft) : undefined;
	const { open: sidebarOpen, ready } = useSidebar();
	const barClass = ready ? (sidebarOpen ? "hidden" : "") : "hidden in-[html[data-sidebar=closed]]:block";
	const [dayOpen, setDayOpen] = useState(false);
	const [dueBusy, setDueBusy] = useState<"" | "chat" | "done">("");
	const [dueNote, setDueNote] = useState("");
	/** The next-due line is actionable: a chat about it, or mark it done in StudyFlow (same write path as the tutor's). */
	const dueChat = () => {
		if (!nextDue || dueBusy) return;
		setDueBusy("chat");
		const t = `Let's work on ${nextDue.label} (${nameOf(nextDue.course)}).`;
		void new SessionStarter().start({ title: t, kind: "companion" }, fetch).then((href) => router.push(href)).catch(() => router.push(`/chat/new?topic=${encodeURIComponent(t)}`)).finally(() => setDueBusy(""));
	};
	const dueDone = async () => {
		if (!nextDue?.taskId || dueBusy) return;
		setDueBusy("done"); setDueNote("");
		try {
			const res = await fetch("/api/studyflow/done", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ taskId: nextDue.taskId }) });
			const b = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) setDueNote(b.error ?? "StudyFlow did not take that.");
			else void sf.reload(true);
		} catch { setDueNote("StudyFlow did not answer."); } finally { setDueBusy(""); }
	};
	/** One input: Enter starts the general chat (the companion) with the typed text as its first message. */
	const startChat = () => {
		const w = want.trim();
		if (!w || chatting) return;
		setChatting(true);
		void new SessionStarter().start({ title: w, kind: "companion" }, fetch).then((href) => router.push(href)).catch(() => router.push(`/chat/new?topic=${encodeURIComponent(w)}`)).finally(() => setChatting(false));
	};

	// The pick's last word is when it is ("on now until 20:29", "planned 20:39"): that leads the card; the rest says where it belongs.
	const contParts = cont ? cont.why.split(" · ") : [];
	const contWhen = contParts.length && /^(on now|planned)\b/.test(contParts[contParts.length - 1]!) ? contParts.pop()! : "";
	const fact = "flex items-baseline text-[15.5px] text-[#bcc3bb]";
	const factLabel = "w-[5.75rem] shrink-0 text-muted-foreground";

	return (
		<div className="@container flex min-h-full flex-col" data-testid="today-view">
			<div className={`sticky top-0 z-10 bg-background ${barClass}`}><TopBar /></div>
			<div className="mx-auto w-full max-w-[45rem] flex-1 px-4 pb-24 pt-[max(11vh,4.5rem)] sm:px-6">
				<p className="mb-2.5 text-[14.5px] text-muted-foreground" data-testid="today-date" suppressHydrationWarning>{fmtDate(Date.now(), { weekday: "long", day: "numeric", month: "long" })}</p>
				<h1 className="lh-title">What do you want to study?</h1>
				<form onSubmit={(e) => { e.preventDefault(); startChat(); }} className="mt-6 flex h-[58px] items-center gap-2.5 rounded-2xl border border-rule-strong bg-card pl-5 pr-2.5 focus-within:border-foreground/45" data-testid="today-understand">
					<input value={want} onChange={(e) => setWant(e.target.value)} autoFocus autoComplete="off" placeholder="Any topic, a question, or something from a course" aria-label="What do you want to study?" className="min-w-0 flex-1 bg-transparent py-2 text-[17px] outline-none placeholder:text-muted-foreground" data-testid="today-input" />
					<Button type="submit" disabled={!want.trim() || chatting} variant={want.trim() ? "default" : "quiet"} size="icon" className="rounded-[10px]" title="Start a chat" aria-label="Start a chat" data-testid="today-study"><ArrowUpIcon className="size-[18px]" /></Button>
				</form>

				<div className="mt-9 flex flex-col" data-testid="today-lines">
					{!sf.data && <p className="py-1.5 text-[15.5px] text-muted-foreground" role="status" data-testid="today-continue-loading">Reading your StudyFlow…</p>}
					{cont && (
						<div className="flex items-center gap-4 rounded-[14px] border bg-card py-[18px] pl-5 pr-[18px]" data-testid="today-continue">
							<div className="min-w-0 flex-1">
								<p className="flex items-center gap-2 text-[13.5px] font-semibold text-primary"><i aria-hidden className="size-[7px] rounded-full bg-primary" />{contWhen ? contWhen.charAt(0).toUpperCase() + contWhen.slice(1) : "Next up"}</p>
								<p className="mt-0.5 truncate text-[19px] font-semibold" data-testid="today-continue-title">{cont.title}</p>
								{contParts.length > 0 && <p className="truncate text-[14.5px] text-muted-foreground">{contParts.join(", ")}</p>}
							</div>
							<Button type="button" onClick={() => void carryOn()} disabled={starting} className="h-[42px] shrink-0 rounded-[10px] pl-4 pr-[18px] text-[15px]" data-testid="today-continue-go"><PlayIcon className="size-3 fill-current" />{timer.state && cont.target.label === timer.state.target.label ? "Back to it" : "Continue"}</Button>
						</div>
					)}
					<div className="mt-7 flex flex-col gap-2 empty:hidden">
						{studiedHere + studiedInSf > 0 && (
							<p className={fact} data-testid="today-studied-line"><span className={factLabel}>Studied</span><span className="min-w-0"><b className="font-semibold text-foreground">{dur(studiedHere + studiedInSf)}</b> today{studiedHere > 0 && studiedInSf > 0 ? ` (${dur(studiedHere)} here, ${dur(studiedInSf)} in StudyFlow)` : studiedInSf > 0 ? ", in StudyFlow" : ""}</span></p>
						)}
						{nextDue && nextDueText && (
							<p className={fact} data-testid="today-next-due"><span className={factLabel}>Next due</span><span className="min-w-0"><b className="font-semibold text-foreground">{nextDue.label}</b> in {nameOf(nextDue.course)}, {nextDueText.replace(/^due /, "").replace(" · ", ", ")}. <button type="button" onClick={dueChat} disabled={Boolean(dueBusy)} className="text-foreground underline decoration-rule-strong underline-offset-[3px] hover:decoration-foreground" data-testid="today-next-due-chat">Open a chat</button>{nextDue.taskId && <>{" · "}<button type="button" onClick={() => void dueDone()} disabled={Boolean(dueBusy)} className="text-foreground underline decoration-rule-strong underline-offset-[3px] hover:decoration-foreground" data-testid="today-next-due-done">{dueBusy === "done" ? "Marking…" : "Mark done"}</button></>}{dueNote && <span className="ml-2 text-destructive" role="status">{dueNote}</span>}</span></p>
						)}
						{due !== null && due > 0 && (
							<p className={fact} data-testid="today-review-due"><span className={factLabel}>Review</span><span className="min-w-0">{due} {due === 1 ? "idea is" : "ideas are"} due. <button type="button" onClick={() => router.push("/review")} className="text-foreground underline decoration-rule-strong underline-offset-[3px] hover:decoration-foreground" data-testid="today-review-due-go">Review {due === 1 ? "it" : "them"}</button></span></p>
						)}
					</div>
				</div>

				<button type="button" onClick={() => setDayOpen((v) => !v)} aria-expanded={dayOpen} className="-ml-1 mt-7 flex items-center gap-1.5 rounded p-1 text-[14.5px] text-muted-foreground hover:text-foreground" data-testid="today-day-toggle">
					<ChevronRightIcon className={`size-3.5 transition-transform ${dayOpen ? "rotate-90" : ""}`} />Your day
				</button>
				{dayOpen && (
					<div className="mt-4 flex flex-col gap-9" data-testid="today-day">
						{sPlan}{sReview}{sNext}{sReading}{sStudied}
					</div>
				)}

				<SavedLine className="mt-11" />
			</div>
		</div>
	);
}
