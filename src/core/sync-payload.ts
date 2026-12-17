/**
 * B06: builds the harness_sync payload of one finished session from the plan's skills, the learner model and the
 * metrics (DESIGN 15.3). Pure. Nothing here sends; see server/studyflow-sync.ts.
 */
import type { HarnessSyncPayload, SyncConstraint, SyncItem, SyncMetrics } from "./contracts/studyflow-sync.ts";
import { REF_MAX } from "./contracts/studyflow-sync.ts";
import { computeMetrics, readiness, type MetricSkill } from "./progress-metrics.ts";

export interface SyncSkill extends MetricSkill {
	module: string;
	/** Share of the exam points, 0-1; all 0 on a converted v1 plan. */
	examWeight?: number;
	/** P(known) now. */
	p?: number;
	/** U02b: the unit's FSRS stability in days and where it counts from, so readiness forgets. */
	stability?: number;
	lastAt?: string;
}
export interface SyncInput {
	course: string;
	syncId: string;
	/** The folder slug: refs are "hx:<folder>:<module>". */
	folder: string;
	skills: readonly SyncSkill[];
	/** Every engaged session of the course so far, this one included. */
	sessions: readonly { at: string; engagedMin: number }[];
	/** This session's engaged minutes, and the StudyFlow block it ran in. Minutes are sent only with a block. */
	engagedMin: number;
	blockId?: string | undefined;
	examDate?: string;
	now?: string;
	/** Send the modules' hours: at a module checkpoint, or when the smoothed efficiency moved by 0.1. */
	sendHours: boolean;
	/** D03: `needBySync(...).constraints`, as the contract wants them: {eventId, notBefore, why}. */
	constraints?: readonly SyncConstraint[];
}

export const moduleRef = (folder: string, module: string): string => `hx:${folder}:${module}`.slice(0, REF_MAX);
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function buildHarnessSync(i: SyncInput): HarnessSyncPayload {
	const now = i.now ?? new Date().toISOString();
	const m = computeMetrics({ skills: i.skills, sessions: i.sessions, now });
	const items: SyncItem[] = [];
	for (const mod of [...new Set(i.skills.map((s) => s.module))]) {
		const own = i.skills.filter((s) => s.module === mod && !s.known);
		const planned = own.reduce((a, s) => a + s.plannedMin, 0);
		const earned = own.filter((s) => s.mastered).reduce((a, s) => a + s.plannedMin, 0);
		const fraction = planned > 0 ? round(earned / planned) : 1;
		if (fraction <= 0) continue;
		const item: SyncItem = { ref: moduleRef(i.folder, mod), state: fraction >= 1 ? "done" : "in_progress", fraction };
		if (i.sendHours && planned > 0) {
			item.hours = Math.max(0.25, Math.round((planned / 60 / m.cpiSmoothed) * 4) / 4);
			item.hoursWhy = `measured pace ${m.cpiSmoothed.toFixed(2)} over ${(m.ac / 60).toFixed(1)} h`;
		}
		items.push(item);
	}
	const weighted = i.skills.filter((s) => !s.known).map((s) => ({ id: s.id, weight: s.examWeight ?? 0, p: s.mastered ? Math.max(s.p ?? 0, 0.95) : (s.p ?? 0), ...(s.stability && s.lastAt ? { stability: s.stability, lastAt: s.lastAt } : {}) }));
	const now1 = readiness(weighted, now);
	const exam = i.examDate ? readiness(weighted, i.examDate) : undefined;
	const metrics: SyncMetrics = {
		windowDays: 21,
		// A course with no planned skills has no budget: earned 0, efficiency 0 and "0 hours left" would be claims, not measurements. Only the time studied is true then.
		...(m.bac > 0 ? { earnedMin: round(m.ev, 1) } : {}),
		studiedMin: round(m.ac, 1),
		...(m.bac > 0 && m.cpi !== undefined ? { cpi: round(m.cpi) } : {}),
		...(m.spi !== undefined ? { spi: round(m.spi) } : {}),
		...(m.bac > 0 ? { etcHours: round(m.etcMin / 60, 1) } : {}),
		...(now1 ? { readiness: { now: round(now1.pessimistic), ...(exam ? { atExam: round(exam.optimistic) } : {}) } } : {}),
	};
	const minutes = i.blockId && Math.round(i.engagedMin) > 0 ? [{ course: i.course, blockId: i.blockId, minutes: Math.round(i.engagedMin) }] : undefined;
	return { course: i.course, syncId: i.syncId, ...(items.length ? { items } : {}), ...(minutes ? { minutes } : {}), ...(i.constraints?.length ? { constraints: i.constraints.map((c) => ({ ...c })) } : {}), metrics };
}

/**
 * Payloads queued before the fix above carry earnedMin 0, cpi 0 and etcHours 0 for a course that had no planned skills (nothing
 * measured). They are cleaned when sent: all three zero with no item is "no plan", so only the time studied goes.
 */
export function withoutEmptyPlanMetrics(p: HarnessSyncPayload): HarnessSyncPayload {
	const m = p.metrics;
	if (!m || m.earnedMin !== 0 || m.cpi !== 0 || m.etcHours !== 0 || p.items?.length) return p;
	const { earnedMin: _e, cpi: _c, etcHours: _h, ...rest } = m;
	return { ...p, metrics: rest };
}
