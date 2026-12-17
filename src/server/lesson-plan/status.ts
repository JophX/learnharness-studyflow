/**
 * Where lesson planning stands (docs/LESSON_ARCHITECTURE.md 3.7), for the app's status line and for whoever reads
 * data/runbooks: the planner runs going in this server, the failures of the last half hour, and the reading of an index
 * entry that a dead server left mid-run. Every run ends in a runbook or in a failure with its reason (10 Nov: a submit cut
 * off at the turn cap left a lesson taught with no plan and no reason anywhere a person could see).
 *
 * Light on purpose (no model code), so the activity feed and the server's start can import it. The memory is
 * globalThis-backed: every Next module entry sees the same runs.
 */
import { emit } from "../../core/events.ts";
import type { RunbookIndexEntry } from "../../core/contracts/runbook.ts";
import { appendRunbookLog, readRunbook, readRunbookIndex, runbookCourses, setRunbookStatus } from "../../store/runbooks.ts";

export interface PlannerRun {
	key: string;
	course: string;
	lesson: string;
	title: string;
	mode: "normal" | "urgent";
	/** ms epoch. */
	startedAt: number;
	/** waiting: behind another plan (one at a time); writing: the planner's turns; labs: the runbook is saved, its labs are being built. */
	phase: "waiting" | "writing" | "labs";
	/** Model turns finished so far. */
	turns: number;
}

export interface PlanFailure {
	key: string;
	course: string;
	lesson: string;
	title: string;
	/** ms epoch. */
	at: number;
	error: string;
}

/** A failed run stays in the app's status this long. */
export const FAILURE_SHOWN_MS = 30 * 60_000;
export const INTERRUPTED_ERROR = "Stopped: the app was closed or restarted while this plan was being written.";

interface StatusMem { runs: Map<string, PlannerRun>; failures: PlanFailure[] }
const mem: StatusMem = ((globalThis as typeof globalThis & { __lhPlannerStatus?: StatusMem }).__lhPlannerStatus ??= { runs: new Map(), failures: [] });

const changed = () => { try { emit("activity-changed", {}); } catch { /* the status is a convenience */ } };

export function trackRun(run: PlannerRun): void {
	mem.runs.set(run.key, run);
	changed();
}

export function updateRun(key: string, patch: Partial<Pick<PlannerRun, "phase" | "turns">>): void {
	const run = mem.runs.get(key);
	if (!run) return;
	const phaseMoved = patch.phase !== undefined && patch.phase !== run.phase;
	Object.assign(run, patch);
	if (phaseMoved) changed();
}

/** A plan that is still failed on disk is kept in the app's status while it stays failed: noted again at each refresh, so it is never silently invisible. */
export function noteFailureShown(course: string, lesson: string, title: string, error: string, at = Date.now()): void {
	const key = `${course}/${lesson}`;
	if (mem.runs.has(key)) return;
	mem.failures = [{ key, course, lesson, title, at, error }, ...mem.failures.filter((f) => f.key !== key)].slice(0, 5);
	changed();
}

/** The run is over; a failure is kept for the status (the newest five). */
export function endRun(key: string, failure?: { error: string; at?: number }): void {
	const run = mem.runs.get(key);
	mem.runs.delete(key);
	if (failure && run) mem.failures = [{ key, course: run.course, lesson: run.lesson, title: run.title, at: failure.at ?? Date.now(), error: failure.error }, ...mem.failures.filter((f) => f.key !== key)].slice(0, 5);
	else mem.failures = mem.failures.filter((f) => f.key !== key);
	changed();
}

export function plannerRuns(): PlannerRun[] {
	return [...mem.runs.values()].map((r) => ({ ...r })).sort((a, b) => a.startedAt - b.startedAt);
}

export function recentPlanFailures(now = Date.now()): PlanFailure[] {
	return mem.failures.filter((f) => now - f.at < FAILURE_SHOWN_MS).map((f) => ({ ...f }));
}

/** A run for this lesson is going in this server. */
export const runGoing = (course: string, lesson: string): boolean => mem.runs.has(`${course}/${lesson}`);

/** For tests. */
export function resetPlannerStatus(): void { mem.runs.clear(); mem.failures = []; }

const pidAlive = (pid: number): boolean => {
	try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

/**
 * An entry that still names a run nobody is writing: its process is gone (a restart), or it is this process and no such
 * run is going here (a process that reused the pid). A run in another live process (a script beside the server) is left alone.
 */
export function runGone(entry: RunbookIndexEntry | undefined, course: string, lesson: string, alive: (pid: number) => boolean = pidAlive): boolean {
	const run = entry?.run;
	if (!run) return false;
	return run.pid === process.pid ? !runGoing(course, lesson) : !alive(run.pid);
}

/** A run for this lesson is being written now: in this server, or by another live process. An entry a dead server left
 *  "preparing" is not one (it would otherwise count as a plan ahead for two days). */
export const runLive = (entry: RunbookIndexEntry | undefined, course: string, lesson: string): boolean =>
	runGoing(course, lesson) || (Boolean(entry?.run) && !runGone(entry, course, lesson));

/**
 * At the server's start: every entry a dead server left mid-run is ended as a failure with its reason, in the index and in
 * the lesson's log, so nothing reads "preparing" forever (and a dead "preparing" never counts as a plan ahead). Returns how
 * many were ended. Never throws.
 */
export function sweepInterruptedPlans(alive: (pid: number) => boolean = pidAlive): number {
	let n = 0;
	try {
		for (const course of runbookCourses()) {
			for (const [lesson, entry] of Object.entries(readRunbookIndex(course))) {
				if (!runGone(entry, course, lesson, alive)) continue;
				setRunbookStatus(course, lesson, { status: readRunbook(course, lesson) ? "stale" : "failed", error: INTERRUPTED_ERROR, run: undefined });
				appendRunbookLog(course, lesson, { event: "failed", error: INTERRUPTED_ERROR, problems: [] });
				n++;
			}
		}
	} catch { /* the next start sweeps again */ }
	return n;
}
