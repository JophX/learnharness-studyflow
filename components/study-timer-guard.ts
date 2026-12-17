/**
 * The study timer's safety rules, kept pure so they can be tested. What Finish logs goes to the
 * user's real StudyFlow planner and cannot be undone, so a timer must only ever count time that
 * was really studied, for the session it was started for.
 *
 * Item 131: a timer saved in browser storage was restored into every later session, still
 * running with its old label, and counted the hours the browser was closed.
 */

export interface GuardTarget { label: string; chat?: string; studyflow?: { taskId?: string; blockId?: string } }
export interface GuardState {
	target: GuardTarget;
	/** When the current running stretch began (ms), or null when paused. */
	since: number | null;
	/** Milliseconds banked from earlier stretches. */
	banked: number;
	/** The last moment this page was alive and saw the timer running (ms). */
	seen?: number;
	/** Local calendar day the timer was started (YYYY-MM-DD): StudyFlow work is per day. */
	day?: string;
}

export const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const hasWork = (s: GuardState) => Boolean(s.target.studyflow?.taskId || s.target.studyflow?.blockId);

/** A running timer not seen for longer than this was not being studied on. */
export const GRACE_MS = 10 * 60_000;
/** No single study timer is longer than this; anything more is a leftover. */
export const MAX_MS = 12 * 3_600_000;

export const elapsedMs = (s: Pick<GuardState, "since" | "banked">, now: number) => s.banked + (s.since !== null ? Math.max(0, now - s.since) : 0);

/** The timer saved in browser storage, made safe: time while the page was gone is not counted. */
export function restoreTimer<T extends GuardState>(raw: string | null, now: number): T | null {
	let s: T;
	try { if (raw === null) return null; s = JSON.parse(raw) as T; } catch { return null; }
	if (!s || typeof s !== "object" || typeof s.target?.label !== "string" || typeof s.banked !== "number" || !(s.banked >= 0)) return null;
	if (s.since !== null && typeof s.since !== "number") return null;
	if (s.since !== null) {
		// Alive until `seen` (a record from before heartbeats has none: only its start is known).
		const seen = Math.min(now, typeof s.seen === "number" ? s.seen : s.since);
		if (now - seen > GRACE_MS) s = { ...s, banked: s.banked + Math.max(0, seen - s.since), since: null };
	}
	// A timer for StudyFlow work belongs to the day it was started; it is never carried into another day's plan.
	if (hasWork(s) && s.day !== dayKey(now)) return null;
	return elapsedMs(s, now) > MAX_MS ? null : s;
}

/** The chat a /chat/<id> path shows (not the draft page), or undefined. */
export function chatIdOfPath(pathname: string | null | undefined): string | undefined {
	const m = /^\/chat\/([^/?#]+)/.exec(pathname ?? "");
	return m && m[1] !== "new" ? decodeURIComponent(m[1]!) : undefined;
}

/** True when the timer was started for a different chat session than the one now open. */
export const belongsToOtherSession = (s: GuardState | null, chatId: string | undefined) => Boolean(s?.target.chat && chatId && s.target.chat !== chatId);

/** The StudyFlow work a /study link names, or undefined on any other page. */
export function workOfLocation(pathname: string | null | undefined, search: string | null | undefined): { taskId?: string; blockId?: string } | undefined {
	if (!/^\/study(\/|$)/.test(pathname ?? "")) return undefined;
	const q = new URLSearchParams(search ?? "");
	const taskId = q.get("task") || undefined, blockId = q.get("block") || undefined;
	return taskId || blockId ? { ...(taskId ? { taskId } : {}), ...(blockId ? { blockId } : {}) } : undefined;
}

/** True when the timer is for StudyFlow work other than the work now open. */
export function belongsToOtherWork(s: GuardState | null, work: { taskId?: string; blockId?: string } | undefined): boolean {
	const sf = s?.target.studyflow;
	if (!sf || !work) return false;
	return Boolean((work.blockId && sf.blockId && work.blockId !== sf.blockId) || (work.taskId && sf.taskId && work.taskId !== sf.taskId));
}

/** Why Finish must not log these minutes, or null when it may. */
export function finishProblem(s: GuardState, opts: { minutes: number; now: number; chatId?: string; work?: { taskId?: string; blockId?: string } }): string | null {
	if (belongsToOtherSession(s, opts.chatId)) return `This timer is for another session ("${s.target.label}"), not this one. Discard it and start a new one here, or go back to that session to finish it.`;
	if (belongsToOtherWork(s, opts.work)) return `This timer is for other StudyFlow work ("${s.target.label}"), not the work open now. Discard it, or finish it from its own block.`;
	if (hasWork(s) && s.day !== dayKey(opts.now)) return `This timer was started on another day ("${s.target.label}"). Discard it and start again from today's plan.`;
	const ms = elapsedMs(s, opts.now);
	if (ms > MAX_MS) return `This timer shows more than ${MAX_MS / 3_600_000} hours, which is a leftover, not a study session. Discard it.`;
	const tracked = Math.max(1, Math.ceil(ms / 60_000));
	if (opts.minutes > tracked + 1) return `Only ${tracked} min were timed for "${s.target.label}"; ${opts.minutes} min would record time that was not studied.`;
	return null;
}

/** True when a timer is already for this target: the same StudyFlow work, else the same label. */
export function sameTarget(a: GuardTarget, b: GuardTarget): boolean {
	if (a.studyflow || b.studyflow) return JSON.stringify(a.studyflow ?? null) === JSON.stringify(b.studyflow ?? null);
	return a.label === b.label;
}

/**
 * Switching to other work: the minutes the running timer really timed, to credit to what it was timing, or
 * null when there is nothing honest to credit (under a minute, a leftover from another day, or implausibly long).
 * The switch itself never waits on this and never asks.
 */
export function creditOnSwitch(s: GuardState, now: number): number | null {
	const minutes = Math.round(elapsedMs(s, now) / 60_000);
	if (minutes < 1) return null;
	return finishProblem(s, { minutes, now }) ? null : minutes;
}
