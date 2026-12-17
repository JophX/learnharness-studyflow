"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { CheckIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { attachChoices, type AttachChoice } from "@/components/study-attach";
import { SessionReport, type SessionReportData } from "@/components/session-report";
import { belongsToOtherSession, belongsToOtherWork, chatIdOfPath, creditOnSwitch, dayKey, workOfLocation, elapsedMs, finishProblem, restoreTimer, sameTarget } from "@/components/study-timer-guard";

/**
 * The study timer: how long was spent studying here, and on what. It runs in the
 * corner while you read, ask the teacher or review. Finish keeps the session and,
 * when it is tied to StudyFlow work, sends the minutes there (the same call
 * StudyFlow's own Focus finish makes), plus a step done if you say so.
 */

export interface StudyTarget {
	/** Folder slug being studied. */
	folder?: string;
	label: string;
	doc?: string;
	chat?: string;
	/** The minutes this session is meant to take (a catch-up session), shown next to the clock. */
	minutes?: number;
	/** The StudyFlow work this time belongs to. */
	studyflow?: { taskId?: string; blockId?: string; course?: string; step?: { courseId: string; nodeId: string; label?: string } };
}

interface TimerState {
	target: StudyTarget;
	/** When the current running stretch began (ms), or null when paused. */
	since: number | null;
	/** Milliseconds banked from earlier stretches. */
	banked: number;
	/** Last moment this page saw the timer running; time after it (browser closed) is never counted. */
	seen?: number;
	/** Day started; StudyFlow-tied timers never carry into another day. */
	day?: string;
	/** The StudyFlow block that was active for this folder's course when the timer started: the session keeps it (the server looks it up again by task if StudyFlow moved or re-created it). */
	captured?: { course: string; taskId?: string; blockId?: string; step?: { courseId: string; nodeId: string; label?: string } };
}

interface TimerApi {
	running: boolean;
	state: TimerState | null;
	/** Retired: the sidebar no longer offers a timer; start one from the course's menu. Kept so old callers compile. */
	offer: (target: StudyTarget) => void;
	start: (target: StudyTarget) => void;
	/** Start timing other work: a running timer for something else is credited its minutes first, never dropped and never asked about. */
	switchTo: (target: StudyTarget) => void;
	/** Same session, now known to belong to a course: the clock keeps running. */
	retarget: (target: StudyTarget) => void;
	minutes: number;
}

const KEY = "lh:study-timer";
const Ctx = createContext<TimerApi | null>(null);
const DockCtx = createContext<React.ReactNode>(null);

export function useStudyTimer(): TimerApi {
	return useContext(Ctx) ?? { running: false, state: null, offer: () => {}, start: () => {}, switchTo: () => {}, retarget: () => {}, minutes: 0 };
}

const elapsed = (s: TimerState | null, now: number) => (s ? elapsedMs(s, now) : 0);

export function StudyTimerProvider({ children }: { children: React.ReactNode }) {
	const [state, setState] = useState<TimerState | null>(null);
	// Minutes of a timer we switched away from that the server refused or never got: kept here, shown, retryable.
	const [unsaved, setUnsaved] = useState<{ label: string; minutes: number; body: string; why: string } | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const [finishing, setFinishing] = useState(false);
	// What the Finish card shows after Save: the timer is stopped (state is null, "studying now" is cleared), the card stays for the result and Undo.
	const [saved, setSaved] = useState<TimerState | null>(null);
	const pathname = usePathname();
	const chatId = chatIdOfPath(pathname);

	useEffect(() => {
		try {
			// Never trust the stored timer blindly: stale time away is dropped, a leftover is discarded.
			const restored = restoreTimer<TimerState>(localStorage.getItem(KEY), Date.now());
			if (restored) setState(restored); // (storage blocked or unreadable, caught below: the timer starts fresh and still runs in memory)
			else localStorage.removeItem(KEY);
		} catch {}
	}, []);
	useEffect(() => {
		try {
			if (state) localStorage.setItem(KEY, JSON.stringify({ ...state, seen: Date.now() })); // (storage blocked, caught below: the timer keeps running in memory; only a reload would lose it)
			else localStorage.removeItem(KEY);
		} catch {}
	}, [state]);
	useEffect(() => {
		if (!state || state.since === null) return;
		const t = setInterval(() => {
			const n = Date.now();
			setNow(n);
			try { localStorage.setItem(KEY, JSON.stringify({ ...state, seen: n })); } catch {} // same as above: storage is a convenience, the in-memory timer is the truth
		}, 15_000);
		setNow(Date.now());
		return () => clearInterval(t);
	}, [state]);
	// Catch-up safety net: when the target minutes are up, wake the teacher once for the still-to-do list (never blocks).
	const wrapped = useRef<string | null>(null);
	const wrapUp = useCallback((chat?: string) => {
		if (!chat || wrapped.current === chat) return;
		wrapped.current = chat;
		void fetch(`/api/chats/${encodeURIComponent(chat)}/wrap-up`, { method: "POST" }).catch(() => {}); // best-effort nudge to the teacher; the timer's own Finish does not depend on it // cosmetic read (what runs elsewhere / progress / attach choices): the chip stays as it was, the next poll or open retries
	}, []);
	useEffect(() => {
		const t = state?.target;
		if (t?.minutes && t.chat && state && elapsed(state, now) >= t.minutes * 60_000) wrapUp(t.chat);
	}, [state, now, wrapUp]);

	// A timer with no StudyFlow work of its own keeps the block that was running for its course when it started, not whichever
	// block ranks first at Finish (StudyFlow may have moved or replanned in between).
	const captureTried = useRef<string | null>(null);
	useEffect(() => {
		if (!state) { captureTried.current = null; return; }
		const folder = state.target.folder;
		const id = `${state.day}|${state.target.label}`;
		if (state.target.studyflow || state.captured || !folder || captureTried.current === id) return;
		captureTried.current = id;
		void fetch("/api/studyflow", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d: { connected?: boolean; blocks?: { id: string; course: string; folder?: string; taskId?: string; kind: string; isActive: boolean; done?: boolean }[] } | null) => {
			const b = d?.connected ? d.blocks?.find((x) => x.folder === folder && x.isActive && !x.done && x.kind === "study") : undefined;
			if (b) setState((s) => (s && !s.captured && !s.target.studyflow && `${s.day}|${s.target.label}` === id ? { ...s, captured: { course: b.course, blockId: b.id, ...(b.taskId ? { taskId: b.taskId } : {}) } } : s));
		}).catch(() => {}); // cosmetic read: without it Finish picks the likely block as before
	}, [state]);

	const start = useCallback((target: StudyTarget) => {
		setState({ target, since: Date.now(), banked: 0, day: dayKey(Date.now()) });
	}, []);

	const sendCredit = useCallback(async (label: string, minutes: number, body: string) => {
		let why = "";
		try {
			const res = await fetch("/api/study", { method: "POST", headers: { "Content-Type": "application/json" }, body });
			if (res.ok) { setUnsaved((u) => (u && u.body === body ? null : u)); return; }
			why = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The server answered ${res.status}.`;
		} catch { why = "The app could not be reached."; }
		setUnsaved({ label, minutes, body, why });
	}, []);

	const stateRef = useRef(state);
	stateRef.current = state;
	const switchTo = useCallback((target: StudyTarget) => {
		const cur = stateRef.current;
		if (cur && sameTarget(cur.target, target)) return;
		// A conversation's time is measured and credited by the server (it goes quiet, it is counted once); only other timers are credited here.
		const minutes = cur && !cur.target.chat ? creditOnSwitch(cur, Date.now()) : null;
		start(target);
		if (!cur || minutes === null) return;
		// The old timer's minutes go to what it was timing (as its own Finish would), in the background.
		const sf = cur.target.studyflow;
		void sendCredit(cur.target.label, minutes, JSON.stringify({
			minutes, label: cur.target.label, folder: cur.target.folder, doc: cur.target.doc, chat: cur.target.chat,
			...(sf ? { studyflow: { taskId: sf.taskId, blockId: sf.blockId, course: sf.course } } : {}),
		}));
	}, [start, sendCredit]);

	// StudyFlow sees what runs here: when it starts, while it runs (a closed PC goes stale there), and when it ends.
	const startedAt = useRef(0);
	const announced = useRef(false);
	const targetKey = state ? JSON.stringify(state.target) : "";
	useEffect(() => {
		const post = (body: unknown) => void fetch("/api/studyflow/now", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {}); // heartbeat: re-sent every 5 minutes, so one miss costs nothing // cosmetic read (what runs elsewhere / progress / attach choices): the chip stays as it was, the next poll or open retries
		if (!targetKey) {
			if (announced.current) post({ stop: true });
			announced.current = false;
			return;
		}
		const target = JSON.parse(targetKey) as StudyTarget;
		if (!announced.current || !startedAt.current) startedAt.current = Date.now();
		const send = () => post({ label: target.label, startedMs: startedAt.current, ...(target.studyflow?.course ? { course: target.studyflow.course } : {}), ...(target.studyflow?.taskId ? { taskId: target.studyflow.taskId } : {}), ...(target.studyflow?.blockId ? { blockId: target.studyflow.blockId } : {}) });
		send();
		announced.current = true;
		const beat = setInterval(send, 5 * 60_000);
		return () => clearInterval(beat);
	}, [targetKey]);

	// And what runs in StudyFlow shows here.
	const [elsewhere, setElsewhere] = useState<ElsewhereNow | null>(null);
	useEffect(() => {
		const read = () => {
			if (document.visibilityState !== "visible") return;
			void fetch("/api/studyflow/now", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((b: { now?: ElsewhereNow | null } | null) => {
				if (b) setElsewhere(b.now?.source === "studyflow" ? b.now : null);
			}).catch(() => {}); // cosmetic read (what runs elsewhere / progress / attach choices): the chip stays as it was, the next poll or open retries
		};
		read();
		const poll = setInterval(read, 15_000);
		return () => clearInterval(poll);
	}, []);
	const offer = useCallback((_target: StudyTarget) => {}, []);
	const retarget = useCallback((target: StudyTarget) => setState((s) => (s ? { ...s, target } : s)), []);
	const api = useMemo<TimerApi>(() => ({ running: state !== null, state, offer, start, switchTo, retarget, minutes: Math.round(elapsed(state, now) / 60000) }), [state, offer, start, switchTo, retarget, now]);

	// The running session lives in the sidebar's bottom area (<StudyTimerDock />), never floating over the page.
	const dock = (
			<div className="flex flex-col gap-2 px-3 pb-1 pt-2" data-testid="study-timer-dock">
				{finishing && (state ?? saved) && (
					// In the dock's own flow, above the timer bar, never floating: the list above gives way, so no sidebar control (new session, new course, a row) is ever covered. Taller than the cap: it scrolls inside.
					<div className="max-h-[min(55vh,34rem)] overflow-y-auto rounded-lg border shadow-sm" data-testid="study-finish-wrap">
						<FinishCard state={(state ?? saved)!} chatId={chatId} minutes={Math.max(1, Math.round(elapsed(state ?? saved, Date.now()) / 60000))} onSaved={() => { setSaved(stateRef.current); setState(null); }} onDone={() => { setFinishing(false); setState(null); setSaved(null); }} onCancel={() => { setFinishing(false); setSaved(null); }} />
					</div>
				)}
				{unsaved && (
					<div role="alert" data-testid="study-credit-unsaved" className="rounded-lg border border-red-400/50 bg-background/95 px-3 py-2 text-xs shadow-lg backdrop-blur">
						<p>{unsaved.minutes} min on “{unsaved.label}” were not saved. {unsaved.why}</p>
						<div className="mt-1.5 flex gap-2">
							<button type="button" className="rounded bg-foreground px-2 py-0.5 text-background" onClick={() => void sendCredit(unsaved.label, unsaved.minutes, unsaved.body)}>Try again</button>
							<button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setUnsaved(null)}>Drop these minutes</button>
						</div>
					</div>
				)}
				{!saved && elsewhere && <ElsewhereChip now={elsewhere} at={now} alsoHere={state !== null} />}
				{state ? (
					<div className="flex items-center gap-2 rounded-full border bg-background/95 px-3 py-1.5 text-xs" data-testid="study-timer">
						<span className={cn("size-2 rounded-full", state.since !== null ? "animate-pulse bg-emerald-500" : "bg-muted-foreground/50")} />
						<span className="min-w-0 flex-1 truncate" data-testid="study-timer-label">{state.target.label}</span>
						<button type="button" aria-label={state.since !== null ? "Pause" : "Resume"} onClick={() => setState((s) => (s ? (s.since !== null ? { ...s, banked: elapsed(s, Date.now()), since: null } : { ...s, since: Date.now() }) : s))} className="rounded p-0.5 text-muted-foreground hover:text-foreground">
							{state.since !== null ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
						</button>
						<button type="button" onClick={() => { if (state.target.minutes) wrapUp(state.target.chat); setFinishing(true); }} className="rounded bg-foreground px-2 py-0.5 text-background" data-testid="study-timer-finish">Finish</button>
					</div>
				) : null}
			</div>
	);

	return (
		<Ctx.Provider value={api}>
			<DockCtx.Provider value={state || saved || unsaved || elsewhere ? dock : null}>{children}</DockCtx.Provider>
		</Ctx.Provider>
	);
}

/** The session timer's place: the sidebar's bottom area. Renders nothing when there is nothing to show. */
export function StudyTimerDock() {
	return <>{useContext(DockCtx)}</>;
}

interface ElsewhereNow {
	source: string;
	label: string;
	course?: string;
	taskId?: string;
	blockId?: string;
	startedMs: number;
	folder?: string;
}

/** Studying in StudyFlow right now: say so, and offer to carry on here. */
function ElsewhereChip({ now, at, alsoHere }: { now: ElsewhereNow; at: number; alsoHere?: boolean }) {
	const router = useRouter();
	const minutes = Math.max(0, Math.round((at - now.startedMs) / 60000));
	const q = new URLSearchParams({ ...(now.course ? { course: now.course } : {}), ...(now.taskId ? { task: now.taskId } : {}), ...(now.blockId ? { block: now.blockId } : {}) });
	const here = now.course && (now.taskId || now.blockId) ? `/study?${q.toString()}` : now.folder ? `/folder/${now.folder}` : null;
	return (
		<div className="flex items-center gap-2 rounded-full border bg-background/95 px-3 py-1.5 text-xs" data-testid="study-elsewhere">
			<span className="size-2 shrink-0 animate-pulse rounded-full bg-sky-500" />
			<span className="truncate">Studying in StudyFlow: {now.label} · {minutes} min{alsoHere ? " (your timer here runs too)" : ""}</span>
			{!alsoHere && here && <button type="button" onClick={() => router.push(here)} className="shrink-0 underline" data-testid="study-elsewhere-open">Open here</button>}
		</div>
	);
}

function FinishCard({ state, chatId, minutes, onSaved, onDone, onCancel }: { state: TimerState; chatId?: string; minutes: number; /** The session was saved: the timer stops (the card stays for the result and Undo). */ onSaved: () => void; onDone: () => void; onCancel: () => void }) {
	// The field holds what is typed (it may be empty for a moment); it is checked on Save.
	const [minsText, setMinsText] = useState(String(minutes));
	const parsed = Math.round(Number(minsText));
	const mins = minsText.trim() && parsed >= 1 && parsed <= 600 ? parsed : null;
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const router = useRouter();
	// A timer with no StudyFlow work can be attached to a block or open work right here; its own course's is chosen already.
	const [attached, setAttached] = useState<AttachChoice | null>(null);
	const [choices, setChoices] = useState<{ choices: AttachChoice[]; likely: string | null }>({ choices: [], likely: null });
	// The folder's StudyFlow course: an unattached session is still counted there (the server matches it to its block or course).
	const [folderCourse, setFolderCourse] = useState<string | null>(null);
	const ownSf = state.target.studyflow ?? state.captured;
	useEffect(() => {
		if (ownSf) return;
		let live = true;
		void fetch("/api/studyflow", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => {
			if (!live || !d?.connected) return;
			const code = Object.entries((d.courseFolders ?? {}) as Record<string, string>).find(([, slug]) => slug === state.target.folder)?.[0];
			if (code) setFolderCourse(code);
			const c = attachChoices(d, state.target.folder);
			setChoices(c);
			setAttached((cur) => cur ?? c.choices.find((x) => x.key === c.likely) ?? null);
		}).catch(() => {}); // cosmetic read (what runs elsewhere / progress / attach choices): the chip stays as it was, the next poll or open retries
		return () => { live = false; };
	}, [ownSf, state.target.folder]);
	const sf = ownSf ?? attached?.studyflow;
	const [toStudyflow, setToStudyflow] = useState(true);
	// Where the timer's own work is, for a timer started in another session.
	const there = state.target.chat ? `/chat/${state.target.chat}` : ownSf?.course && (ownSf.taskId || ownSf.blockId) ? `/study?${new URLSearchParams({ course: ownSf.course, ...(ownSf.taskId ? { task: ownSf.taskId } : {}), ...(ownSf.blockId ? { block: ownSf.blockId } : {}) })}` : state.target.folder ? `/folder/${state.target.folder}` : null;
	const foreign = belongsToOtherSession(state, chatId) || belongsToOtherWork(state, workOfLocation(window.location.pathname, window.location.search));
	const [stepDone, setStepDone] = useState(false);
	// Studying a block is doing it: the block is ticked in StudyFlow unless unchecked. The whole task only when they say so.
	const [blockDone, setBlockDone] = useState(true);
	const [taskDone, setTaskDone] = useState(false);
	const [howItWent, setHowItWent] = useState<"flow" | "stuck" | null>(null);
	const [savedId, setSavedId] = useState<string | null>(null);
	const [undone, setUndone] = useState(false);
	const [saving, setSaving] = useState(false);
	// What this session got done: the lessons marked in this chat against the minutes given.
	type Progress = { lessons: { id: string; title: string; status: string }[]; earnedHours: number; ratio: number | null; stepSuggested: boolean };
	const [progress, setProgress] = useState<Progress | null>(null);
	const touched = useRef(false);
	const measured = useRef(false);
	useEffect(() => {
		const { folder, chat } = state.target;
		if (!folder || !chat) return;
		const t = setTimeout(() => {
			void fetch(`/api/study?${new URLSearchParams({ folder, chat, minutes: String(mins ?? minutes) })}`).then((r) => (r.ok ? r.json() : null)).then((b: { summary?: Progress; engagedMin?: number } | null) => {
				// The minutes of a conversation are the server's count from the messages, not the clock: the field starts there (it may be lowered, never raised).
				if (b && typeof b.engagedMin === "number" && !measured.current) { measured.current = true; setMinsText(String(Math.max(1, Math.min(600, Math.floor(b.engagedMin))))); }
				if (!b?.summary) return;
				setProgress(b.summary);
				if (!touched.current && b.summary.stepSuggested && sf?.step) setStepDone(true);
			}).catch(() => {}); // cosmetic read (what runs elsewhere / progress / attach choices): the chip stays as it was, the next poll or open retries
		}, 250);
		return () => clearTimeout(t);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [state.target.folder, state.target.chat, mins]);
	const [result, setResult] = useState<string | null>(null);
	const [report, setReport] = useState<SessionReportData | null>(null);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onCancel]);
	const save = async () => {
		if (mins === null) { setResult("Minutes must be a whole number from 1 to 600."); return; }
		// Time not timed, a leftover or another day's timer never reaches StudyFlow. A timer from another session is
		// saved as what it was timing (its own label, course and work), so Finish works from anywhere.
		const problem = finishProblem(state, { minutes: mins, now: Date.now() });
		if (problem) { setResult(problem); return; }
		setSaving(true);
		const res = await fetch("/api/study", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				minutes: mins, label: state.target.label, folder: state.target.folder, doc: state.target.doc, chat: state.target.chat,
				...(toStudyflow && sf ? { studyflow: {
					taskId: sf.taskId, blockId: sf.blockId, course: sf.course,
					...(stepDone && sf.step ? { stepDone: { courseId: sf.step.courseId, nodeId: sf.step.nodeId } } : {}),
					...(sf.blockId && blockDone ? { blockDone: true } : {}),
					...(sf.taskId && taskDone ? { taskDone: true } : {}),
					...(sf.blockId && howItWent ? { reflection: howItWent } : {}),
				} } : {}),
			}),
		});
		const body = (await res.json()) as { session?: { id: string; studyflow?: unknown }; sent?: { ok: boolean; message: string }[]; queued?: number; error?: string; report?: SessionReportData & { error?: string } };
		setSaving(false);
		if (!res.ok) { setResult(body.error ?? "Could not save."); return; }
		if (body.session?.id) setSavedId(body.session.id);
		onSaved();
		const failed = body.sent?.find((s) => !s.ok);
		const relayed = Boolean(body.session?.studyflow);
		const ticked = Boolean(toStudyflow && sf && ((sf.blockId && blockDone) || (sf.taskId && taskDone)));
		const waiting = relayed && (Boolean(failed) || (body.queued ?? 0) > 0);
		setResult(waiting ? `Saved here. It reaches StudyFlow by itself as soon as StudyFlow answers${failed ? ` (now: ${failed.message.replace(/[.\s]+$/, "")})` : ""}.` : relayed ? `Saved, and recorded in StudyFlow${sf?.blockId && blockDone && toStudyflow ? " (block ticked done)" : ""}.` : "Saved.");
		// A report stays until it is closed; without one the card goes as before.
		if (body.report && (body.report.message || body.report.notSynced)) setReport({ message: body.report.message, notSynced: body.report.notSynced });
		else if (!ticked) setTimeout(onDone, failed ? 3500 : 1200); // a tick stays on screen with its Undo until closed
	};
	return (
		<div className="w-full rounded-lg border bg-background p-3 text-sm" data-testid="study-finish">
			<div className="flex items-center gap-2">
				<span className="font-medium">Finish studying</span>
				<button type="button" onClick={onCancel} aria-label="Keep going" className="ml-auto rounded p-0.5 text-muted-foreground hover:text-foreground"><XIcon className="size-4" /></button>
			</div>
			<p className="mt-1 truncate text-xs text-muted-foreground">{state.target.label}</p>
			{foreign && (
				<p className="mt-1 text-xs text-muted-foreground" data-testid="study-finish-foreign">
					This timer was started for another session. Saving here records it as “{state.target.label}”.
					{there && <> <button type="button" onClick={() => router.push(there)} className="underline hover:text-foreground" data-testid="study-finish-goto">Go to that session</button></>}
				</p>
			)}
			<label className="mt-3 flex items-center gap-2">
				<span className="text-xs text-muted-foreground">Minutes studied</span>
				<input type="number" min={1} max={600} value={minsText} onChange={(e) => setMinsText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} aria-invalid={mins === null} className={cn("lh-input w-20 rounded border bg-background px-2 py-0.5 tabular-nums", mins === null && "border-destructive")} data-testid="study-finish-minutes" />
			</label>
			{progress && progress.lessons.length > 0 && (
				<div className="mt-2 text-xs" data-testid="study-finish-progress">
					<ul className="list-disc pl-4">{progress.lessons.map((l) => <li key={l.id}>{l.title}: {l.status === "done" ? "done" : "in progress"}</li>)}</ul>
					{progress.earnedHours > 0 && <p className="mt-1 text-muted-foreground">{progress.earnedHours} h of planned lessons done in {mins ?? minutes} min{progress.ratio ? ` (${progress.ratio}x the plan)` : ""}.</p>}
				</div>
			)}
			{!ownSf && choices.choices.length > 0 && (
				<label className="mt-2 flex items-center gap-2 text-xs">
					<span className="shrink-0 text-muted-foreground">Count it for</span>
					<select value={attached?.key ?? ""} onChange={(e) => setAttached(choices.choices.find((c) => c.key === e.target.value) ?? null)} className="lh-input min-w-0 flex-1 rounded border bg-background px-1.5 py-0.5" data-testid="study-finish-attach">
						<option value="">Nothing in StudyFlow</option>
						{choices.choices.map((c) => <option key={c.key} value={c.key}>{c.label} ({c.studyflow.course})</option>)}
					</select>
				</label>
			)}
			{sf ? (
				<div className="mt-2 flex flex-col gap-1.5 text-xs">
					<label className="flex items-center gap-2"><input type="checkbox" checked={toStudyflow} onChange={(e) => setToStudyflow(e.target.checked)} /> Record in StudyFlow{sf.course ? ` (${sf.course})` : ""}</label>
					{sf.blockId && toStudyflow && <label className="flex items-center gap-2"><input type="checkbox" checked={blockDone} onChange={(e) => setBlockDone(e.target.checked)} data-testid="study-finish-block-done" /> This block is done</label>}
					{sf.taskId && toStudyflow && <label className="flex items-center gap-2"><input type="checkbox" checked={taskDone} onChange={(e) => setTaskDone(e.target.checked)} data-testid="study-finish-task-done" /> The whole piece of work is finished</label>}
					{sf.step && toStudyflow && <label className="flex items-center gap-2"><input type="checkbox" checked={stepDone} onChange={(e) => { touched.current = true; setStepDone(e.target.checked); }} data-testid="study-finish-step" /> “{sf.step.label ?? "This step"}” is done</label>}
					{sf.blockId && toStudyflow && (
						<span className="flex items-center gap-1.5" data-testid="study-finish-how">
							<span className="text-muted-foreground">How did it go?</span>
							{(["flow", "stuck"] as const).map((k) => (
								<button key={k} type="button" aria-pressed={howItWent === k} onClick={() => setHowItWent((cur) => (cur === k ? null : k))} className={cn("rounded border px-1.5 py-0.5", howItWent === k ? "bg-foreground text-background" : "hover:bg-accent")}>{k === "flow" ? "Went well" : "Got stuck"}</button>
							))}
						</span>
					)}
				</div>
			) : folderCourse ? (
				<p className="mt-2 text-xs text-muted-foreground" data-testid="study-finish-unlinked">Counted for {folderCourse} in StudyFlow.</p>
			) : (
				<p className="mt-2 text-xs text-muted-foreground" data-testid="study-finish-unlinked">Not tied to StudyFlow work.</p>
			)}
			<div className="mt-3 flex items-center gap-2">
				<button type="button" disabled={saving || mins === null || report !== null || savedId !== null} onClick={() => void save()} className="flex items-center gap-1 rounded bg-foreground px-2.5 py-1 text-xs text-background disabled:opacity-50" data-testid="study-finish-save"><CheckIcon className="size-3.5" />Save</button>
				{confirmDiscard ? (
					<span className="flex items-center gap-2 text-xs">
						<span className="text-muted-foreground">Throw away {mins ?? minutes} min?</span>
						<button type="button" onClick={onDone} className="text-destructive hover:underline" data-testid="study-finish-discard-yes">Discard</button>
						<button type="button" onClick={() => setConfirmDiscard(false)} className="text-muted-foreground hover:text-foreground">No</button>
					</span>
				) : (
					<button type="button" onClick={() => setConfirmDiscard(true)} className="text-xs text-muted-foreground hover:text-foreground" data-testid="study-finish-discard">Discard</button>
				)}
			</div>
			{result && <p className="mt-2 text-xs text-muted-foreground" data-testid="study-finish-result">{result}</p>}
			{result && savedId && toStudyflow && sf && ((sf.blockId && blockDone) || (sf.taskId && taskDone)) && (
				<div className="mt-1 flex items-center gap-3 text-xs">
					{undone ? <span className="text-muted-foreground" data-testid="study-finish-undone">Taken back in StudyFlow.</span> : (
						<button type="button" className="underline hover:text-foreground" data-testid="study-finish-undo" onClick={() => void fetch("/api/study", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ undo: savedId }) }).then((r) => { if (r.ok) setUndone(true); }).catch(() => {})}>Undo {sf.blockId && blockDone ? "the tick" : "finished"}</button>
					)}
					{!report && <button type="button" onClick={onDone} className="text-muted-foreground hover:text-foreground" data-testid="study-finish-ok">Close</button>}
				</div>
			)}
			{report && <><SessionReport report={report} folder={state.target.folder} /><button type="button" onClick={onDone} className="mt-2 text-xs text-muted-foreground hover:text-foreground" data-testid="study-finish-close">Close</button></>}
		</div>
	);
}
