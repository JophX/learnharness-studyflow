/**
 * The prober's "this covers that" judgements, stored once (docs/design/one-learner-model.md gap 8): a unit of a course is the same idea
 * as something the app already knows about the learner (a unit of another course, a concept, a StudyFlow pass). Kept here, not in one
 * course's assessment, so every course, lesson and check reads them through the learner model (src/server/learner-model.ts).
 *   learner/model-links.jsonl   one link per line, oldest first; a later line with removed: true drops it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { statMemo } from "./stat-memo.ts";

export interface ModelLink {
	/** The unit judged: its ledger folder (a course slug or "@concept") and id. */
	unit: { folder: string; id: string };
	/** The stable key of what covers it (src/server/learner-model.ts Source.key): "unit:<folder>:<id>", "studyflow:<slug>", ... */
	source: string;
	/** What it was, in words, when judged. */
	text: string;
	by: "prober";
	at: string;
	removed?: true;
}

const FILE = () => path.join(PATHS.data, "learner", "model-links.jsonl");
const keyOf = (l: Pick<ModelLink, "unit" | "source">) => `${l.unit.folder}|${l.unit.id}|${l.source}`;

function fold(): ModelLink[] {
	let text = "";
	try { text = fs.readFileSync(FILE(), "utf8"); } catch { return []; }
	const live = new Map<string, ModelLink>();
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			const l = JSON.parse(line) as ModelLink;
			if (!l?.unit?.folder || !l.unit.id || !l.source) continue;
			if (l.removed) live.delete(keyOf(l)); else live.set(keyOf(l), l);
		} catch { /* a torn line */ }
	}
	return [...live.values()];
}

/** The live links. */
export function modelLinks(): ModelLink[] {
	return statMemo(FILE(), fold);
}

/** Stores a judgement once; returns true when it was new. */
export function addModelLink(l: Omit<ModelLink, "at" | "by"> & { at?: string }): boolean {
	if (modelLinks().some((x) => keyOf(x) === keyOf(l))) return false;
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	fs.appendFileSync(FILE(), JSON.stringify({ unit: l.unit, source: l.source, text: l.text, by: "prober", at: l.at ?? new Date().toISOString() } satisfies ModelLink) + "\n");
	return true;
}
