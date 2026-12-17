/**
 * One JSON line per model turn of a setup stage, in the data folder (setup/<folder>.log.jsonl), so a slow run can be read
 * afterwards: a `next start` server prints nothing for a run that succeeds, and the CLI bridge keeps no transcript.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";

export const runLogFile = (folder: string): string => path.join(PATHS.data, "setup", `${folder.replace(/[^\p{L}\p{N}_-]+/gu, "-")}.log.jsonl`);

/** Append one line; never throws (a log must not fail a run). */
export function logRun(folder: string, entry: { stage: string; turn?: number; tools?: string; ms?: number; outputTokens?: number; stop?: string; note?: string; module?: string }): void {
	try {
		const file = runLogFile(folder);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
	} catch { /* diagnostics only */ }
}

/** A turn logger: `ms` is the time since the previous turn (or since creation). `module` marks a module agent's lines. */
export function turnLogger(folder: string, stage: string, module?: string): (turn: number, tools: string, outputTokens: number, stop: string) => void {
	let last = Date.now();
	return (turn, tools, outputTokens, stop) => {
		const now = Date.now();
		logRun(folder, { stage, ...(module ? { module } : {}), turn, tools, ms: now - last, outputTokens, stop });
		last = now;
	};
}
