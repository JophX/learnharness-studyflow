/**
 * The verdicts of the concept curation passes (core/concept-curation.ts), one per line, appended:
 *   mind/curation.jsonl   { kind: "quality", name, verdict, into?, reason?, at }
 *                         { kind: "homonym", name, same, at }
 * The extractor stays free and deterministic; these lines are applied on top of its output
 * (store/library.ts), so deleting the file gives back the plain extraction.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { curationFrom, type Curation, type CurationLine } from "../core/concept-curation.ts";

const FILE = () => path.join(PATHS.data, "mind", "curation.jsonl");

export function curationLines(): CurationLine[] {
	if (!fs.existsSync(FILE())) return [];
	return fs.readFileSync(FILE(), "utf8").split("\n").filter(Boolean).flatMap((l) => {
		try {
			const v = JSON.parse(l) as CurationLine;
			return v && (v.kind === "quality" || v.kind === "homonym" || v.kind === "dup" || v.kind === "gloss" || v.kind === "pair" || v.kind === "scan" || v.kind === "en" || v.kind === "rename") && typeof v.name === "string" ? [v] : [];
		} catch {
			return [];
		}
	});
}

export const loadCuration = (): Curation => curationFrom(curationLines());

/** Changes whenever a line is appended: the library's cache key. */
export function curationStamp(): string {
	try {
		const s = fs.statSync(FILE());
		return `${s.mtimeMs}:${s.size}`;
	} catch {
		return "none";
	}
}

export function recordCuration(lines: readonly CurationLine[]): void {
	if (!lines.length) return;
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	const at = new Date().toISOString();
	fs.appendFileSync(FILE(), lines.map((l) => JSON.stringify({ ...l, at }) + "\n").join(""));
}
