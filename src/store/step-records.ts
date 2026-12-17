/**
 * The step records and the state log (core/step-record.ts). `data/learner/steps.jsonl` is the log of the work: one line per
 * closed step ("We should be logging the work that we are doing"). `data/learner/state/<chat>.jsonl` is what the State
 * block said each turn, so help is read from it and never from the teacher's opinion. Append-only files.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { StateLogEntry, StepRecord } from "../core/step-record.ts";

const STEPS = () => path.join(PATHS.data, "learner", "steps.jsonl");
const stateFile = (chat: string) => path.join(PATHS.data, "learner", "state", `${chat.replace(/[^a-z0-9_-]/gi, "_")}.jsonl`);

const lines = <T>(file: string): T[] => {
	try {
		return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as T]; } catch { return []; } });
	} catch {
		return [];
	}
};

export function stepRecords(filter: { chat?: string; folder?: string } = {}): StepRecord[] {
	return lines<StepRecord>(STEPS()).filter((r) => (!filter.chat || r.chat === filter.chat) && (!filter.folder || r.folder === filter.folder));
}

/** Appends a record once per chat, step and moment it opened: closing the same step again records nothing new. Returns false when it was already there. */
export function appendStepRecord(r: StepRecord, key: string): boolean {
	if (lines<StepRecord & { key?: string }>(STEPS()).some((x) => x.chat === r.chat && x.key === key)) return false;
	fs.mkdirSync(path.dirname(STEPS()), { recursive: true });
	fs.appendFileSync(STEPS(), JSON.stringify({ ...r, key }) + "\n");
	return true;
}

export function appendStateLog(e: StateLogEntry): void {
	try {
		const file = stateFile(e.chat);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, JSON.stringify(e) + "\n");
	} catch { /* the log is for reading later; a turn never fails on it */ }
}

/** The state log of one chat; with `step` and `since`, the entries made while that step was open. */
export function stateLogFor(chat: string, filter: { step?: string; since?: string } = {}): StateLogEntry[] {
	return lines<StateLogEntry>(stateFile(chat)).filter((e) => (!filter.step || e.step === filter.step) && (!filter.since || e.at >= filter.since));
}
