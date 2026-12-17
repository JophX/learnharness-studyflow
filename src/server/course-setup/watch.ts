/**
 * Setup must never sit "running" with nothing happening (8 Nov: a plan stage went silent after its 17th turn and showed
 * "running" for 10 minutes). Three small pieces, all pure of the pipeline so each is testable alone:
 * the heartbeat watchdog, the reading of a state a dead server left "running", and the plain words for what a stage is doing.
 */
import type { SetupState, Stage, StageState } from "./index.ts";

/** No model or tool event for this long and a stage is stopped. The longest healthy plan turn in the 7 Nov log took 103 s (10.7k tokens), and its stream never goes quiet for that long; the CLI child gets the shorter STREAM_QUIET_MS. */
export const STAGE_STALL_MS = 10 * 60_000;
/** A claude CLI child that sends nothing for this long, while the harness waits for it, is hung: it is killed with its whole tree. */
export const STREAM_QUIET_MS = 3 * 60_000;

export interface Watchdog {
	/** Something happened: the clock starts again. */
	beat(): void;
	stop(): void;
}

/** Calls `onStall` once if `ms` pass without a `beat()`; `stop()` ends it. */
export function createWatchdog(ms: number, onStall: () => void): Watchdog {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const arm = () => {
		clearTimeout(timer);
		timer = setTimeout(() => { if (!stopped) { stopped = true; try { onStall(); } catch (e) { console.error("watchdog callback failed:", e); } } }, ms); // a throw in a timer would end the whole server
		timer.unref?.();
	};
	arm();
	return {
		beat: () => { if (!stopped) arm(); },
		stop: () => { stopped = true; clearTimeout(timer); },
	};
}

export const STALE_ERROR = "Stopped: the app was closed or restarted while this was running. Press Resume to carry on.";

/** A stage that says "running" while no run is going in this process was left by a dead server: shown as stopped. Returns the same object when nothing changes. */
export function markStale(state: SetupState | null, runGoing: boolean): SetupState | null {
	if (!state || runGoing) return state;
	let changed = false;
	const stages = { ...state.stages };
	for (const s of Object.keys(stages) as Stage[]) {
		if (stages[s].status !== "running") continue;
		const { note: _note, ...rest } = stages[s];
		stages[s] = { ...rest, status: "failed", error: STALE_ERROR };
		changed = true;
	}
	return changed ? { ...state, stages } : state;
}

/** "45 s", "3 min", "1 h 5 min". */
export function plainDuration(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s} s`;
	const m = Math.floor(s / 60);
	return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Quiet this long and the line says so. */
const QUIET_SHOWN_MS = 90_000;

/** What a stage is doing, in words: its note, the time it has been at it, and how long it has been quiet when that is long. Empty unless it runs. */
export function runningText(st: StageState, nowMs: number): string {
	if (st.status !== "running") return "";
	const since = st.at ? Date.parse(st.at) : NaN;
	const beat = st.beatAt ? Date.parse(st.beatAt) : NaN;
	const parts = [st.note || "Working"];
	if (Number.isFinite(since)) parts.push(plainDuration(nowMs - since));
	if (Number.isFinite(beat) && nowMs - beat >= QUIET_SHOWN_MS) parts.push(`nothing new for ${plainDuration(nowMs - beat)}`);
	return parts.join(" · ");
}

/** The plan stage's note while it writes: the outline first, then the modules (`done` of `total` submitted and accepted, `writing`
 *  in flight), then any correction round (`fixing`: the modules sent back) and an outline revision. "All written" shows only when
 *  every module is submitted and none is still being written (13 Nov: it showed while the last module was being written). */
export function planProgressText(p: { phase: "reading" } | { phase: "outline" } | { phase: "modules" | "fixing"; total: number; done: number; writing: number }): string {
	if (p.phase === "reading") return "Reading the material and drafting the outline";
	if (p.phase === "outline") return "Revising the outline: the whole-plan check found what no single module can fix";
	const finished = p.writing === 0 && p.done >= p.total;
	if (p.phase === "fixing") return finished
		? "Corrections written, checking the whole plan again"
		: `Correcting ${p.total === 1 ? "1 module" : `${p.total} modules`} the whole-plan check sent back (${p.done} finished)`;
	if (finished) return `All ${p.total} modules written, checking the whole plan`;
	return `Writing module ${Math.max(1, Math.min(p.done + p.writing, p.total))} of ${p.total} (${p.done} finished)`;
}

/** The outline step's note while one long turn runs: the elapsed time moves it, so it never looks frozen. */
export const outlineWritingText = (elapsedMs: number): string => `Drafting the outline, still writing (${plainDuration(elapsedMs)} on this step)`;

export type FailureKind = "usage" | "auth" | "network" | "long" | "stopped" | "unknown";

/** Which kind of failure a raw stage error is. */
export function failureKind(raw: string): FailureKind {
	if (/usage limit|hit your .{0,20}limit|\d+-hour limit|rate.?limit|quota|429|too many requests|out of credit|credit balance/i.test(raw)) return "usage";
	if (/expired|invalid_grant|401|unauthori[sz]ed|not logged in|\/login|authorization could not|reconnect|invalid api key|authentication/i.test(raw)) return "auth";
	if (/ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|getaddrinfo|offline|50[234]|overloaded/i.test(raw)) return "network";
	if (/too long and was stopped|cut off|stop: length|silent for|went silent/i.test(raw)) return "long";
	if (/claude CLI|compatibility error|exited with code|Request was aborted|stop: error|Unhandled stop/i.test(raw)) return "stopped";
	return "unknown";
}

/**
 * What the learner is told when a stage fails: calm words that say what happens next, never the raw error (processes,
 * tokens, provider text; the raw text is kept apart as "details" and in the log). Idempotent: plain text passes through,
 * so a state saved by an older version is mapped the same way on screen.
 */
export function plainFailure(raw: string, stage?: Stage): string {
	if (/^Stopped: /.test(raw) || /press resume/i.test(raw)) return raw; // already plain, with its Resume line
	const kept = stage === "plan" ? "the draft so far is kept" : "the steps already finished are kept";
	switch (failureKind(raw)) {
		case "usage": return `Paused: the model's usage limit was reached. It picks up where it stopped when you press Resume (${kept}).`;
		case "auth": return "Paused: the model's sign-in has expired. Reconnect it in Providers, then press Resume to pick up where it stopped.";
		case "network": return `Paused: the connection to the model dropped. Check your internet, then press Resume to pick up where it stopped (${kept}).`;
		case "long": return "Writing the course plan took too long and was stopped. Press Resume to carry on from where it got to.";
		case "stopped": return "The model stopped before it finished. Nothing is lost. Press Resume to carry on from where it got to.";
		default: return `This step stopped unexpectedly. Nothing finished is lost. Press Resume to try it again (${kept}).`;
	}
}
