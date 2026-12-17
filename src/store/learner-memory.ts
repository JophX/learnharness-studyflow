/**
 * The learner's memory, as the agents and the Profile page use it: notes (bullet lines of learner/profile.md, through
 * getProfile/saveProfile so the size limit is one) and preferences (learner/preferences.json, plus three existing app
 * settings). One place decides what a write does and what the student is told about it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { cleanNote, matchNote, sameNote, similarNote, notesToText, parseNotes } from "../core/memory.ts";
import { checkProfile } from "../core/profile.ts";
import {
	activePreferences, checkValue, describePreference, isReset, phrasePreference, SETTING_KEYS, TEACHING_KEYS, ymdLocal,
	type SettingKey, type StoredPreferences, type TeachingKey,
} from "../core/preferences.ts";
import { DICTATION_LANGUAGES } from "../core/dictation.ts";
import { getProfile, saveProfile } from "./learner.ts";
import { factId, promotedFacts, readFactBook, writeFactBook } from "./learner-facts.ts";
import { MAX_TAIL_FACTS } from "../core/learner-recall.ts";
import type { FactInput } from "../core/learner-memory-extract.ts";
import { readSettings, writeSettings } from "./settings.ts";

// ─── notes ───────────────────────────────────────────────────────────────────

export const memoryNotes = (): string[] => parseNotes(getProfile());

const emptyHint = "The memory is full. Forget or merge an older note first, then try again.";

/** Forget everything: an empty memory (the profile file exists, so it is not re-seeded). */
export function writeEmptyMemory(): void {
	fs.mkdirSync(path.join(PATHS.data, "learner"), { recursive: true });
	fs.writeFileSync(path.join(PATHS.data, "learner", "profile.md"), "\n");
}

function writeNotes(notes: string[]): { ok: true } | { ok: false; reason: string } {
	if (!notes.length) { writeEmptyMemory(); return { ok: true }; }
	const r = saveProfile(notesToText(notes));
	return r.ok ? { ok: true } : { ok: false, reason: r.reason.includes("limit") ? emptyHint : r.reason };
}

export type MemoryResult = { ok: true; message: string; note?: string } | { ok: false; reason: string };

export function rememberNote(text: string): MemoryResult {
	const note = cleanNote(text);
	if (!note) return { ok: false, reason: "There is nothing to remember in that." };
	const notes = memoryNotes();
	if (notes.some((n) => sameNote(n, note))) return { ok: true, message: "Already remembered.", note };
	const w = writeNotes([...notes, note]);
	return w.ok ? { ok: true, message: `Remembered: ${note}`, note } : w;
}

export function updateNote(match: string, text: string): MemoryResult {
	const note = cleanNote(text);
	if (!note) return { ok: false, reason: "Give the new wording of the note." };
	const notes = memoryNotes();
	const m = matchNote(notes, match);
	if (!m.ok) return m;
	const old = notes[m.index]!;
	notes[m.index] = note;
	const w = writeNotes(notes);
	return w.ok ? { ok: true, message: `Changed "${old}" to "${note}".`, note } : w;
}

export function forgetNote(match: string): MemoryResult {
	const notes = memoryNotes();
	const m = matchNote(notes, match);
	if (!m.ok) {
		// Not on the card: it may be something picked up from a chat.
		const book = readFactBook();
		const t = matchNote(book.facts.map((f) => f.text), match);
		if (!t.ok) return m;
		const [lost] = book.facts.splice(t.index, 1);
		writeFactBook(book);
		noteForgotten([lost!.text]);
		return { ok: true, message: `Forgot: ${lost!.text}`, note: lost!.text };
	}
	const [gone] = notes.splice(m.index, 1);
	const w = writeNotes(notes);
	if (w.ok) noteForgotten([gone!]);
	return w.ok ? { ok: true, message: `Forgot: ${gone}`, note: gone! } : w;
}

// ─── preferences ─────────────────────────────────────────────────────────────

const PREFS = () => path.join(PATHS.data, "learner", "preferences.json");

export function readPreferences(now: Date = new Date()): StoredPreferences {
	try { return activePreferences(JSON.parse(fs.readFileSync(PREFS(), "utf8")) as StoredPreferences, now); } catch { return {}; }
}

function writePreferences(p: StoredPreferences): void {
	fs.mkdirSync(path.dirname(PREFS()), { recursive: true });
	fs.writeFileSync(PREFS(), JSON.stringify(p, null, 1) + "\n");
}

/** Short phrases for the Profile page ("Short lessons", "No quizzes today"). */
export function preferencePhrases(now: Date = new Date()): { key: TeachingKey; text: string }[] {
	const p = readPreferences(now);
	return TEACHING_KEYS.flatMap((key) => (p[key] ? [{ key, text: phrasePreference(key, p[key]!) }] : []));
}

/** What every agent is told about the student's preferences; empty when there are none. */
export function preferencesBlock(now: Date = new Date()): string {
	const p = readPreferences(now);
	const lines = TEACHING_KEYS.flatMap((k) => (p[k] ? [`- ${describePreference(k, p[k]!)}`] : []));
	return lines.length ? `Their settings for how you work with them (they asked for these; follow them):\n${lines.join("\n")}` : "";
}

export function clearPreference(key: TeachingKey): void {
	const p = readPreferences(); delete p[key]; writePreferences(p);
}

export type SettingResult = { ok: true; message: string } | { ok: false; reason: string };

/** Change one setting for the student and say, in plain words, what changed. `today` makes a teaching preference last until midnight. */
export function changeSetting(key: string, value: string, opts: { today?: boolean; now?: Date; words?: string } = {}): SettingResult {
	const now = opts.now ?? new Date();
	if (!(SETTING_KEYS as readonly string[]).includes(key)) return { ok: false, reason: `No such setting. Settings: ${SETTING_KEYS.join(", ")}.` };
	const k = key as SettingKey;
	const reset = isReset(value);
	if ((TEACHING_KEYS as readonly string[]).includes(k)) {
		const t = k as TeachingKey;
		const p = readPreferences(now);
		if (reset) { delete p[t]; writePreferences(p); return { ok: true, message: `Back to the usual (${t.replace("_", " ")}).` }; }
		const c = checkValue(k, value);
		if (!c.ok) return c;
		p[t] = { value: c.value, ...(opts.today ? { until: ymdLocal(now) } : {}), ...(opts.words?.trim() ? { words: opts.words.trim().slice(0, 200) } : {}) };
		writePreferences(p);
		return { ok: true, message: `${phrasePreference(t, p[t]!)}${opts.today ? "" : ", from now on"}.` };
	}
	// An existing app setting: write the real settings record.
	const cur = readSettings() ?? { version: 1 };
	if (k === "theme") {
		const c = reset ? ({ ok: true, value: "dark" } as const) : checkValue(k, value);
		if (!c.ok) return c;
		writeSettings({ ...cur, appearance: { ...cur.appearance, mode: c.value as "dark" | "light" } });
		return { ok: true, message: `The app is now in ${c.value} mode.` };
	}
	if (k === "text_size") {
		const c = checkValue(k, reset ? "16" : value);
		if (!c.ok) return c;
		writeSettings({ ...cur, appearance: { ...cur.appearance, proseFontSize: Number(c.value) } });
		return { ok: true, message: `Reading text is now ${c.value} px.` };
	}
	const c = reset ? ({ ok: true, value: "en" } as const) : checkValue(k, value);
	if (!c.ok) return c;
	writeSettings({ ...cur, dictation: { ...cur.dictation, language: c.value as never } });
	return { ok: true, message: `Voice input now listens for ${DICTATION_LANGUAGES.find((d) => d.code === c.value)?.label ?? c.value}.` };
}

// ─── facts written from conversations, and facts imported ────────────────────

/**
 * Two stores (src/core/learner-recall.ts has the design): the CARD is the learner's notes (learner/profile.md, always in
 * the prompt, size-limited) and the TAIL is every other fact (learner/facts.json, retrieved per chat). What the extractor
 * writes goes to the tail; imported facts go to the card while it has room, else to the tail, ranked first.
 */
export type NoteSource = "auto" | "import";
const META = () => path.join(PATHS.data, "learner", "memory-meta.json");
const MAX_FORGOTTEN = 100;
function readForgotten(): string[] {
	try {
		const m = JSON.parse(fs.readFileSync(META(), "utf8")) as { forgotten?: unknown };
		return Array.isArray(m.forgotten) ? m.forgotten.filter((x): x is string => typeof x === "string") : [];
	} catch { return []; }
}

/** The learner removed these notes (the Profile page, or "forget that"): a later conversation never writes them back. */
export function noteForgotten(removed: readonly string[]): void {
	const kept = removed.map((r) => r.trim()).filter(Boolean);
	if (!kept.length) return;
	const forgotten = [...readForgotten().filter((x) => !kept.some((r) => sameNote(r, x))), ...kept].slice(-MAX_FORGOTTEN);
	fs.mkdirSync(path.dirname(META()), { recursive: true });
	fs.writeFileSync(META(), JSON.stringify({ forgotten }, null, 1) + "\n");
}

/** Notes in `before` that are not in `after`: what a page save removed. */
export const removedNotes = (before: readonly string[], after: readonly string[]): string[] => before.filter((b) => !after.some((a) => sameNote(a, b)));

export interface AddFactsResult { added: string[]; duplicates: string[]; evicted: string[]; full: string[] }

/**
 * Adds facts through one gate: cleaned, deduplicated against the card, the tail and what the learner removed (a repeat
 * from another chat strengthens the fact it repeats, which is how a fact earns a place in the card). The tail holds up to
 * MAX_TAIL_FACTS; beyond that the weakest, oldest auto fact makes room (compaction merges long before that).
 */
export function addFacts(facts: readonly (string | FactInput)[], opts: { source: NoteSource; chat?: string; folder?: string; now?: Date; /** Report what would happen; write nothing. */ dryRun?: boolean }): AddFactsResult {
	const out: AddFactsResult = { added: [], duplicates: [], evicted: [], full: [] };
	const at = (opts.now ?? new Date()).toISOString();
	const notes = memoryNotes();
	let cardChanged = false;
	const book = readFactBook();
	const tail = book.facts;
	let tailChanged = false;
	const forgotten = readForgotten();
	for (const input of facts) {
		const typed = typeof input === "string" ? undefined : input;
		const fact = cleanNote(typeof input === "string" ? input : input.text);
		if (!fact) continue;
		if (forgotten.some((x) => similarNote(x, fact)) || notes.some((n) => similarNote(n, fact)) || out.added.some((n) => similarNote(n, fact))) { out.duplicates.push(fact); continue; }
		const hit = tail.find((t) => similarNote(t.text, fact));
		if (hit) {
			out.duplicates.push(fact);
			if (opts.chat && opts.chat !== hit.chat && !(hit.from ?? []).includes(opts.chat)) { hit.seen += 1; hit.from = [...(hit.from ?? []), opts.chat].slice(-5); hit.at = at; if (typed?.basis === "shown") hit.basis = "shown"; tailChanged = true; }
			continue;
		}
		if (opts.source === "import" && checkProfile(notesToText([...notes, fact])).ok) { notes.push(fact); cardChanged = true; out.added.push(fact); continue; }
		tail.push({ id: factId(), text: fact, at, source: opts.source, seen: 1, ...(typed?.kind ? { kind: typed.kind } : {}), ...(typed?.basis ? { basis: typed.basis } : {}), ...(opts.chat ? { chat: opts.chat, from: [opts.chat] } : {}), ...(opts.folder ? { folder: opts.folder } : {}) });
		tailChanged = true;
		out.added.push(fact);
	}
	while (tail.length > MAX_TAIL_FACTS) {
		const weakest = tail.map((t, i) => ({ t, i })).filter((x) => x.t.source === "auto").sort((a, b) => a.t.seen - b.t.seen || a.t.at.localeCompare(b.t.at))[0];
		if (!weakest) break;
		tail.splice(weakest.i, 1);
		out.evicted.push(weakest.t.text);
	}
	if (opts.dryRun) return out;
	if (cardChanged) {
		const w = writeNotes(notes);
		if (!w.ok) return { added: [], duplicates: out.duplicates, evicted: [], full: [...out.full, ...out.added] };
	}
	if (tailChanged || out.evicted.length) writeFactBook({ ...book, facts: tail });
	return out;
}

/** The extractor's "this changed": rewrites one AUTO fact only (the card, the learner's and imported facts are never rewritten by a model). */
export function updateAutoNote(match: string, text: string): MemoryResult {
	const book = readFactBook();
	const m = matchNote(book.facts.map((f) => f.text), match);
	if (!m.ok) return { ok: false, reason: "That is not something picked up from a chat; a model does not rewrite it." };
	const old = book.facts[m.index]!;
	if (old.source !== "auto") return { ok: false, reason: "That fact is the learner's own; a model does not rewrite it." };
	const note = cleanNote(text);
	if (!note) return { ok: false, reason: "Give the new wording." };
	book.facts[m.index] = { ...old, text: note, at: new Date().toISOString() };
	writeFactBook(book);
	return { ok: true, message: `Changed "${old.text}" to "${note}".`, note };
}

/**
 * THE IMPORT PATH: facts someone already knows about the learner (known from long work with them) go in
 * through the same gate as every written fact, as the learner's own (never rewritten by the extractor, ranked first,
 * in the card while it has room). `scripts/import-learner-facts.ts` is the command-line front of this.
 */
export const importFacts = (facts: readonly string[], opts: { dryRun?: boolean; now?: Date } = {}): AddFactsResult => addFacts(facts, { source: "import", ...opts });

/** The card as it enters a prompt: the learner's notes plus the facts that earned a place (imported, or seen in several chats). */
export function coreNotes(): string {
	const notes = getProfile();
	const extra = promotedFacts(notes);
	return extra.length ? `${notes.trim()}\n${extra.map((f) => `- ${f.text}`).join("\n")}` : notes;
}
