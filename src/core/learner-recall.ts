/**
 * The learner's memory in TIERS, so it scales to hundreds of chats without the prompt growing (pure parts).
 *
 *   1. CARD, always in the prompt: the learner's own notes (profile.md) plus the facts that kept coming up, one small
 *      block (about 250 tokens). Only what matters in every chat.
 *   2. RETRIEVED, per chat: every other fact and every chat digest sits in a store with no size worth worrying about;
 *      a new chat is shown only the few that fit IT (its course, its words, how recent), under a hard character cap.
 *      A lexical score, no model call: the same cheap machinery the context pack falls back on.
 *   3. DEEP RECALL, on demand: the same search over everything, behind mind_read({recall}) and mind_search.
 *   4. COMPACTION, not eviction: when the long tail grows, near-duplicate facts are merged into one (a model call,
 *      occasionally); nothing the learner wrote or imported is touched, and nothing is dropped for being old.
 */
import { contentWords, relatedNote } from "./memory.ts";
import { estimateTokens } from "./context-pack.ts";
import type { HistoryEntry } from "./learner-memory-extract.ts";

/** One remembered fact about the person. `source: "import"` facts (imported, the learner's) rank first and are never rewritten by a model. */
export interface Fact {
	id: string;
	text: string;
	/** When it was last said or seen (ISO). */
	at: string;
	source: "auto" | "import";
	/** The chat it came from, and the course folder that chat was in: what retrieval matches a new chat against. */
	chat?: string;
	folder?: string;
	/** In how many different chats it came up (reinforcement: what recurs is what matters). */
	seen: number;
	from?: string[];
	/** What sort of thing it says, and whether the learner SAID it or the work SHOWED it (a claim is not a proof). Older facts have neither. */
	kind?: FactKind;
	basis?: FactBasis;
}

export type FactKind = "knows-well" | "built" | "prefers" | "struggles" | "goal" | "life";
export type FactBasis = "said" | "shown";
export const FACT_KINDS: readonly FactKind[] = ["knows-well", "built", "prefers", "struggles", "goal", "life"];

export const CARD_MAX_TOKENS = 250;
/** The room the promoted facts have, on their own: the learner's notes no longer use it up (they did, so none was ever promoted). */
export const PROMOTED_MAX_TOKENS = 200;
/** A fact seen in this many chats (or imported) is part of the always-loaded card while there is room. */
export const CARD_MIN_SEEN = 2;
export const RETRIEVE_MAX_CHARS = 1100;
export const RETRIEVE_MAX_ITEMS = 8;
export const RECALL_MAX_CHARS = 3500;
export const RECALL_MAX_ITEMS = 16;
/** The newest earlier chats are always offered ("last time we ..."), relevant or not. */
const ALWAYS_RECENT = 2;
const ALWAYS_RECENT_DAYS = 45;
export const MAX_TAIL_FACTS = 1500;

const DAY = 86_400_000;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const days = (iso: string, now: Date) => Math.max(0, (now.getTime() - Date.parse(iso)) / DAY);

/** The words that stand for "this chat": its title and course, the learner's opening words and latest words. */
export function queryText(chat: { title?: string; folder?: string; messages?: readonly unknown[] } | undefined): string {
	if (!chat) return "";
	const said = (chat.messages ?? []).flatMap((m) => {
		const x = m as { role?: string; content?: unknown };
		if (x.role !== "user") return [];
		const t = typeof x.content === "string" ? x.content : Array.isArray(x.content) ? (x.content as { type?: string; text?: string }[]).map((p) => (p.type === "text" ? p.text ?? "" : "")).join(" ") : "";
		return t.trim() ? [oneLine(t)] : [];
	});
	const picked = said.length > 3 ? [said[0]!, said[1]!, said[said.length - 1]!] : said;
	return clip([chat.title ?? "", (chat.folder ?? "").replace(/[-_]+/g, " "), ...picked.map((t) => clip(t, 300))].join(" "), 900);
}

/** What can be recalled: a fact, or the digest of an earlier chat. */
export interface Item { key: string; kind: "fact" | "chat"; text: string; title?: string; at: string; folder?: string; seen: number; imported: boolean; words: Set<string>; basis?: FactBasis }

export function items(facts: readonly Fact[], entries: readonly HistoryEntry[], exceptChatId?: string): Item[] {
	return [
		...facts.map((f): Item => ({ key: f.id, kind: "fact", text: f.text, at: f.at, ...(f.folder ? { folder: f.folder } : {}), seen: f.seen, imported: f.source === "import", words: contentWords(f.text), ...(f.basis ? { basis: f.basis } : {}) })),
		...entries.filter((e) => e.digest && e.chatId !== exceptChatId).map((e): Item => ({
			key: e.chatId, kind: "chat", text: e.digest, title: e.title, at: e.at, ...(e.folder ? { folder: e.folder } : {}), seen: 1, imported: false, words: contentWords(`${e.title} ${e.digest} ${e.topics.join(" ")}`),
		})),
	];
}

interface Scored { item: Item; score: number; relevance: number }

/** Lexical relevance (rarer words count more), plus the same course, recency and reinforcement. No model. */
export function rank(query: { text: string; folder?: string }, all: readonly Item[], now: Date): Scored[] {
	const q = contentWords(query.text);
	const df = new Map<string, number>();
	for (const it of all) for (const w of it.words) df.set(w, (df.get(w) ?? 0) + 1);
	const idf = (w: string) => Math.log(1 + all.length / (1 + (df.get(w) ?? 0)));
	return all.map((item) => {
		let rel = 0;
		for (const w of item.words) if (q.has(w)) rel += idf(w);
		rel /= 1 + 0.08 * item.words.size;
		const sameCourse = query.folder && item.folder === query.folder ? 1.2 : 0;
		const recency = item.kind === "chat" ? Math.exp(-days(item.at, now) / 14) : 0.35 * Math.exp(-days(item.at, now) / 60);
		const score = rel + sameCourse * (rel > 0 || item.kind === "chat" ? 1 : 0.5) + recency + 0.15 * Math.min(item.seen - 1, 3) + (item.imported ? 0.4 : 0);
		return { item, score, relevance: rel + sameCourse };
	}).sort((a, b) => b.score - a.score);
}

/** "9 Nov": a remembered thing carries its date, so a newer thing can beat an older one. */
const dateOf = (iso: string, now: Date): string => (Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(now.getFullYear() !== new Date(iso).getFullYear() ? { year: "numeric" as const } : {}) }) : "earlier");
const when = (iso: string, now: Date): string => {
	const d = Math.floor(days(iso, now));
	if (!Number.isFinite(Date.parse(iso))) return "earlier";
	if (d <= 0) return "earlier today";
	if (d === 1) return "yesterday";
	if (d < 7) return `${d} days ago`;
	return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

/** What every rendering of earlier notes says first: they are a model's earlier writing, so they can be wrong and never outrank a source. */
export const NOTES_CAVEAT = "from earlier sessions, NOT this conversation (say \"last time you...\", never \"you said earlier\"); written by a model, so it may be wrong; the course files and StudyFlow win over it, and it is never your own words";

export const COURSE_NAME_RULE = "Name a course by its name (\"Mobile Robotics\"), never by a short code (\"MB\"). Never call the person \"the student\" or \"the learner\": write about what they did, or say \"you\" where the text speaks to them.";
export const codeGlossary = (rules: readonly { code: string; name: string }[] | undefined): string => (rules?.length ? `Course codes in this text and what they stand for: ${rules.map((r) => `${r.code} = ${r.name}`).join("; ")}. Write the name, not the code.` : "");

/** The claims rule (shared/14-claims.md) as it binds whatever WRITES a note: a later model reads the note as fact. */
export const NOTE_WRITER_RULE = "Write only what the transcript or its sources state. What a date or an amount stands for (a hand-in, an approval, a draft) is part of the fact: record it only when the transcript says it, otherwise write the date alone.";

const line = (it: Item, now: Date): string => {
	if (it.kind === "fact") return `- ${it.text} (${it.basis ? `${it.basis} ` : ""}${dateOf(it.at, now)}${it.seen > 1 ? `, ${it.seen} chats` : ""})`;
	return `- ${when(it.at, now)}, "${clip(it.title ?? "", 60)}": ${clip(it.text, 280)}`;
};

export interface RetrieveOptions { maxChars?: number; maxItems?: number; exceptChatId?: string; now: Date; folder?: string }

/**
 * The few things from the long tail that fit THIS chat: relevant to its words or course, the newest earlier chats,
 * the learner's imported facts first among equals. A hard cap in characters; empty when there is nothing.
 * `exclude` holds fact texts already in the card, so nothing is said twice.
 */
export function retrieveBlock(query: { text: string; folder?: string }, facts: readonly Fact[], entries: readonly HistoryEntry[], o: RetrieveOptions, exclude: readonly string[] = []): string {
	const maxChars = o.maxChars ?? RETRIEVE_MAX_CHARS;
	const skip = new Set(exclude);
	const all = items(facts.filter((f) => !skip.has(f.text)), entries, o.exceptChatId);
	if (!all.length) return "";
	const ranked = rank(query, all, o.now);
	const picked: Scored[] = [];
	const recent = all.filter((i) => i.kind === "chat" && days(i.at, o.now) <= ALWAYS_RECENT_DAYS).sort((a, b) => b.at.localeCompare(a.at)).slice(0, ALWAYS_RECENT);
	for (const it of recent) picked.push(ranked.find((r) => r.item === it)!);
	for (const r of ranked) {
		if (picked.length >= (o.maxItems ?? RETRIEVE_MAX_ITEMS)) break;
		if (picked.includes(r) || r.relevance <= 0.15) continue;
		picked.push(r);
	}
	const head = `# From earlier chats, picked for this one: what they said or showed, with dates (newer wins; said is not shown; use it naturally, \"last time we...\", never recite it as a list). Notes, ${NOTES_CAVEAT}`;
	const lines: string[] = [];
	let used = head.length;
	// Facts first (what they are like), then the chats, each in score order.
	for (const r of [...picked.filter((p) => p.item.kind === "fact"), ...picked.filter((p) => p.item.kind === "chat")]) {
		const l = line(r.item, o.now);
		if (used + l.length + 1 > maxChars) continue;
		lines.push(l);
		used += l.length + 1;
	}
	return lines.length ? [head, ...lines].join("\n") : "";
}

/** Deep recall: the best matches over everything remembered, for when the conversation goes back to something. */
export function recallText(query: string, facts: readonly Fact[], entries: readonly HistoryEntry[], now: Date, o: { maxChars?: number; maxItems?: number; exceptChatId?: string } = {}): string {
	const all = items(facts, entries, o.exceptChatId);
	const ranked = rank({ text: query }, all, now).filter((r) => r.relevance > 0.05).slice(0, o.maxItems ?? RECALL_MAX_ITEMS);
	const maxChars = o.maxChars ?? RECALL_MAX_CHARS;
	const lines: string[] = [];
	let used = 0;
	for (const r of ranked) {
		const l = line(r.item, now);
		if (used + l.length + 1 > maxChars) break;
		lines.push(l);
		used += l.length + 1;
	}
	return lines.join("\n");
}

/**
 * The facts that join the card: imported ones first, then those seen in several chats, while the card (the learner's
 * notes included) stays inside CARD_MAX_TOKENS. The learner's own notes are never cut; they only use up the room.
 * (11 Nov fix) The promoted facts have a room of their own, PROMOTED_MAX_TOKENS: charging the notes against the same
 * 250 tokens left none, so no fact was ever promoted.
 */
export function cardFacts(facts: readonly Fact[], room: number = PROMOTED_MAX_TOKENS): Fact[] {
	const out: Fact[] = [];
	const order = facts.filter((f) => f.source === "import" || f.seen >= CARD_MIN_SEEN)
		.sort((a, b) => Number(b.source === "import") - Number(a.source === "import") || b.seen - a.seen || b.at.localeCompare(a.at));
	for (const f of order) {
		const t = estimateTokens(`- ${f.text}\n`);
		if (t > room) continue;
		out.push(f);
		room -= t;
	}
	return out;
}

// ─── compaction ──────────────────────────────────────────────────────────────

export const COMPACT_MIN_FACTS = 30;
export const COMPACT_EVERY_NEW = 12;
export const COMPACT_MIN_GAP_MS = 12 * 3_600_000;
export const COMPACT_MAX_GROUPS = 6;
export const COMPACT_GROUP_MAX = 8;

/** Groups of AUTO facts about the same thing (two or more), biggest first. Imported facts are never in a group. */
export function compactionGroups(facts: readonly Fact[]): Fact[][] {
	const auto = facts.filter((f) => f.source === "auto");
	const parent = auto.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
	for (let i = 0; i < auto.length; i++) for (let j = i + 1; j < auto.length; j++) if (relatedNote(auto[i]!.text, auto[j]!.text)) parent[find(j)] = find(i);
	const by = new Map<number, Fact[]>();
	auto.forEach((f, i) => by.set(find(i), [...(by.get(find(i)) ?? []), f]));
	return [...by.values()].filter((g) => g.length >= 2).sort((a, b) => b.length - a.length).slice(0, COMPACT_MAX_GROUPS).map((g) => g.slice(0, COMPACT_GROUP_MAX));
}

export const COMPACT_SYSTEM = "You tidy the long-term memory of a study app's teacher about one student: you merge facts that say the same or overlapping things into one, losing nothing that matters. Plain words. Never add anything that is not in the facts.";

export function compactPrompt(groups: readonly (readonly Fact[])[]): string {
	return [
		"Each group below holds facts about the same person that overlap. For every group, decide whether they are really one fact (or one fact plus details) and write the single merged fact: one plain sentence of at most 30 words that keeps every detail that is in any of them, starting with the verb and with no pronoun or name for the person. A group whose facts are really different things stays as it is (leave it out of the answer).",
		"",
		...groups.map((g, i) => `GROUP ${i + 1}:\n${g.map((f, j) => `  ${j + 1}. ${f.text}`).join("\n")}`),
		"",
		'Answer with one JSON object and nothing else: {"merged":[{"group":1,"ids":[1,2],"text":"the merged fact"}]} where ids are the numbers of the facts of that group the merged text replaces (two or more).',
	].join("\n");
}

export interface Merge { replace: Fact[]; text: string }

/** The model's merges, checked against the groups they were asked about: unknown ids, single ids or reused facts are ignored. */
export function parseCompaction(text: string, groups: readonly (readonly Fact[])[]): Merge[] {
	const start = text.indexOf("{"), end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return [];
	let raw: { merged?: unknown };
	try { raw = JSON.parse(text.slice(start, end + 1)) as { merged?: unknown }; } catch { return []; }
	const used = new Set<string>();
	const out: Merge[] = [];
	for (const m of Array.isArray(raw.merged) ? raw.merged : []) {
		const o = m as { group?: unknown; ids?: unknown; text?: unknown };
		const g = typeof o.group === "number" ? groups[o.group - 1] : undefined;
		if (!g || !Array.isArray(o.ids) || typeof o.text !== "string") continue;
		const ids = [...new Set(o.ids.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= g.length))];
		const replace = ids.map((n) => g[n - 1]!).filter((f) => !used.has(f.id) && f.source === "auto");
		const merged = clip(oneLine(o.text.replace(/^[-*]\s*/, "").replace(/[*_`#]+/g, "")), 220);
		if (replace.length < 2 || merged.length < 8) continue;
		replace.forEach((f) => used.add(f.id));
		out.push({ replace, text: merged });
	}
	return out;
}

/** The merged fact: newest date, summed reinforcement (capped), the first course and chat, every chat it came from. */
export function mergedFact(m: Merge, id: string): Fact {
	const first = m.replace[0]!;
	const folder = m.replace.map((f) => f.folder).find(Boolean);
	const from = [...new Set(m.replace.flatMap((f) => [...(f.from ?? []), ...(f.chat ? [f.chat] : [])]))].slice(-5);
	return { id, text: m.text, at: m.replace.map((f) => f.at).sort().pop() ?? first.at, source: "auto", ...(first.chat ? { chat: first.chat } : {}), ...(folder ? { folder } : {}), seen: Math.min(9, m.replace.reduce((n, f) => n + f.seen, 0)), from };
}
