/**
 * Lab events per chat (docs/LESSON_ARCHITECTURE.md 5.5): data/labs/events/<chatId>.jsonl, appended in batches and bounded
 * (the file is cut back to the newest KEEP lines once it passes MAX). Read by code only: the lab trace and the signals.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { LabEvent } from "../core/lab-kit/kit.ts";

const KEEP = 400;
const MAX = 600;
const SAFE_CHAT = /^[A-Za-z0-9_-]{1,80}$/;
export const eventsFile = (chatId: string) => path.join(PATHS.data, "labs", "events", `${chatId}.jsonl`);

/** Appends the events; false when the chat id is not a plain id. */
export function appendLabEvents(chatId: string, events: readonly LabEvent[]): boolean {
	if (!SAFE_CHAT.test(chatId)) return false;
	if (!events.length) return true;
	const file = eventsFile(chatId);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
	const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
	if (lines.length > MAX) fs.writeFileSync(file, lines.slice(-KEEP).join("\n") + "\n");
	return true;
}

/** The newest `limit` events of a chat, oldest first. */
export function readLabEvents(chatId: string, limit = KEEP): LabEvent[] {
	if (!SAFE_CHAT.test(chatId)) return [];
	try {
		return fs.readFileSync(eventsFile(chatId), "utf8").split("\n").filter(Boolean).slice(-limit).flatMap((l) => { try { return [JSON.parse(l) as LabEvent]; } catch { return []; } });
	} catch { return []; }
}
