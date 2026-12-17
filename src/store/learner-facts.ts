/**
 * The long tail of what is known about the learner: every fact the extractor wrote (and imported facts that did not fit
 * the card), in learner/facts.json. No size worth worrying about (MAX_TAIL_FACTS); only a few are ever put in a prompt,
 * chosen by src/core/learner-recall.ts. The learner's own notes stay in learner/profile.md (the card).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { cardFacts, COMPACT_EVERY_NEW, COMPACT_MIN_FACTS, COMPACT_MIN_GAP_MS, compactionGroups, mergedFact, parseCompaction, rank, recallText, retrieveBlock, queryText, type Fact, type Item } from "../core/learner-recall.ts";
import { contentWords } from "../core/memory.ts";
import { historyEntries } from "./learner-history.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export interface FactBook { facts: Fact[]; compaction?: { at: string; total: number } }

const FILE = () => path.join(PATHS.data, "learner", "facts.json");

export function readFactBook(): FactBook {
	try {
		const b = JSON.parse(fs.readFileSync(FILE(), "utf8")) as FactBook;
		const facts = Array.isArray(b?.facts) ? b.facts.filter((f) => f && typeof f.id === "string" && typeof f.text === "string" && typeof f.at === "string") : [];
		return { facts: facts.map((f) => ({ ...f, seen: Number.isFinite(f.seen) ? f.seen : 1, source: f.source === "import" ? "import" : "auto" })), ...(b?.compaction ? { compaction: b.compaction } : {}) };
	} catch { return { facts: [] }; }
}

export function writeFactBook(b: FactBook): void {
	fs.mkdirSync(path.dirname(FILE()), { recursive: true });
	writeFileAtomicSync(FILE(), JSON.stringify(b, null, 1), { allowInPlaceFallback: true });
}

export const tailFacts = (): Fact[] => readFactBook().facts;

/**
 * The compaction's write cycle on the fact book (server/learner-memory.ts compactMemory runs the model between the halves).
 * Start: the growth and gap conditions (skipped with `force`) and the groups of overlapping auto facts. Stamp: nothing to merge.
 * Apply: reads the book again (it may have changed while the model was thinking) and merges only facts still there unchanged.
 */
export function compactionStart(now: Date, force: boolean): { ok: false; why: string } | { ok: true; groups: ReturnType<typeof compactionGroups> } {
	const book = readFactBook();
	const total = book.facts.length;
	if (!force) {
		if (total < COMPACT_MIN_FACTS) return { ok: false, why: "the tail is small" };
		if (book.compaction && total - book.compaction.total < COMPACT_EVERY_NEW) return { ok: false, why: "not enough new facts since the last time" };
		if (book.compaction && now.getTime() - Date.parse(book.compaction.at) < COMPACT_MIN_GAP_MS) return { ok: false, why: "compacted recently" };
	}
	return { ok: true, groups: compactionGroups(book.facts) };
}
export function compactionStamp(now: Date): void {
	const book = readFactBook();
	writeFactBook({ ...book, compaction: { at: now.toISOString(), total: book.facts.length } });
}
export function compactionApply(merges: ReturnType<typeof parseCompaction>, now: Date, dryRun = false): { merged: number; removed: number; texts: string[] } {
	const fresh = readFactBook();
	let removed = 0;
	const kept = [...fresh.facts];
	const texts: string[] = [];
	for (const m of merges) {
		const ids = new Set(m.replace.map((f) => f.id));
		if (!m.replace.every((f) => kept.some((k) => k.id === f.id && k.source === "auto" && k.text === f.text))) continue;
		const at = kept.findIndex((k) => ids.has(k.id));
		const merged = mergedFact(m, factId());
		for (let i = kept.length - 1; i >= 0; i--) if (ids.has(kept[i]!.id)) { kept.splice(i, 1); removed++; }
		kept.splice(Math.min(at, kept.length), 0, merged);
		texts.push(merged.text);
		removed -= 1;
	}
	if (!dryRun) writeFactBook({ facts: kept, compaction: { at: now.toISOString(), total: kept.length } });
	return { merged: texts.length, removed, texts };
}

export const factId = (): string => `f_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The learner forgets one picked-up fact (the Profile page); returns its text so the caller can keep it from coming back. */
export function removeFact(id: string): string | undefined {
	const b = readFactBook();
	const f = b.facts.find((x) => x.id === id);
	if (!f) return undefined;
	writeFactBook({ ...b, facts: b.facts.filter((x) => x.id !== id) });
	return f.text;
}

/** The facts that joined the card on top of the notes: imported ones, then those seen in several chats, in a room of their own. */
export const promotedFacts = (_noteText = ""): Fact[] => cardFacts(tailFacts());

/**
 * What a chat is shown from the long tail: its own words and course decide (no model call), under a hard cap. `chat`
 * is the chat's record (title, folder, messages); without one, only the newest earlier chats qualify.
 */
export function retrievedContext(chat: { title?: string; folder?: string; messages?: readonly unknown[] } | undefined, now: Date, chatId?: string, noteText = "", maxChars?: number): string {
	const exclude = promotedFacts(noteText).map((f) => f.text);
	return retrieveBlock({ text: queryText(chat), ...(chat?.folder ? { folder: chat.folder } : {}) }, tailFacts(), historyEntries(), { now, ...(chatId ? { exceptChatId: chatId } : {}), ...(maxChars ? { maxChars } : {}) }, exclude);
}

/** Deep recall over every fact and every earlier chat. */
export const recallAll = (query: string, now: Date, exceptChatId?: string): string => recallText(query, tailFacts(), historyEntries(), now, exceptChatId ? { exceptChatId } : {});

/** The facts most related to a text (a transcript): what the extractor is told is already known, so it does not repeat them. */
export function relatedFactTexts(text: string, n: number): string[] {
	const all: Item[] = tailFacts().map((f) => ({ key: f.id, kind: "fact" as const, text: f.text, at: f.at, seen: f.seen, imported: f.source === "import", words: contentWords(f.text) }));
	if (!all.length) return [];
	return rank({ text }, all, new Date()).filter((r) => r.relevance > 0).slice(0, n).map((r) => r.item.text);
}
