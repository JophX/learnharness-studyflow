import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

/**
 * Feedback about the app or the session ("it doesn't know where I am", "why page numbers?") is not evidence about a
 * concept. It lives in its own file, mind/feedback.jsonl, which no learner-model reader opens, so it can never set a
 * concept's state, become a misconception or earn a review. The main thread can read it to improve the app.
 */
export const FEEDBACK_FILE = (dataDir: string = PATHS.data) => path.join(dataDir, "mind", "feedback.jsonl");

export interface FeedbackNote { said: string; means?: string; topic?: string; concepts?: string | string[]; at: string; movedFrom?: string }

export function appendFeedback(note: Omit<FeedbackNote, "at"> & { at?: string }, dataDir?: string): void {
	const file = FEEDBACK_FILE(dataDir);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, JSON.stringify({ ...note, at: note.at ?? new Date().toISOString() }) + "\n");
}

export function readFeedback(dataDir?: string): FeedbackNote[] {
	try {
		return fs.readFileSync(FEEDBACK_FILE(dataDir), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as FeedbackNote]; } catch { return []; } });
	} catch { return []; }
}

/**
 * One-off repair: moves the notes of mind/notes.jsonl whose `said` starts with one of `saidStarts` into feedback.jsonl
 * (dropping kind, held and concepts, so they stop touching any concept). Idempotent. Returns how many moved.
 */
export function moveNotesToFeedback(saidStarts: readonly string[], dataDir: string = PATHS.data): number {
	const notes = path.join(dataDir, "mind", "notes.jsonl");
	if (!fs.existsSync(notes)) return 0;
	const keep: string[] = [];
	let moved = 0;
	for (const line of fs.readFileSync(notes, "utf8").split("\n").filter(Boolean)) {
		let n: { kind?: string; said?: string; means?: string; topic?: string; at?: string } | undefined;
		try { n = JSON.parse(line); } catch { /* keep unreadable lines untouched */ }
		if (n && typeof n.said === "string" && saidStarts.some((s) => n!.said!.startsWith(s))) {
			appendFeedback({ said: n.said, ...(n.means ? { means: n.means } : {}), ...(n.topic ? { topic: n.topic } : {}), ...(n.at ? { at: n.at } : {}), movedFrom: `notes.jsonl kind=${n.kind ?? "?"}` }, dataDir);
			moved++;
		} else keep.push(line);
	}
	if (moved) {
		fs.copyFileSync(notes, `${notes}.bak-feedback`);
		fs.writeFileSync(notes, keep.length ? keep.join("\n") + "\n" : "");
	}
	return moved;
}
