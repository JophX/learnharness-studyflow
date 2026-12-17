/**
 * The claims check (11 Nov 2026): every learner-visible message is checked against what the tutor could see BEFORE it is
 * shown or read aloud. Four live replays of the same three learner messages (10-11 Nov) showed that wording in the claims
 * rule (agent/prompts/shared/14-claims.md) leaks per sample: each tightening was followed by a new unsourced claim in
 * another reply ("pick a paper by Thursday" when the slides say approved by 13 Nov; "the planner reserved 15 hours ...
 * you don't need anywhere near that"), and the next reply took it back. So the rule stays, and code checks its output:
 * one cheap judge call per message returns minimal edits, code validates and applies them, no second round.
 *
 * This file is the pure part (no fs, no model): which parts of a message the learner sees, the sources the judge reads,
 * the prompt, the answer's parsing, and applying the edits. server/claims-check.ts makes the call and wires it into the
 * turn (pi/ui-stream.ts holds the visible words back until the check is done).
 */
import { SEND_TO_USER_TOOL } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { hashKey } from "./summaries.ts";
import { renderTranscript, visibleLines } from "./transcript-text.ts";

/** Why a clause was cut: a stated fact no source shows, a correction of something never said here, or a correction that opens the reply. */
export type ClaimsWhy = "unsourced" | "phantom-correction" | "opening-correction";
const WHYS: readonly ClaimsWhy[] = ["unsourced", "phantom-correction", "opening-correction"];

export interface ClaimsEdit {
	/** An exact, contiguous copy of a clause or sentence of the draft. */
	find: string;
	/** What stands there instead: the sourced part only, or "" to drop it. */
	replace: string;
	why: ClaimsWhy;
}

/** Caps that keep the judge's answer small and its edits minimal. */
export const MAX_EDITS = 6;
/** A replacement may name the source's own date instead of an invented weekday, never write a new passage. */
const REPLACE_SLACK = 40;
export const SOURCE_CONTEXT_CHARS = 24_000;
export const LOOKUP_CHARS = 14_000;
export const TRANSCRIPT_CHARS = 6_000;

type Block = { type?: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
type Msg = { role?: string; content?: unknown; toolName?: string; toolCallId?: string; isError?: boolean; customType?: string; stopReason?: string };
const blocksOf = (m: Msg): Block[] => (Array.isArray(m.content) ? (m.content as Block[]) : []);
const isQuestionTool = (name: string | undefined) => (QUESTION_TOOLS as readonly string[]).includes(name ?? "");

/** One learner-visible piece of an assistant message: a plain text block or a send_to_user message (content index `at`). */
export interface VisiblePart { at: number; kind: "text" | "send"; text: string }

/** Where the current reply starts: after the learner's last message or answered question (the view's turn boundary). */
function turnStart(before: readonly Msg[]): number {
	for (let i = before.length - 1; i >= 0; i--) {
		const m = before[i]!;
		if (m.role === "user" || (m.role === "toolResult" && isQuestionTool(m.toolName) && !m.isError)) return i + 1;
	}
	return 0;
}

/** Did this reply already deliver a send_to_user message (then a later tool-less text is the model's closing remark, shown as reasoning)? */
function deliveredBefore(before: readonly Msg[]): boolean {
	const held = new Set(before.filter((m) => m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && m.isError).map((m) => m.toolCallId));
	return before.slice(turnStart(before)).some((m) => m.role === "assistant" && blocksOf(m).some((b) => b.type === "toolCall" && b.name === SEND_TO_USER_TOOL && !held.has(b.id)));
}

/**
 * The parts of a finished assistant message the learner will see, by the view's rules (core/view.ts): plain text, and the
 * message of each send_to_user call. A failed or stopped generation shows its own banner, and a tool-less text after a
 * delivered send_to_user renders as reasoning: neither is checked.
 */
export function visibleParts(message: unknown, before: readonly unknown[]): VisiblePart[] {
	const m = message as Msg;
	if (m?.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") return [];
	const blocks = blocksOf(m);
	const closing = !blocks.some((b) => b.type === "toolCall") && deliveredBefore(before as Msg[]);
	const out: VisiblePart[] = [];
	blocks.forEach((b, at) => {
		if (b.type === "text" && !closing && b.text?.trim()) out.push({ at, kind: "text", text: b.text });
		else if (b.type === "toolCall" && b.name === SEND_TO_USER_TOOL && typeof b.arguments?.message === "string" && b.arguments.message.trim()) out.push({ at, kind: "send", text: b.arguments.message });
	});
	return out;
}

/** Is this message the first thing the learner reads in this reply (its opening sentence is the reply's opening)? */
export function opensReply(before: readonly unknown[]): boolean {
	const ms = before as Msg[];
	return !ms.slice(turnStart(ms)).some((m) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted" && visibleParts(m, []).length > 0);
}

/** The same message for the views while it streams: its learner-visible words left out until the check has run. */
export function withoutLearnerText<T>(message: T): T {
	const m = message as Msg;
	if (m?.role !== "assistant" || !Array.isArray(m.content)) return message;
	const content = (m.content as Block[]).filter((b) => b.type !== "text" && !(b.type === "toolCall" && b.name === SEND_TO_USER_TOOL));
	return content.length === (m.content as Block[]).length ? message : ({ ...m, content } as T);
}

// ─── The sources ──────────────────────────────────────────────────────────

export interface ClaimsSources {
	/** The per-turn context the tutor had (StudyFlow items, course facts, notes): its system prompt past the session mark. */
	context: string;
	/** What tools returned in this conversation (course-file lookups, calendar, StudyFlow reads), newest kept first. */
	lookups: string;
	/** What the learner saw and said, before this message. */
	transcript: string;
}

const textOf = (content: unknown): string =>
	typeof content === "string" ? content : Array.isArray(content) ? (content as Block[]).map((b) => (b?.type === "text" ? b.text ?? "" : "")).join("\n") : "";

/** Keeps the end of a long text (the newest), saying that the start was cut. */
const keepEnd = (s: string, max: number) => (s.length <= max ? s : `[... earlier part cut ...]\n${s.slice(s.length - max)}`);
const keepStart = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}\n[... rest cut ...]`);

/** The tool results and delivered job results the tutor read, oldest first, the newest kept when they are long. */
function lookupsOf(messages: readonly Msg[]): string {
	const out: string[] = [];
	for (const m of messages) {
		if (m.role === "toolResult" && m.toolName !== SEND_TO_USER_TOOL && !isQuestionTool(m.toolName) && !m.isError) {
			const t = textOf(m.content).trim();
			if (t) out.push(`[${m.toolName ?? "tool"}]\n${t}`);
		} else if (m.role === "custom" && !["plan-block", "compaction"].includes(m.customType ?? "")) {
			const t = textOf(m.content).trim();
			if (t) out.push(`[${m.customType ?? "note"}]\n${t}`);
		}
	}
	return keepEnd(out.join("\n\n"), LOOKUP_CHARS);
}

/** Everything the judge compares the draft with. `context` is the tutor's per-turn session context. */
export function claimsSources(before: readonly unknown[], context: string | undefined): ClaimsSources {
	const ms = before as Msg[];
	return {
		context: keepStart((context ?? "").trim(), SOURCE_CONTEXT_CHARS),
		lookups: lookupsOf(ms),
		transcript: renderTranscript(visibleLines(ms), TRANSCRIPT_CHARS),
	};
}

// ─── The judge ────────────────────────────────────────────────────────────

export const CLAIMS_SYSTEM = `You check one draft message from a study tutor before the learner reads or hears it. The learner is tired and often listens; a sentence that has to be taken back later costs them, so every fact the tutor states must rest on the SOURCES (what the tutor could see) or the CONVERSATION (what the learner saw and said).

Flag only these, and only when it is clear:
1. "unsourced": a clause that states as fact a date or weekday, what a date or deadline is for (hand-in, approval, draft, presentation), which step comes before which, an amount of hours or what hours stand for, or what the learner did, read, chose, knows or has left to do, when neither the SOURCES nor the CONVERSATION says it. A weekday or date that differs from the source counts ("by Thursday" when the source says 13 Nov). A verdict on a planner's hours ("you don't need anywhere near that") counts. What they know is supported only by a SOURCES line that says they hold it (held, solid, familiar, shown); a line that says "said, not shown" or "claim" supports only that they said it, so "you already know X" on it counts. The same fact in other words is supported ("Fri 13 Nov" = "Friday 13 November").
2. "phantom-correction": the draft corrects, takes back or refers to an earlier statement ("not Thursday as I said", "I called that a hand-in earlier", "last turn I got one thing wrong") that the TUTOR lines of the CONVERSATION do not contain.
3. "opening-correction": only when the draft opens the reply: its first sentence corrects or takes back an earlier statement.

Never flag: the subject matter being taught (concepts, examples, analogies, worked numbers), questions, suggestions and offers, or anything the sources or the conversation support.

For each flag give one minimal edit. "find" is an exact, contiguous copy from the draft, as short as possible (a clause, or the whole sentence). "replace" is what stands there instead: the same words without the unsupported part, or with only what the source says (its date instead of an invented weekday), or "" to drop the sentence. For a correction, drop the pointing-back clause and keep the right fact stated plainly. Never add a fact; never touch anything you did not flag.

Reply with ONE JSON object and nothing else: {"edits":[{"find":"...","replace":"...","why":"unsourced|phantom-correction|opening-correction"}]}. Nothing to flag: {"edits":[]}.`;

export interface ClaimsInput { draft: string; sources: ClaimsSources; opensReply: boolean }

export function claimsPrompt(i: ClaimsInput): string {
	return [
		`SOURCES: the tutor's context this turn\n${i.sources.context || "(none)"}`,
		`SOURCES: what tools returned in this conversation\n${i.sources.lookups || "(none)"}`,
		`CONVERSATION so far (what the learner saw and said)\n${i.sources.transcript || "(this is the start of the conversation)"}`,
		`DRAFT (${i.opensReply ? "it opens the reply: its first sentence is the first thing the learner hears" : "an earlier message of this reply came first"})\n${i.draft}`,
	].join("\n\n=====\n\n");
}

/** The cache key: the same draft against the same sources gets the same verdict. */
export function claimsKey(i: ClaimsInput): string {
	return hashKey([i.draft, i.opensReply, hashKey(i.sources)]);
}

/** The judge's answer as edits; null when it is not the asked-for JSON (then nothing is changed). */
export function parseClaimsEdits(raw: string): ClaimsEdit[] | null {
	const m = raw.match(/\{[\s\S]*\}/);
	if (!m) return null;
	let o: unknown;
	try { o = JSON.parse(m[0]); } catch { return null; }
	const edits = (o as { edits?: unknown })?.edits;
	if (!Array.isArray(edits)) return null;
	const out: ClaimsEdit[] = [];
	for (const e of edits) {
		const r = e as { find?: unknown; replace?: unknown; why?: unknown };
		if (typeof r?.find !== "string" || !r.find.trim()) continue;
		const why = WHYS.includes(r.why as ClaimsWhy) ? (r.why as ClaimsWhy) : "unsourced";
		out.push({ find: r.find, replace: typeof r.replace === "string" ? r.replace : "", why });
	}
	return out;
}

// ─── Applying the edits ───────────────────────────────────────────────────

const numbersIn = (s: string) => s.match(/\d+/g) ?? [];

/** Finds `needle` in `hay`: exactly, or with any run of whitespace matching any other. Returns [start, end) or null. */
function locate(hay: string, needle: string): [number, number] | null {
	const at = hay.indexOf(needle);
	if (at >= 0) return [at, at + needle.length];
	const parts = needle.trim().split(/\s+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	if (!parts.length) return null;
	const m = new RegExp(parts.join("\\s+")).exec(hay);
	return m ? [m.index, m.index + m[0].length] : null;
}

/** Is position `at` of `s` the start of a sentence (start of text or line, or after . ! ? and a space)? */
const sentenceStart = (s: string, at: number) => /(^|\n|[.!?]["')\]*_]*\s+)$/.test(s.slice(0, at));
const capital = (s: string) => s.replace(/^(\s*[*_"'(]*)(\p{Ll})/u, (_, lead: string, c: string) => `${lead}${c.toUpperCase()}`);

/**
 * Puts `replace` where [s, e) of `text` was, and mends only the seam: no doubled space, no space before punctuation, no
 * orphaned comma, a capital where a sentence now starts. The rest of the text (code, diagrams, indentation) is untouched.
 */
export function splice(text: string, s: number, e: number, replace: string): string {
	let left = text.slice(0, s);
	let right = text.slice(e);
	let mid = replace.trim();
	if (!mid) {
		if (sentenceStart(text, s)) {
			// A cut sentence: drop the space it leaves, and start what follows as a sentence.
			right = capital(right.replace(/^[ \t]+/, ""));
			if (!right || right.startsWith("\n")) left = left.replace(/[ \t]+$/, "");
		} else {
			// A cut clause: "Friday, which is the hand-in, and" -> "Friday, and"; "approved (I called it X)." -> "approved."
			left = left.replace(/[ \t]+$/, "");
			right = right.replace(/^[ \t]+/, "");
			if (/^[,;:]/.test(right) && /[,;:(]$/.test(left)) right = right.slice(1).replace(/^[ \t]+/, "");
			if (/^[.!?,;:)]/.test(right)) left = left.replace(/[,;:]$/, "");
			else if (right && left && !/[\s(]$/.test(left)) left += " ";
		}
		return (left + right).replace(/\n{3,}/g, "\n\n");
	}
	if (sentenceStart(text, s)) mid = capital(mid);
	if (/\s$/.test(text.slice(s, e)) && !/^\s/.test(right)) mid += " ";
	if (/^\s/.test(text.slice(s, e)) && !/\s$/.test(left)) mid = ` ${mid}`;
	return left + mid + right;
}

export interface Applied { texts: string[]; applied: ClaimsEdit[]; rejected: Array<{ edit: ClaimsEdit; reason: string }> }

/**
 * Applies the judge's edits to the visible texts of one message. Code, not the judge, decides what is safe: an edit whose
 * `find` is not in a text, whose replacement is a new passage, or which brings in a number that is in neither the cut
 * clause nor the sources, is skipped. A text that would be left with nothing keeps its draft (the learner is never shown
 * an empty message).
 */
export function applyClaimsEdits(texts: readonly string[], edits: readonly ClaimsEdit[], sourceText: string): Applied {
	const out = [...texts];
	const applied: ClaimsEdit[] = [];
	const rejected: Applied["rejected"] = [];
	const known = new Set(numbersIn(sourceText));
	for (const edit of edits.slice(0, MAX_EDITS)) {
		if (edit.replace.length > edit.find.length + REPLACE_SLACK) { rejected.push({ edit, reason: "replacement longer than a minimal edit" }); continue; }
		const findNums = new Set(numbersIn(edit.find));
		const fresh = numbersIn(edit.replace).find((n) => !findNums.has(n) && !known.has(n));
		if (fresh) { rejected.push({ edit, reason: `replacement brings in ${fresh}, which no source has` }); continue; }
		const i = out.findIndex((t) => locate(t, edit.find) !== null);
		if (i < 0) { rejected.push({ edit, reason: "not found in the draft" }); continue; }
		const [s, e] = locate(out[i]!, edit.find)!;
		out[i] = splice(out[i]!, s, e, edit.replace);
		applied.push(edit);
	}
	const texts2 = out.map((t, i) => (t === texts[i] ? t : t.trim()));
	for (let i = 0; i < texts2.length; i++) {
		if (texts2[i] !== texts[i] && !/[\p{L}\p{N}]/u.test(texts2[i]!)) {
			texts2[i] = texts[i]!;
			for (const a of [...applied]) if (locate(texts[i]!, a.find)) { applied.splice(applied.indexOf(a), 1); rejected.push({ edit: a, reason: "would leave the message empty" }); }
		}
	}
	return { texts: texts2, applied, rejected };
}

/** Said to the model in the send_to_user result when the learner was shown a changed message, so it never builds on, or takes back, words they did not see. */
export function changedNote(applied: readonly ClaimsEdit[]): string {
	const cut = applied.map((a) => `"${a.find.trim()}"${a.replace.trim() ? ` became "${a.replace.trim()}"` : " was left out"}`).join("; ");
	return `Shown with a change, because no source supports it: ${cut}. The learner never saw the original words: do not repeat, mention or correct them.`;
}
