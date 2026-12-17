/**
 * B06: the harness_sync payload (DESIGN 15.3), in the shape StudyFlow's own handler reads
 * (scratch_inspect/harness_sync.js in the StudyFlow repo, S04a-c). A dry run unless `apply` is true; a repeated
 * `syncId` changes nothing. `syncProblems` repeats StudyFlow's input checks so a bad payload is found here, in words,
 * before it is sent.
 */

export const SYNC_STATES = ["not_started", "in_progress", "done"] as const;
export const REF_MAX = 64;
export const SYNC_ID_MAX = 80;

export interface SyncItem {
	/** Opaque tie to the StudyFlow passport item, at most 64 characters: "hx:<course folder>:<module id>". */
	ref: string;
	state?: (typeof SYNC_STATES)[number];
	/** 0-1, the share of the module's planned work mastered. */
	fraction?: number;
	/** The real hours the module needs at the measured pace. StudyFlow moves hours at most 50% a week. */
	hours?: number;
	hoursWhy?: string;
}
export interface SyncMinutes {
	course?: string;
	taskId?: string;
	ref?: string;
	/** The StudyFlow block the session ran in: with it StudyFlow counts minutes once. */
	blockId?: string;
	minutes: number;
	atMs?: number;
}
export interface SyncCreate {
	ref: string;
	name: string;
	kind?: string;
	hours?: number;
	notBefore?: string;
	due?: string;
	after?: string[];
}
/** A not-before on an item StudyFlow already has (D03 start-later). `eventId` is the task id read from the cockpit; a later date only. */
export interface SyncConstraint {
	eventId?: string;
	ref?: string;
	notBefore: string;
	why?: string;
}
export interface SyncMetrics {
	windowDays?: number;
	earnedMin?: number;
	studiedMin?: number;
	cpi?: number;
	spi?: number;
	etcHours?: number;
	readiness?: { now?: number; atExam?: number; target?: number; grade?: string };
}
export interface HarnessSyncPayload {
	course: string;
	syncId: string;
	apply?: boolean;
	items?: SyncItem[];
	minutes?: SyncMinutes[];
	metrics?: SyncMetrics;
	lectures?: { eventId: string; status?: "learned"; preread?: boolean; review?: boolean }[];
	routines?: { id: string; minutesToday?: number }[];
	create?: SyncCreate[];
	constraints?: SyncConstraint[];
}
export interface HarnessSyncAnswer {
	status: "preview" | "success";
	changed?: boolean;
	changes?: string[];
	message?: string;
	undoId?: string;
}

/** What StudyFlow would refuse or ignore, in words. Empty when the payload is fine. */
export function syncProblems(p: HarnessSyncPayload): string[] {
	const out: string[] = [];
	if (!String(p.course ?? "").trim()) out.push("course is required.");
	if (String(p.syncId ?? "").length > SYNC_ID_MAX) out.push(`syncId is longer than ${SYNC_ID_MAX} characters.`);
	(p.items ?? []).forEach((it, i) => {
		const at = `item ${i + 1}`;
		if (!it.ref) out.push(`${at}: ref is required.`);
		else if (it.ref.length > REF_MAX) out.push(`${at}: ref is longer than ${REF_MAX} characters.`);
		if (it.fraction !== undefined && !(it.fraction >= 0 && it.fraction <= 1)) out.push(`${at}: fraction must be 0 to 1.`);
		if (it.hours !== undefined && !(it.hours >= 0)) out.push(`${at}: hours must be a number of 0 or more.`);
		if (it.state !== undefined && !(SYNC_STATES as readonly string[]).includes(it.state)) out.push(`${at}: state must be one of ${SYNC_STATES.join(", ")}.`);
	});
	(p.minutes ?? []).forEach((m, i) => {
		if (!(Math.round(Number(m.minutes)) > 0)) out.push(`minutes entry ${i + 1}: minutes must be above 0.`);
	});
	(p.create ?? []).forEach((c, i) => {
		if (!c.ref || !c.name) out.push(`create ${i + 1}: ref and name are required.`);
	});
	(p.constraints ?? []).forEach((c, i) => {
		if (!c.eventId && !c.ref) out.push(`constraint ${i + 1}: eventId or ref is required.`);
		if (!/^\d{4}-\d{2}-\d{2}/.test(String(c.notBefore ?? ""))) out.push(`constraint ${i + 1}: notBefore must be a date.`);
	});
	return out;
}
