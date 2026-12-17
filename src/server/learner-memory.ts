/**
 * Writes the learner's memory from their conversations (pure parts: src/core/learner-memory-extract.ts).
 *
 * WHEN: a chat that has been quiet for IDLE_MS (a timer set when a turn settles), when the learner finishes it, and by
 * a throttled sweep for chats that never got there (a restart loses timers). Never on a page load, never per turn.
 * COST: one cheap "extractor" call per run, reading only what came after the last run; at most MAX_RUNS_PER_CHAT per
 * chat and MAX_RUNS_PER_DAY per day; one failure backs that chat off for FAIL_BACKOFF_MS; a call that stopped on length
 * is never repeated (the guard refuses the same input, and the backoff stops a different one). Every call goes
 * through withFeature("memory:extract"), so it is a named line in data/usage/model-calls.jsonl.
 */
import { courseCodeRules, shownCourseName } from "../core/course-name.ts";
import { emit } from "../core/events.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import {
	compactTranscript, extractPrompt, EXTRACT_SYSTEM, MAX_RUNS_PER_CHAT, MAX_RUNS_PER_DAY, parseExtraction, worthReading,
	type HistoryEntry,
} from "../core/learner-memory-extract.ts";
import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { withFeature } from "../agent/call-guard.ts";
import { getFolder, listFolders } from "../store/folders.ts";
import { callsToday, countCall, historyEntry, putHistory } from "../store/learner-history.ts";
import { addFacts, memoryNotes, updateAutoNote } from "../store/learner-memory.ts";
import { compactionApply, compactionStamp, compactionStart, relatedFactTexts } from "../store/learner-facts.ts";
import { COMPACT_SYSTEM, compactPrompt, parseCompaction } from "../core/learner-recall.ts";
import { stores } from "./stores.ts";

export const FAIL_BACKOFF_MS = 10 * 60_000;
export const IDLE_MS = 2 * 60_000;
export const SWEEP_EVERY_MS = 10 * 60_000;
/** One sweep makes at most this many model calls. */
export const SWEEP_MAX_CALLS = 3;

export type Extractor = (system: string, prompt: string) => Promise<string>;

const liveExtractor: Extractor = async (system, prompt) => {
	// Late import: chat-handler reaches this module (through summaries), so the engine is fetched when needed.
	const { engineForRole } = await import("./chat-handler.ts");
	const engine: PiEngine | undefined = engineForRole("extractor");
	if (!engine) throw new Error("No model is set up.");
	const { text } = await runSubagent([], { role: "extractor", engine, prompt, systemPrompt: system, maxTurns: 1 });
	return text;
};
let extractor: Extractor = liveExtractor;
/** Test seam: replace the model call; returns a restore function. */
export function setExtractor(e: Extractor | null): () => void {
	const before = extractor;
	extractor = e ?? liveExtractor;
	return () => { extractor = before; };
}

const G = globalThis as unknown as { __lhMemory?: { running: Set<string>; failed: Map<string, number>; timers: Map<string, ReturnType<typeof setTimeout>>; lastSweep: number; compactFailed: number } };
const state = (G.__lhMemory ??= { running: new Set(), failed: new Map(), timers: new Map(), lastSweep: 0, compactFailed: 0 });

export type ExtractOutcome =
	| { ok: true; added: string[]; duplicates: string[]; evicted: string[]; full: string[]; updated: string[]; digest: string; topics: string[] }
	| { ok: false; why: string };

/**
 * Reads what is new in one chat and writes its facts and digest. Never throws. `dryRun` calls the model and reports
 * what it would add without writing anything (the backfill's preview).
 */
export async function extractChat(chatId: string, now: Date = new Date(), opts: { dryRun?: boolean } = {}): Promise<ExtractOutcome> {
	try {
		if (state.running.has(chatId)) return { ok: false, why: "already running" };
		const chat = stores.chatStore.getChat(chatId);
		if (!chat) return { ok: false, why: "no such chat" };
		if (chat.planner) return { ok: false, why: "a course-design chat" };
		const before = historyEntry(chatId);
		const upto = Math.min(before?.upto ?? 0, chat.messages.length);
		if (!worthReading(chat.messages, upto)) return { ok: false, why: "nothing new from the learner" };
		if ((before?.runs ?? 0) >= MAX_RUNS_PER_CHAT) return { ok: false, why: "this chat has used its runs" };
		if (callsToday(now) >= MAX_RUNS_PER_DAY) return { ok: false, why: "the day's budget is spent" };
		const failedAt = state.failed.get(chatId);
		if (failedAt && Date.now() - failedAt < FAIL_BACKOFF_MS) return { ok: false, why: "failed recently" };
		const transcript = compactTranscript(sessionMarkdown(chat.messages.slice(upto), { anchors: false }));
		if (transcript.length < 12) return { ok: false, why: "nothing to read" };
		state.running.add(chatId);
		try {
			const folder = chat.folder ? getFolder(chat.folder) : null;
			const prompt = extractPrompt({
				codes: courseCodeRules(listFolders()),
				transcript, notes: [...memoryNotes(), ...relatedFactTexts(transcript, 25)], ...(before?.digest ? { before: before.digest } : {}), title: chat.title,
				...(folder ? { course: shownCourseName(folder) } : {}), kind: chat.kind ?? "teach", date: (chat.updatedAt || now.toISOString()).slice(0, 10),
			});
			countCall(now);
			let text = "";
			try { text = await withFeature("memory:extract", `memory:${chatId}`, () => extractor(EXTRACT_SYSTEM, prompt)); }
			catch (e) { state.failed.set(chatId, Date.now()); return { ok: false, why: `the model failed: ${e instanceof Error ? e.message : String(e)}` }; }
			const x = parseExtraction(text);
			if (!x) { state.failed.set(chatId, Date.now()); return { ok: false, why: "the answer was empty or unusable" }; }
			state.failed.delete(chatId);
			if (opts.dryRun) {
				const d = addFacts(x.typed, { source: "auto", chat: chatId, now, dryRun: true, ...(chat.folder ? { folder: chat.folder } : {}) });
				return { ok: true, added: d.added, duplicates: d.duplicates, evicted: d.evicted, full: d.full, updated: x.updates.map((u) => `${u.old} -> ${u.text}`), digest: x.digest, topics: x.topics };
			}
			const r = addFacts(x.typed, { source: "auto", chat: chatId, now, ...(chat.folder ? { folder: chat.folder } : {}) });
			const updated: string[] = [];
			for (const u of x.updates) { const w = updateAutoNote(u.old, u.text); if (w.ok) updated.push(w.message); }
			const entry: HistoryEntry = {
				chatId, at: chat.updatedAt || now.toISOString(), title: chat.title, kind: chat.kind ?? "teach", ...(chat.folder ? { folder: chat.folder } : {}),
				digest: x.digest || before?.digest || "", topics: x.topics.length ? x.topics : before?.topics ?? [], upto: chat.messages.length, runs: (before?.runs ?? 0) + 1,
			};
			putHistory(entry);
			if (r.added.length || updated.length) emit("chats-changed", {});
			await compactMemory(now);
			return { ok: true, added: r.added, duplicates: r.duplicates, evicted: r.evicted, full: r.full, updated, digest: entry.digest, topics: entry.topics };
		} finally { state.running.delete(chatId); }
	} catch (e) {
		return { ok: false, why: `error: ${e instanceof Error ? e.message : String(e)}` };
	}
}

export type CompactOutcome = { ok: true; merged: number; removed: number; texts: string[] } | { ok: false; why: string };

/**
 * COMPACTION, not eviction: when the long tail has grown (COMPACT_MIN_FACTS and COMPACT_EVERY_NEW new facts since the
 * last time, at most once per COMPACT_MIN_GAP_MS), ONE call merges groups of overlapping auto facts into single facts.
 * Imported facts and the learner's notes are never in a group. Same guards as the extractor: counted against the day's
 * budget, backed off after a failure, never retried, a named line in the ledger ("memory:compact"). Never throws.
 * `force` skips only the growth and gap conditions (a test, or the backfill's last step).
 */
export async function compactMemory(now: Date = new Date(), opts: { force?: boolean; dryRun?: boolean } = {}): Promise<CompactOutcome> {
	try {
		const start = compactionStart(now, Boolean(opts.force));
		if (!start.ok) return start;
		if (callsToday(now) >= MAX_RUNS_PER_DAY) return { ok: false, why: "the day's budget is spent" };
		if (state.compactFailed && Date.now() - state.compactFailed < FAIL_BACKOFF_MS) return { ok: false, why: "failed recently" };
		const groups = start.groups;
		if (!groups.length) {
			if (!opts.dryRun) compactionStamp(now);
			return { ok: true, merged: 0, removed: 0, texts: [] };
		}
		countCall(now);
		let text = "";
		try { text = await withFeature("memory:compact", "memory:compact", () => extractor(COMPACT_SYSTEM, compactPrompt(groups))); }
		catch (e) { state.compactFailed = Date.now(); return { ok: false, why: `the model failed: ${e instanceof Error ? e.message : String(e)}` }; }
		// Read again inside the store: the tail may have changed while the model was thinking; only facts still there are merged.
		return { ok: true, ...compactionApply(parseCompaction(text, groups), now, opts.dryRun) };
	} catch (e) {
		return { ok: false, why: `error: ${e instanceof Error ? e.message : String(e)}` };
	}
}

/** Called when a turn settles: reads the chat after it has been quiet. A timer only; no model is reached here. */
export function scheduleMemory(chatId: string, idleMs = IDLE_MS): void {
	if (process.env.NODE_ENV === "test") return;
	try {
		const old = state.timers.get(chatId);
		if (old) clearTimeout(old);
		const timer = setTimeout(() => { state.timers.delete(chatId); void extractChat(chatId); }, idleMs);
		timer.unref?.();
		state.timers.set(chatId, timer);
	} catch { /* memory is never worth breaking a turn */ }
}

/**
 * Chats that were never read (the timer died with a restart, or the app was closed): reads the newest few, at most
 * SWEEP_MAX_CALLS, at most once per SWEEP_EVERY_MS. Returns the chat ids it read.
 */
export async function sweepMemory(now: Date = new Date(), opts: { force?: boolean; maxCalls?: number } = {}): Promise<string[]> {
	if (!opts.force && Date.now() - state.lastSweep < SWEEP_EVERY_MS) return [];
	state.lastSweep = Date.now();
	const read: string[] = [];
	const quiet = now.getTime() - IDLE_MS;
	const waiting = stores.chatStore.listChats()
		.filter((c) => !c.planner && Date.parse(c.updatedAt) <= quiet && (historyEntry(c.id)?.upto ?? 0) < c.messageCount)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
		.slice(0, 20);
	let calls = 0;
	for (const c of waiting) {
		if (calls >= (opts.maxCalls ?? SWEEP_MAX_CALLS)) break;
		const before = callsToday(now);
		const r = await extractChat(c.id, now);
		if (callsToday(now) > before) calls++;
		if (r.ok) read.push(c.id);
		else if (/^the model failed/.test(r.why)) break; // a broken model setup is not tried on every chat
	}
	return read;
}

/** Test aid. */
export function resetMemoryState(): void {
	state.running.clear(); state.failed.clear(); state.lastSweep = 0;
	for (const t of state.timers.values()) clearTimeout(t);
	state.timers.clear();
}
