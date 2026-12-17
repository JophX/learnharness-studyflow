/**
 * D03 feed (U06): StudyFlow's cockpit as the inputs `chooseMove` needs, and the constraints it sends back.
 *   cockpitBlocks: the day stream as `StreamBlock`s (need-room.ts), a block marked `examPrep` when its task is exam work.
 *   needByConstraints: for each piece of work in the plan that has a need-by, the move chosen from the real room, and
 *   only its not-before constraints (the other moves stay in the app, or go as `create` through needBySync).
 */
import { chooseMove, needBySync, type NeedBySync } from "../core/need-by.ts";
import type { CoursePlan } from "../core/contracts/course-plan.ts";
import type { SyncConstraint } from "../core/contracts/studyflow-sync.ts";
import { roomFromStream, slackDays, type StreamBlock } from "../core/need-room.ts";

type Row = Record<string, unknown>;
const rows = (x: unknown): Row[] => (Array.isArray(x) ? (x as Row[]) : []);

const kindOf = (type: unknown, sfKind: unknown): StreamBlock["kind"] =>
	type === "study_block" ? "study" : type === "lecture" || type === "handledning" ? "lecture" : type === "exam" ? "exam" : type === "assignment" || sfKind === "deadline" ? "deadline" : "other";

/** The cockpit's multi-day stream as blocks. A block is exam preparation when the task behind it has the kind "exam". */
export function cockpitBlocks(cockpit: Row): StreamBlock[] {
	const taskKind = new Map<string, string>();
	for (const t of [...rows(cockpit.openTasks), ...rows(cockpit.flightPlan)]) {
		const id = String(t.id ?? t.taskId ?? "");
		if (id && t.kind) taskKind.set(id, String(t.kind));
	}
	return rows(cockpit.dayStream)
		.filter((b) => Number(b.endMs) > Number(b.startMs))
		.map((b) => {
			const examPrep = !!b.taskId && taskKind.get(String(b.taskId)) === "exam";
			return { startMs: Number(b.startMs), endMs: Number(b.endMs), kind: kindOf(b.type, b.sfKind), ...(examPrep ? { examPrep: true } : {}) };
		});
}

/** The not-before constraints for a folder's plan, from the cockpit. `held` is the set of unit ids already held. */
export function constraintsFromCockpit(folder: string, plan: Pick<CoursePlan, "modules" | "lectures">, held: ReadonlySet<string>, cockpit: Row, now: Date): SyncConstraint[] {
	const room = roomFromStream(cockpitBlocks(cockpit), now);
	const flight = rows(cockpit.flightPlan);
	const out: SyncConstraint[] = [];
	for (const work of plan.lectures) {
		if (!work.needBy || !work.eventId) continue;
		const f = flight.find((w) => String(w.taskId ?? "") === work.eventId);
		const daysLeft = f?.daysLeft !== undefined ? Number(f.daysLeft) : undefined;
		const startIn = Math.max(0, Math.ceil((Date.parse(`${work.needBy.slice(0, 10)}T00:00:00`) - now.getTime()) / 86_400_000));
		const move = chooseMove({
			plan, work, held, now, room,
			slackDays: slackDays({ ...(f?.remainingHours !== undefined ? { remainingHours: Number(f.remainingHours) } : {}), ...(daysLeft !== undefined ? { daysLeft } : {}) }, startIn),
		});
		const sync: NeedBySync = needBySync(folder, plan, work, move);
		out.push(...sync.constraints);
	}
	return out;
}

/** Reads the cockpit through the port; empty when StudyFlow does not answer. */
export async function needByConstraints(folder: string, plan: Pick<CoursePlan, "modules" | "lectures">, held: ReadonlySet<string>, now: Date = new Date()): Promise<SyncConstraint[]> {
	try {
		const { studyflowCall } = await import("./studyflow.ts");
		return constraintsFromCockpit(folder, plan, held, await studyflowCall("get_cockpit_state"), now);
	} catch {
		return [];
	}
}
