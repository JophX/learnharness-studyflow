/**
 * E11: what a graded bridge does to the old concept's memory (docs/design/MEMORY_RESEARCH.md section 3).
 * Only an active use counts (Pan and Rickard 2018): success gives partial credit, a hinted answer less grade, a failure
 * lowers the schedule and flags a misconception, a mention earns nothing. Pure; the store applies it.
 */
export type BridgeOutcome = "success" | "hinted" | "failed" | "mention";
export interface BridgeEffect {
	action: "none" | "credit" | "lapse";
	grade?: 1 | 2 | 3;
	/** How much of a direct review's effect to apply. */
	weight?: number;
	misconception?: boolean;
}
/** A produced bridge is a weaker, noisier signal than a direct card: half a review (a design judgement, tuned from the log). */
export const BRIDGE_CREDIT = 0.5;

export function bridgeEffect(outcome: BridgeOutcome): BridgeEffect {
	switch (outcome) {
		case "success": return { action: "credit", grade: 3, weight: BRIDGE_CREDIT };
		case "hinted": return { action: "credit", grade: 2, weight: BRIDGE_CREDIT };
		case "failed": return { action: "lapse", grade: 1, weight: 1, misconception: true };
		default: return { action: "none" };
	}
}

export interface Schedule { stability: number; dueMs: number }
/** Move a card `weight` of the way to what a full review would give; the due date never moves earlier on credit. */
export function blendSchedule(old: Schedule, full: Schedule, nowMs: number, weight: number): Schedule {
	return {
		stability: old.stability + weight * (full.stability - old.stability),
		dueMs: Math.max(old.dueMs, Math.round(nowMs + weight * (full.dueMs - nowMs))),
	};
}
