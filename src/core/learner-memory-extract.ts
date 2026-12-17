/**
 * The learner's memory, written FROM conversations (pure parts; src/server/learner-memory.ts runs the model).
 *
 * Why this exists (10 Nov 2026, user feedback: "He has nothing about me... if I talk about something in a previous chat, does
 * it not mark that down?"): until now a durable note was written only when the teacher chose to call `memory`, and
 * across six chats it never did. Capture must not depend on the model remembering to. After a chat has been quiet, one
 * cheap call reads it and returns (a) a few short durable FACTS about the person and (b) a DIGEST of what the two of
 * them did in it. Facts go to the notes the learner can see and edit (learner/profile.md); the digest goes to a history
 * of earlier chats that every new chat is shown the newest of. Same shape as Claude's own memory: short durable facts,
 * an index of past conversations, only the relevant and recent put in front of the model.
 */

import { COURSE_NAME_RULE, FACT_KINDS, NOTE_WRITER_RULE, codeGlossary, type FactBasis, type FactKind } from "./learner-recall.ts";

export const FACT_MAX_CHARS = 200;
export const MAX_FACTS_PER_RUN = 5;
export const MAX_UPDATES_PER_RUN = 2;
export const DIGEST_MAX_CHARS = 420;
export const TOPIC_MAX = 6;
/** The transcript one call may read (the start, then the end); a long chat stays cheap. */
export const TRANSCRIPT_MAX_CHARS = 9000;
/** At most this many model calls per chat, ever, and per local day over all chats (the budget the user can read in the ledger). */
export const MAX_RUNS_PER_CHAT = 8;
export const MAX_RUNS_PER_DAY = 40;
/** What a new chat is shown of its earlier chats: how many, how old, how long. */
export const RECENT_MAX_ENTRIES = 6;
export const RECENT_MAX_AGE_DAYS = 45;
export const RECENT_BLOCK_MAX_CHARS = 1900;

export interface HistoryEntry {
	chatId: string;
	/** When the chat last changed (ISO). */
	at: string;
	title: string;
	/** "companion" | "teach" | "practice" */
	kind: string;
	folder?: string;
	/** What was discussed, asked, found hard or clicked, in a sentence or two. */
	digest: string;
	topics: string[];
	/** How many messages of the chat have been read so far (the next call reads only what came after). */
	upto: number;
	/** Model calls spent on this chat. */
	runs: number;
}

/** A fact as the extractor gives it: the sentence, what sort it is, and whether they SAID it or the work SHOWED it. */
export interface FactInput { text: string; kind?: FactKind; basis?: FactBasis }

export interface Extraction {
	facts: string[];
	/** The same facts with their kind and basis (absent when the model gave plain sentences). */
	typed: FactInput[];
	updates: { old: string; text: string }[];
	digest: string;
	topics: string[];
}

export const EXTRACT_SYSTEM = "You keep the long-term memory of a study app's teacher about one person. You read a conversation and write down what the teacher should still know about this person in a later chat. Plain words. Only what they said or clearly showed: never guess, never flatter, never invent. " + NOTE_WRITER_RULE + " " + COURSE_NAME_RULE;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The conversation as the extractor reads it: learner words in full (to a cap), the teacher's replies shortened, tool noise gone. */
export function compactTranscript(markdown: string, max = TRANSCRIPT_MAX_CHARS): string {
	const blocks = markdown.split(/\n?### /).map((b) => b.trim()).filter(Boolean).flatMap((b) => {
		const nl = b.indexOf("\n");
		const who = (nl < 0 ? b : b.slice(0, nl)).trim();
		const body = oneLine(nl < 0 ? "" : b.slice(nl + 1));
		if (!body || who === "Tool") return [];
		return who === "Learner" ? [`LEARNER: ${clip(body, 1500)}`] : [`TEACHER: ${clip(body, 450)}`];
	});
	const text = blocks.join("\n");
	return text.length <= max ? text : `${text.slice(0, Math.floor(max * 0.2))}\n[...]\n${text.slice(-Math.floor(max * 0.8))}`;
}

export function extractPrompt(o: { codes?: readonly { code: string; name: string }[]; transcript: string; notes: readonly string[]; before?: string; title: string; course?: string; kind: string; date: string }): string {
	return [
		`A ${o.kind === "companion" ? "planning and companion chat" : o.kind === "practice" ? "practice session" : "teaching session"}${o.course ? ` in ${o.course}` : ""}, ${o.date}. Its title: "${o.title}".`,
		codeGlossary(o.codes),
		"",
		"WHAT YOU ALREADY REMEMBER ABOUT THEM (do not repeat any of it):",
		o.notes.length ? o.notes.map((n) => `- ${n}`).join("\n") : "(nothing yet)",
		o.before ? `\nWHAT THIS CHAT HELD BEFORE THE PART BELOW:\n${o.before}` : "",
		"",
		"THE CONVERSATION (the learner's words are the evidence; the teacher's lines are only context):",
		o.transcript,
		"",
		"Answer with one JSON object and nothing else, with these keys:",
		`"facts": up to ${MAX_FACTS_PER_RUN} NEW durable facts about the person, each one plain sentence of at most 25 words, starting with the verb and with no pronoun or name for the person ("Trains a bot for Zero Hour"; never he/she). Durable means true next week and useful to a teacher: who they are, their life and people in it, studies and courses, projects, interests, goals, constraints and habits (when and how they work), how they like to learn and what they dislike, what they find hard in general, how they feel about a course or a way of teaching. Never: what was taught or answered in this chat, one-off logistics (a meeting at 13:00 today), what the teacher said, anything already remembered above, a guess. Empty list when there is nothing new. Each fact is {"text": the sentence, "kind": one of ${FACT_KINDS.join(" | ")}, "basis": "said" when they only told you, "shown" when the work in this chat showed it}; a plain sentence is also accepted.`,
		`"updates": up to ${MAX_UPDATES_PER_RUN} of {"old": a few words of a remembered note above, "text": its new wording} only when the learner said something that CHANGES or contradicts that note. Usually empty.`,
		`"digest": one or two sentences of at most ${DIGEST_MAX_CHARS} characters: what the two of them did in this chat, what the learner asked about or struggled with, what clicked, and where they stopped. Written so that a teacher opening a later chat knows "last time we ...". Include the whole chat so far, not only the last part.`,
		`"topics": up to ${TOPIC_MAX} short names of the subjects and courses this chat touched.`,
	].filter((x) => x !== "").join("\n");
}

const strings = (v: unknown, n: number, each: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => clip(oneLine(x.replace(/^[-*]\s*/, "").replace(/[*_`#]+/g, "")), each)).filter((x) => x.length >= 6).slice(0, n) : []);

/** The model's JSON (tolerant of a fence or a sentence around it), capped. null when it is not usable at all. */
export function parseExtraction(text: string): Extraction | null {
	const start = text.indexOf("{"), end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	let raw: Record<string, unknown>;
	try { raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>; } catch { return null; }
	const digest = typeof raw.digest === "string" ? clip(oneLine(raw.digest.replace(/[*_`#]+/g, "")), DIGEST_MAX_CHARS) : "";
	const updates = (Array.isArray(raw.updates) ? raw.updates : []).flatMap((u) => {
		const o = u as { old?: unknown; text?: unknown };
		return typeof o?.old === "string" && typeof o.text === "string" && o.old.trim() && o.text.trim() ? [{ old: clip(oneLine(o.old), 120), text: clip(oneLine(o.text), FACT_MAX_CHARS) }] : [];
	}).slice(0, MAX_UPDATES_PER_RUN);
	const typed: FactInput[] = (Array.isArray(raw.facts) ? raw.facts : []).flatMap((f): FactInput[] => {
		const o = typeof f === "string" ? { text: f } : (f as { text?: unknown; kind?: unknown; basis?: unknown });
		const [text] = strings([o.text], 1, FACT_MAX_CHARS);
		if (!text) return [];
		const kind = FACT_KINDS.find((k) => k === o.kind);
		const basis: FactBasis | undefined = o.basis === "shown" || o.basis === "said" ? o.basis : undefined;
		return [{ text, ...(kind ? { kind } : {}), ...(basis ? { basis } : {}) }];
	}).slice(0, MAX_FACTS_PER_RUN);
	const facts = typed.map((f) => f.text);
	if (!digest && !facts.length && !updates.length) return null;
	return { facts, typed, updates, digest, topics: strings(raw.topics, TOPIC_MAX, 40) };
}

const dayLabel = (iso: string, now: Date): string => {
	const t = Date.parse(iso);
	if (!Number.isFinite(t)) return "earlier";
	const days = Math.floor((now.getTime() - t) / 86_400_000);
	if (days <= 0) return "earlier today";
	if (days === 1) return "yesterday";
	if (days < 7) return `${days} days ago`;
	return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

/** Earlier chats, newest first, never the chat asking, only those with a digest and not older than the window. */
export function recentEntries(entries: readonly HistoryEntry[], now: Date, exceptChatId?: string): HistoryEntry[] {
	return entries
		.filter((e) => e.digest && e.chatId !== exceptChatId && Date.parse(e.at) >= now.getTime() - RECENT_MAX_AGE_DAYS * 86_400_000)
		.sort((a, b) => b.at.localeCompare(a.at))
		.slice(0, RECENT_MAX_ENTRIES);
}

/** What a new chat is shown of the earlier ones: dated lines, newest first, under a hard character cap. Empty when there are none. */
export function recentBlock(entries: readonly HistoryEntry[], now: Date, exceptChatId?: string, maxChars = RECENT_BLOCK_MAX_CHARS): string {
	const head = "# What you and they have done together lately (your memory of earlier chats, newest first; carry it into this chat naturally, \"last time we...\", never recite it as a list)";
	const lines: string[] = [];
	let used = head.length;
	for (const e of recentEntries(entries, now, exceptChatId)) {
		const line = `- ${dayLabel(e.at, now)}, "${clip(e.title, 70)}": ${clip(e.digest, 300)}`;
		if (used + line.length + 1 > maxChars) break;
		lines.push(line);
		used += line.length + 1;
	}
	return lines.length ? [head, ...lines].join("\n") : "";
}

/** True when a chat has anything of the learner's own to read: a learner message of some substance since `upto`. */
export function worthReading(messages: readonly unknown[], upto: number): boolean {
	return messages.slice(upto).some((m) => {
		const x = m as { role?: string; content?: unknown };
		// A lesson's answers come back as tool results ({kind, text}); they are the learner's own words too.
		if (x.role === "toolResult" && Array.isArray(x.content)) {
			return (x.content as { text?: string }[]).some((p) => {
				try { const r = JSON.parse(p.text ?? "") as { kind?: string; text?: string }; return Boolean(r.kind) && oneLine(r.text ?? "").length >= 12; } catch { return false; }
			});
		}
		if (x.role !== "user") return false;
		const text = typeof x.content === "string" ? x.content : Array.isArray(x.content) ? (x.content as { type?: string; text?: string }[]).map((p) => (p.type === "text" ? p.text ?? "" : "")).join(" ") : "";
		return oneLine(text).length >= 12;
	});
}
