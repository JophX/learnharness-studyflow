/**
 * The history of earlier chats, as the next chat reads it: one digest per chat (what was discussed, asked, found hard,
 * where they stopped), kept in learner/history.json with the day's model-call count. Written by
 * src/server/learner-memory.ts after a chat has been quiet; read at the start of every new chat and by `mind_read`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { HistoryEntry } from "../core/learner-memory-extract.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

interface Book { entries: Record<string, HistoryEntry>; calls?: { day: string; n: number } }

const FILE = () => path.join(PATHS.data, "learner", "history.json");

function readBook(): Book {
	try {
		const b = JSON.parse(fs.readFileSync(FILE(), "utf8")) as Book;
		return b && typeof b.entries === "object" && b.entries ? b : { entries: {} };
	} catch { return { entries: {} }; }
}

function writeBook(b: Book): void {
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	writeFileAtomicSync(FILE(), JSON.stringify(b, null, 1), { allowInPlaceFallback: true });
}

export const historyEntries = (): HistoryEntry[] => Object.values(readBook().entries);
export const historyEntry = (chatId: string): HistoryEntry | undefined => readBook().entries[chatId];

export function putHistory(entry: HistoryEntry): void {
	const b = readBook();
	b.entries[entry.chatId] = entry;
	writeBook(b);
}

/** The learner forgets one earlier chat. The chat itself stays; only the memory of it goes (it is not read again). */
export function forgetHistory(chatId: string): boolean {
	const b = readBook();
	const e = b.entries[chatId];
	if (!e) return false;
	b.entries[chatId] = { ...e, digest: "", topics: [] };
	writeBook(b);
	return true;
}

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const callsToday = (now = new Date()): number => { const c = readBook().calls; return c && c.day === dayOf(now) ? c.n : 0; };
export function countCall(now = new Date()): void {
	const b = readBook();
	b.calls = { day: dayOf(now), n: callsToday(now) + 1 };
	writeBook(b);
}

import { recentBlock } from "../core/learner-memory-extract.ts";
/** The "lately together" block every new chat starts with (empty when there is nothing to say). */
export const recentContext = (now: Date = new Date(), exceptChatId?: string): string => recentBlock(historyEntries(), now, exceptChatId);
