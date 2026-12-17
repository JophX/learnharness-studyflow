/**
 * One write when a step closes (10 Nov review 2, part 0). When a step of the learner's work closes, code records the step
 * with how much help it took; that one record feeds the evidence ledger (store/observe.ts), the retention schedule (via
 * the ledger), the concept map, StudyFlow progress and the alone-share data. `help` is not the teacher's opinion: it is
 * the highest help level the State block called for while the step was open (the state log, one entry per turn).
 * Pure; the IO side is src/server/step-close.ts and src/store/step-records.ts.
 */
import type { Rung } from "./assistance.ts";
import type { HelpLevel } from "./bkt.ts";
import type { Observation, Target } from "../store/observe.ts";

export type { HelpLevel };
export const HELP_LEVELS: readonly HelpLevel[] = ["alone", "hint", "together", "shown"];

export interface StepRecord {
	at: string;
	chat: string;
	folder?: string;
	/** The runbook step id, later the tree leaf. */
	node: string;
	title: string;
	/** Step.skills: course-plan skill ids, or concept names. */
	concepts: string[];
	/** Older concepts the step stood on (the State block's Uses and Bring back). */
	uses: string[];
	/** activity.kind: decide, derive, write-code, by-hand ... */
	kind: string;
	help: HelpLevel;
	/** Turns on which they made no progress while the step was open (the State block's stall run, highest). */
	stalls: number;
	minutes: number;
	studyflow?: { taskId?: string; partId?: string };
	conditions?: ("exam" | "timed")[];
}

/** One line of the state log: what the State block said on one turn (written where the block is built). */
export interface StateLogEntry {
	at: string;
	chat: string;
	/** The open step's id, when the card names one. */
	step?: string;
	help: Rung;
	stallRun: number;
	/** The State block's Uses of that turn (names and tags), so the step record can say what the step stood on and whether the base was shaky. */
	uses?: { name: string; tag: string }[];
}

/** The help level a rung stands for. */
export const helpOfRung = (r: Rung): HelpLevel => (r >= 4 ? "shown" : r === 3 ? "together" : r >= 1 ? "hint" : "alone");

/** The help level of a step: the highest level the State block called for while it was open. No log entry means they drove. */
export function helpOfStep(entries: readonly Pick<StateLogEntry, "help" | "stallRun">[]): { help: HelpLevel; stalls: number } {
	let top = 0;
	let stalls = 0;
	for (const e of entries) {
		// Two turns of no progress put help one rung higher than the block said (the block's own cap says the same).
		const rung = Math.min(4, e.help + (e.stallRun >= 2 ? 1 : 0));
		if (rung > top) top = rung;
		if (e.stallRun > stalls) stalls = e.stallRun;
	}
	return { help: helpOfRung(top as Rung), stalls };
}

/** Weight of a step done together: a small credit (part-credit blending moves an existing schedule that share of the way). */
export const TOGETHER_WEIGHT = 0.3;
/** What a step stood on counts as, half a full observation (the memory code blends an existing schedule that share of the way). */
export const USES_WEIGHT = 0.5;
/** A right answer on a base that is shaky or unknown is partial proof (rule 42). */
export const SHAKY_BASE_WEIGHT = 0.7;

export interface StepTargets {
	/** The step's concepts as ledger targets, primary first. */
	primary: Target[];
	/** The older concepts it stood on, as `required` targets. */
	uses: Target[];
	/** Some prerequisite it stood on is shaky or unknown (rule 42). */
	shakyBase?: boolean;
}

/**
 * The one observation a closed step writes. Table (review 2, part 0):
 *   alone    right, unhelped; counts toward mastery; memory Good.
 *   hint     knowing unchanged; memory Hard.
 *   together knowing weight 0.3; hardens an existing schedule only.
 *   shown    nothing for knowing or memory; a gap is recorded.
 * `uses` go in as `required` targets at half weight.
 */
export function stepObservationOf(r: StepRecord, t: StepTargets): Observation {
	const w = r.help === "together" ? TOGETHER_WEIGHT : r.help === "alone" && t.shakyBase ? SHAKY_BASE_WEIGHT : 1;
	const primary = t.primary.map((p, i) => ({ ...p, weight: i === 0 ? w : Math.min(w, p.weight) }));
	const uses = t.uses.map((u) => ({ ...u, weight: r.help === "shown" ? 0 : USES_WEIGHT * w }));
	return {
		at: r.at,
		item: `step:${r.chat}:${r.node}`,
		source: "teacher",
		kind: "free",
		correct: r.help !== "shown",
		// Every reader of the ledger that asks "right and unhelped?" must say no for anything but alone.
		...(r.help !== "alone" ? { hinted: true } : {}),
		help: r.help,
		...(r.help === "hint" ? { grade: 2 as const } : {}),
		...(r.minutes > 0 ? { minutes: r.minutes } : {}),
		...(r.conditions?.length ? { conditions: [...r.conditions] } : {}),
		ref: r.chat,
		...(r.folder ? { folder: r.folder } : {}),
		...(r.help === "shown" ? { issue: { kind: "gap" as const, text: `needed a worked step on "${r.title}"` } } : {}),
		targets: [...primary, ...uses.filter((u) => u.weight > 0)],
	};
}

/** The alone-share of a set of step records (0-1); undefined with none. The number the learner asked for. */
export function aloneShare(records: readonly Pick<StepRecord, "help">[]): number | undefined {
	return records.length ? records.filter((r) => r.help === "alone").length / records.length : undefined;
}

/**
 * How this learner works, from their closed steps (the planner reads it as learner.md "How they work"): up to four short
 * lines. Pure; empty with fewer than three steps (too little to say anything true).
 */
export function workHabits(records: readonly Pick<StepRecord, "help" | "kind" | "minutes" | "stalls">[]): string[] {
	const recent = records.slice(-30);
	if (recent.length < 3) return [];
	const pct = (n: number, of: number) => `${Math.round((100 * n) / of)}%`;
	const mins = recent.map((r) => r.minutes).filter((m) => m > 0).sort((a, b) => a - b);
	const median = mins.length ? mins[Math.floor(mins.length / 2)]! : 0;
	const lines = [`- Of their last ${recent.length} steps, ${pct(recent.filter((r) => r.help === "alone").length, recent.length)} were done alone, ${pct(recent.filter((r) => r.help === "shown").length, recent.length)} needed a worked step.`];
	if (median) lines.push(`- A step takes them about ${median} minutes.`);
	const byKind = new Map<string, { n: number; alone: number }>();
	for (const r of recent) { const k = byKind.get(r.kind) ?? { n: 0, alone: 0 }; k.n++; if (r.help === "alone") k.alone++; byKind.set(r.kind, k); }
	const kinds = [...byKind].filter(([, v]) => v.n >= 2).map(([kind, v]) => ({ kind, share: v.alone / v.n })).sort((a, b) => b.share - a.share);
	if (kinds.length >= 2 && kinds[0]!.share - kinds[kinds.length - 1]!.share >= 0.4) lines.push(`- Alone most often on "${kinds[0]!.kind}" steps, least on "${kinds[kinds.length - 1]!.kind}" steps.`);
	const stalled = recent.filter((r) => r.stalls >= 2).length;
	if (stalled >= 2) lines.push(`- They stalled (two turns of no progress) on ${stalled} of those steps: give them a smaller first move.`);
	return lines;
}
