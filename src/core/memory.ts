/**
 * The learner's memory: a short list of plain-language notes about the student (preferences, goals, what trips them up,
 * what works for them, life context they shared), kept as bullet lines in learner/profile.md. Like Claude Code's memory
 * files: readable, editable by the student, written sparingly by the agents. Pure: parse, edit, match.
 */
export const NOTE_MAX_CHARS = 280;

/** The notes of a memory text: one per bullet line, bullet mark stripped. A line without a mark counts as a note. */
export function parseNotes(text: string): string[] {
	return text.split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean);
}

export const notesToText = (notes: readonly string[]): string => notes.map((n) => `- ${n}`).join("\n");

/** One line, trimmed, capped. Empty when there is nothing to keep. */
export function cleanNote(raw: string): string {
	const one = raw.replace(/\s+/g, " ").replace(/^[-*]\s*/, "").trim();
	return one.length > NOTE_MAX_CHARS ? one.slice(0, NOTE_MAX_CHARS - 1).trimEnd() + "…" : one;
}

export const sameNote = (a: string, b: string): boolean => norm(a) === norm(b);

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export type NoteMatch = { ok: true; index: number } | { ok: false; reason: string };

/** The one note a phrase points at: the same text, else the only note containing it (or all its words). */
export function matchNote(notes: readonly string[], phrase: string): NoteMatch {
	const p = norm(phrase);
	if (!p) return { ok: false, reason: "Say which note, in a few of its words." };
	const exact = notes.findIndex((n) => norm(n) === p);
	if (exact >= 0) return { ok: true, index: exact };
	const words = p.split(" ").filter((w) => w.length > 2);
	let hits = notes.map((n, i) => ({ i, n: norm(n) })).filter(({ n }) => n.includes(p));
	if (!hits.length && words.length) hits = notes.map((n, i) => ({ i, n: norm(n) })).filter(({ n }) => words.every((w) => n.includes(w)));
	if (hits.length === 1) return { ok: true, index: hits[0]!.i };
	if (!hits.length) return { ok: false, reason: `No note matches "${phrase}". Notes now: ${notes.map((n) => `"${n}"`).join("; ") || "none"}.` };
	return { ok: false, reason: `More than one note matches "${phrase}": ${hits.map(({ i }) => `"${notes[i]}"`).join("; ")}. Use more of the wording of the one you mean.` };
}

const STOP = new Set(["the", "and", "that", "this", "with", "for", "from", "they", "their", "them", "are", "was", "has", "have", "his", "her", "its", "who", "but", "not", "also", "about", "into", "than", "then", "when", "will", "can", "learner", "student"]);
/** A crude stem, enough to see "working" and "work", "nights" and "night" as one word. */
const stem = (w: string) => (w.length > 5 && /(ing|ed)$/.test(w) ? w.replace(/(ing|ed)$/, "") : w.length > 3 ? w.replace(/(es|s)$/, "") : w);
export const contentWords = (s: string) => new Set(norm(s).split(" ").filter((w) => w.length > 2 && !STOP.has(w)).map(stem));

/**
 * The same fact in other words: one note's content words are (nearly) all inside the other's, or the two overlap
 * strongly. Exact match is `sameNote`; this catches "Plays Zero Hour" vs "Trains a bot for Zero Hour (the game)".
 */
export function similarNote(a: string, b: string): boolean {
	if (sameNote(a, b)) return true;
	const x = contentWords(a), y = contentWords(b);
	if (x.size < 2 || y.size < 2) return false;
	let shared = 0;
	for (const w of x) if (y.has(w)) shared++;
	const smaller = Math.min(x.size, y.size);
	const jaccard = shared / (x.size + y.size - shared);
	return shared >= 2 && (shared / smaller >= 0.8 || jaccard >= 0.6);
}

/** Looser than `similarNote`: two facts about the same thing, worth merging into one (compaction only; never used to drop). */
export function relatedNote(a: string, b: string): boolean {
	const x = contentWords(a), y = contentWords(b);
	if (x.size < 2 || y.size < 2) return false;
	let shared = 0;
	for (const w of x) if (y.has(w)) shared++;
	return shared >= 2 && shared / (x.size + y.size - shared) >= 0.34;
}
