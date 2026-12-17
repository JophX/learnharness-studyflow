/**
 * The mind notes file (mind/notes.jsonl), the write side: one note per line, oldest first, the learner's own words and what the
 * tutor read them as. The one writer is mind_note (agent/tools/mind.ts); the readers are the concept catalog (store/concepts.ts),
 * the context pack's input (store/pack-input.ts) and the learner model (server/learner-model.ts), which every feature reads.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

const FILE = () => path.join(PATHS.data, "mind", "notes.jsonl");

/** Appends one note, stamped with when it was written. */
export function appendMindNote(note: Record<string, unknown> & { kind: string; said: string }, at: string = new Date().toISOString()): void {
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	fs.appendFileSync(FILE(), JSON.stringify({ ...note, at }) + "\n");
}
