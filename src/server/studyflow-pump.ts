/**
 * The relay's timer and its status (docs/STUDYFLOW_SEAMS.md 3.1, failure classes 3 and 4). While the server runs, every
 * minute: whatever waits for StudyFlow (the outbox and the sync queue) is sent, each item on its own backoff. With nothing
 * waiting it makes no call at all. An item StudyFlow answers "forbidden" (a StudyFlow not deployed with the newer rules yet) waits
 * on its backoff and goes by itself once StudyFlow takes it. A StudyFlow change (data epoch) also sends what waits and drops the minutes read.
 * When StudyFlow becomes connected, the attended taps kept meanwhile are pushed.
 */
import { prewarmCourseFacts } from "./course-facts.ts";
import { pushAttendedTaps } from "./anchor-attendance.ts";
import { deadUpdates, flushOutbox, onStudyflowChange, outboxItems, studyflowOutbox, studyflowSettings, studyflowToday } from "./studyflow.ts";
import { dropProgressCache } from "./studyflow-progress.ts";
import { deadSyncs, flushSyncs, syncOutbox, syncPaused, syncQueue } from "./studyflow-sync.ts";

export const PUMP_MS = 60_000;
/** T2 (docs 3.2) runs from this timer only, never from a view read or a chat: not in the server's first minutes, then at most this often. */
export const T2_WARMUP_MS = 2 * 60_000; // 12 Nov: 10 min left every rebuild with a window where a chat got no ahead plan
export const T2_EVERY_MS = 30 * 60_000;
/** After a pass that started a plan, the next block of the day is looked at this soon (one plan runs at a time). */
export const T2_NEXT_MS = 4 * 60_000;
const bootedAt = Date.now();
let lastT2 = 0;

type PumpMem = { timer: ReturnType<typeof setInterval> | null; connected: boolean; running: Promise<void> | null };
const pump: PumpMem = ((globalThis as typeof globalThis & { __lhSfPump?: PumpMem }).__lhSfPump ??= { timer: null, connected: false, running: null });

/** One pass: send what is due. Never throws. */
export function pumpOnce(): Promise<void> {
	pump.running ??= (async () => {
		try {
			const connected = Boolean(studyflowSettings().execUrl);
			if (connected && !pump.connected) await pushAttendedTaps().catch(() => 0);
			pump.connected = connected;
			if (!connected) return;
			if (outboxItems().length) await flushOutbox({ due: true });
			if (syncQueue().length && !syncPaused()) await flushSyncs({ due: true });
			const now = Date.now();
			if (now - bootedAt >= T2_WARMUP_MS && now - lastT2 >= T2_EVERY_MS) {
				lastT2 = now;
				const today = await studyflowToday(false).catch(() => null);
				if (today?.ok) void import("./lesson-plan/triggers.ts").then((m) => { if (m.onStudyflowRefresh(today.blocks as never) > 0 || m.plansPending()) lastT2 = Date.now() - (T2_EVERY_MS - T2_NEXT_MS); }).catch(() => undefined);
			}
		} catch { /* the next pass tries again */ }
	})().finally(() => { pump.running = null; });
	return pump.running;
}

/** Start the timer once per server (instrumentation.ts). */
export function startStudyflowPump(): void {
	onStudyflowChange("sync-queue", () => { void flushSyncs().catch(() => undefined); });
	onStudyflowChange("minutes-read", () => dropProgressCache());
	onStudyflowChange("course-facts", () => { void prewarmCourseFacts().catch(() => undefined); });
	if (pump.timer) return;
	pump.timer = setInterval(() => void pumpOnce(), PUMP_MS);
	pump.timer.unref?.();
	setTimeout(() => void pumpOnce(), 5_000).unref?.();
}

export interface PendingUpdate {
	id: string;
	queue: "outbox" | "sync";
	label: string;
	state: "waiting" | "refused";
	/** Plain words: why it waits or stopped. */
	why: string | null;
	tries: number;
	/** The StudyFlow course it belongs to, when it names one (so only that course's page shows it). */
	course?: string;
}

const clean = (m: string | undefined) => (m ? m.replace(/[.\s]+$/, "") : null);

/** Everything not yet in StudyFlow, for Today and the StudyFlow panel. */
export function pendingUpdates(): { waiting: PendingUpdate[]; refused: PendingUpdate[] } {
	// A queued "stop the timer" is housekeeping, never a learner-facing update.
	const out = studyflowOutbox().items().filter((x) => x.action !== "study_now_clear");
	const sync = syncOutbox().items();
	const deadOut = deadUpdates().filter((x) => x.action !== "study_now_clear");
	const deadSync = deadSyncs();
	// The course an item names; an item that names none takes its group's (a session's minutes name the course its tick does not).
	type Q = { group?: string; params: Record<string, unknown> };
	const own = (x: Q): string | undefined => [x.params.course, x.params.courseId, x.params.courseCode].find((c): c is string => typeof c === "string" && c !== "");
	const byGroup = new Map<string, string>();
	for (const x of [...out, ...sync, ...deadOut, ...deadSync]) { const c = own(x); if (c && x.group) byGroup.set(x.group, c); }
	const courseOf = (x: Q): { course?: string } => { const c = own(x) ?? (x.group ? byGroup.get(x.group) : undefined); return c ? { course: c } : {}; };
	const waiting: PendingUpdate[] = [
		...out.map((x) => ({ id: x.id, queue: "outbox" as const, label: x.label, state: "waiting" as const, why: clean(x.lastError), tries: x.tries, ...courseOf(x) })),
		...sync.map((x) => ({ id: x.id, queue: "sync" as const, label: `Teaching summary for ${x.label}`, state: "waiting" as const, why: syncPaused() ? "Held: sending progress is paused." : clean(x.lastError), tries: x.tries, ...courseOf(x) })),
	];
	const refused: PendingUpdate[] = [
		...deadOut.map((x) => ({ id: x.id, queue: "outbox" as const, label: x.label, state: "refused" as const, why: x.reason, tries: x.tries, ...courseOf(x) })),
		...deadSync.map((x) => ({ id: x.id, queue: "sync" as const, label: `Teaching summary for ${x.label}`, state: "refused" as const, why: x.reason, tries: x.tries, ...courseOf(x) })),
	];
	return { waiting, refused };
}

/** The learner's Try again / Drop on a refused update. */
export async function resolveRefused(queue: "outbox" | "sync", id: string, how: "retry" | "drop"): Promise<boolean> {
	const q = queue === "sync" ? syncOutbox() : studyflowOutbox();
	const ok = how === "retry" ? q.retryDead(id) : q.dropDead(id);
	if (ok && how === "retry") void (queue === "sync" ? flushSyncs() : flushOutbox()).catch(() => undefined);
	return ok;
}
