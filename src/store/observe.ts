/**
 * U02a: one door for every method (UNIFIED_MODEL 1.3). An observation is one answer; it can target several units at
 * once: the new skill (primary, weight 1), the old units it needed (required, 0.5) and the link between them (link, 1).
 * observe() writes one recordEvidence per target and one line in learner/observations.jsonl, so skills.json is always a
 * fold of the ledger: replayObservations() rebuilds it. Every course-skill target also writes its concepts' units
 * (required, 0.3), so what one course shows about an idea reaches every course that uses it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { Condition, EvidenceSource, HelpLevel, IssueKind, ItemKind, Level } from "../core/bkt.ts";
import { stampBasis, type Basis } from "../core/learner-basis.ts";
import { allSkills } from "../core/contracts/course-plan.ts";
import { conceptName, conceptResolver } from "./concepts.ts";
import { getPlan } from "./folders.ts";
import { recordEvidence, unitCan, unitsFor } from "./learner.ts";
import { statMemo } from "./stat-memo.ts";

export type TargetRole = "primary" | "required" | "link";
export interface Target { folder: string; unit: string; role: TargetRole; weight: number }
export interface Observation {
	at?: string;
	item: string;
	source: EvidenceSource;
	kind?: ItemKind;
	correct: boolean;
	hinted?: boolean;
	level?: Level;
	conditions?: Condition[];
	minutes?: number;
	/** FSRS grade when the method gives one (cards). */
	grade?: 1 | 2 | 3 | 4;
	/** How much help the step took (alone | hint | together | shown); see core/step-record.ts and Evidence.help. */
	help?: HelpLevel;
	ref?: string;
	/** The course the answer was given in (a chat's folder), when no target names one: narrows the concept resolver to it. */
	folder?: string;
	/** What a wrong answer showed. It lands on the primary target, else the first. */
	issue?: { kind: IssueKind; text: string };
	/**
	 * How the app came to know it (core/learner-basis.ts). observe() stamps the source's basis from the one table; a caller may
	 * name one only to trust the row less (an `outside` row of graded work of their own), never more.
	 */
	basis?: Basis;
	/**
	 * The learner's answer this row is about (answerKey: the chat and the moment of their last answer). Two tools that record the
	 * same answer (the tutor's evidence call and its mind_note) write it once: a unit that already has a row for this answer is skipped.
	 */
	answer?: string;
	targets: Target[];
}
export interface LedgerTarget extends Target {
	/** The unit's p x R just before the answer. */
	predicted?: number;
	/** This target carries the observation's issue. */
	issue?: true;
}
/** A ledger line. Lines written before 12 Nov 2026 have no basis: rowBasis (core/learner-basis.ts) infers it from the source. */
export type ObservationLine = Omit<Observation, "targets"> & { at: string; targets: LedgerTarget[] };

/** Weight of the rows an answer writes on the concepts of the skill it was about. */
export const CONCEPT_WEIGHT = 0.3;

const LEDGER = () => path.join(PATHS.data, "learner", "observations.jsonl");
const isImplicit = (folder: string) => folder.startsWith("@");

export function observationLog(): ObservationLine[] {
	try {
		return fs.readFileSync(LEDGER(), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ObservationLine]; } catch { return []; } });
	} catch {
		return [];
	}
}

/** The concepts a course skill names. */
function conceptsOf(folder: string, unit: string): string[] {
	if (isImplicit(folder)) return [];
	const skill = allSkills(getPlan(folder) ?? { modules: [] }).find((s) => s.id === unit);
	return [...new Set((skill?.concepts ?? []).map(conceptName).filter(Boolean))];
}

/** Resolves ids to units and adds the concept rows; the result is what the ledger holds. */
function expand(targets: readonly Target[], folder?: string): Target[] {
	const course = targets.find((t) => !isImplicit(t.folder))?.folder ?? folder;
	const out: Target[] = [];
	const seen = new Set<string>();
	// Every @concept unit is written under the concept index's canonical name, whoever named it (the one resolver).
	const resolve = conceptResolver(course);
	const add = (t: Target) => {
		if (t.folder === "@concept") t = { ...t, unit: resolve(t.unit) };
		const key = `${t.folder}\u0001${t.unit}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push(t);
	};
	for (const t of targets) for (const unit of isImplicit(t.folder) ? [t.unit] : unitsFor(t.folder, t.unit)) add({ ...t, unit });
	for (const t of [...out]) {
		if (t.role === "link") continue;
		for (const c of conceptsOf(t.folder, t.unit)) add({ folder: "@concept", unit: c, role: "required", weight: CONCEPT_WEIGHT });
	}
	return out;
}

function write(line: ObservationLine, t: LedgerTarget): void {
	recordEvidence(t.folder, t.unit, {
		at: line.at, item: line.item, source: line.source, correct: line.correct, weight: t.weight,
		...(line.basis ? { basis: line.basis } : {}),
		...(line.hinted ? { hinted: true } : {}),
		...(line.kind ? { kind: line.kind } : {}),
		...(line.ref ? { ref: line.ref } : {}),
		...(t.issue && line.issue ? { issue: line.issue } : {}),
		...(line.level ? { level: line.level } : {}),
		...(line.conditions?.length ? { conditions: line.conditions } : {}),
		...(line.minutes !== undefined ? { minutes: line.minutes } : {}),
		...(line.grade ? { grade: line.grade } : {}),
		...(line.help ? { help: line.help } : {}),
		...(t.predicted !== undefined ? { predicted: t.predicted } : {}),
	});
}

const unitKey = (t: { folder: string; unit: string }) => `${t.folder}|${t.unit}`;

/** The units each answer already has a row on, from the ledger (parsed once per change of the file). */
function answeredUnits(): Map<string, Set<string>> {
	return statMemo(LEDGER(), () => {
		const out = new Map<string, Set<string>>();
		for (const l of observationLog()) if (l.answer) { const s = out.get(l.answer) ?? new Set<string>(); for (const t of l.targets) s.add(unitKey(t)); out.set(l.answer, s); }
		return out;
	}, `${LEDGER()}#answers`);
}

/** The key of the learner's latest answer in a chat: their last message or tool answer (quiz, explain, ask), by its time. Undefined with none. */
export function answerKey(chatId: string, messages: readonly { role?: string; timestamp?: number; toolName?: string }[] | undefined): string | undefined {
	let at: number | undefined;
	for (const m of messages ?? []) {
		if (typeof m.timestamp !== "number" || (at !== undefined && m.timestamp <= at)) continue;
		if (m.role === "user" || (m.role === "toolResult" && ["quiz", "explain", "ask"].includes(String(m.toolName)))) at = m.timestamp;
	}
	return at === undefined ? undefined : `${chatId}@${at}`;
}

/** Writes the observation to every target and the ledger. Returns the ledger line (with no targets, and nothing written, when every unit already holds this answer). */
export function observe(obs: Observation): ObservationLine {
	const at = obs.at ?? new Date().toISOString();
	const done = obs.answer ? answeredUnits().get(obs.answer) : undefined;
	const targets = expand(obs.targets, obs.folder).filter((t) => !done?.has(unitKey(t)));
	const carrier = targets.findIndex((t) => t.role === "primary");
	const issueAt = obs.issue ? (carrier >= 0 ? carrier : 0) : -1;
	const { targets: _t, basis: asked, ...rest } = obs;
	const line: ObservationLine = { ...rest, at, basis: stampBasis(obs.source, asked), targets: [] };
	targets.forEach((t, i) => {
		const predicted = unitCan(t.folder, t.unit);
		const lt: LedgerTarget = { ...t, ...(predicted !== undefined ? { predicted } : {}), ...(i === issueAt ? { issue: true as const } : {}) };
		line.targets.push(lt);
		write(line, lt);
	});
	if (!line.targets.length && obs.targets.length) return line; // the same answer, already written
	fs.mkdirSync(path.dirname(LEDGER()), { recursive: true });
	fs.appendFileSync(LEDGER(), JSON.stringify(line) + "\n");
	return line;
}

/** Rebuilds the evidence of every unit from the ledger, in order, without adding to it. Returns the lines replayed. */
export function replayObservations(): number {
	const lines = observationLog();
	for (const line of lines) for (const t of line.targets) write(line, t);
	return lines.length;
}

export { joinFreeUnits } from "./concepts.ts";
