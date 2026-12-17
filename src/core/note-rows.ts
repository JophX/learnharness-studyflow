/**
 * What one mind_note may write into the learner ledger (docs/design/one-learner-model.md gap 3). The note is the tutor's reading of
 * the learner's words; only some of it is knowledge, and each part keeps its basis:
 *   - a concept the learner never mentioned gets nothing: leaving cameras out of an answer is not "answered cameras wrong";
 *   - after a question, a mentioned concept with a verdict (solid, shaky) is a judged answer: one row, at half weight;
 *   - a mentioned concept they say they know (kind known, no verdict) is a claim, never a grade;
 *   - with no question before it, everything mentioned is what they said: solid and known are claims, shaky a low claim.
 * Pure: the tool (agent/tools/mind.ts) writes what this returns.
 */
import { phraseKey } from "./study-text.ts";

const STOP = new Set(["a", "an", "the", "of", "and", "or", "to", "in", "on", "for", "with", "as", "is", "it", "by", "at", "from", "its"]);
const words = (s: string): string[] => phraseKey(s, "en").split(" ").filter((w) => w.length > 1 && !STOP.has(w));
/** One word stands for another: equal, or one starts with the other's stem (publish, published; train, training). */
const near = (a: string, b: string): boolean => {
	if (a === b) return true;
	if (a.length < 4 || b.length < 4) return false;
	const stem = (w: string) => w.slice(0, Math.max(4, w.length - 3));
	return a.startsWith(stem(b)) || b.startsWith(stem(a));
};

/** The learner's words name the concept: every content word of the name is in what they said, or they used its initials ("RL"). */
export function mentions(said: string, name: string): boolean {
	const s = words(said);
	const n = words(name);
	if (!n.length) return false;
	if (n.every((t) => s.some((w) => near(w, t)))) return true;
	const initials = n.length > 1 ? n.map((t) => t[0]).join("") : "";
	return initials.length > 1 && s.includes(initials);
}

/** Did the learner's latest input answer a question? A quiz, explain or ask answer, or a message after a turn that asked something. */
export function answeredQuestion(messages: readonly { role?: string; content?: unknown; toolName?: string }[] | undefined): boolean {
	const ms = messages ?? [];
	for (let i = ms.length - 1; i >= 0; i--) {
		const m = ms[i]!;
		if (m.role === "toolResult" && ["quiz", "explain", "ask"].includes(String(m.toolName))) return true;
		if (m.role !== "user") continue;
		for (let j = i - 1; j >= 0; j--) {
			const a = ms[j]!;
			if (a.role === "user") return false;
			if (a.role !== "assistant") continue;
			const blocks = Array.isArray(a.content) ? (a.content as { type?: string; text?: string; name?: string }[]) : typeof a.content === "string" ? [{ type: "text", text: a.content }] : [];
			if (blocks.some((b) => (b.type === "text" && /\?/.test(b.text ?? "")) || (b.type === "toolCall" && ["quiz", "explain", "ask", "probe_next"].includes(String(b.name))))) return true;
		}
		return false;
	}
	return false;
}

export type ClaimLevel = "recall" | "explain" | "apply";
export interface NoteRows {
	/** "I know this": claim rows (said). */
	claims: { name: string; level: ClaimLevel }[];
	/** Judged after a question: one row each (shown). */
	verdicts: { name: string; correct: boolean }[];
}

/** The rows a note gives. `verdicts`: the note's own solid and shaky per concept (store/concepts.ts noteVerdicts). */
export function noteRows(note: { kind: string; said: string; concepts: readonly string[] }, verdicts: ReadonlyMap<string, "solid" | "shaky" | undefined>, question: boolean): NoteRows {
	const out: NoteRows = { claims: [], verdicts: [] };
	if (note.kind === "feedback") return out;
	const names = [...new Set([...note.concepts, ...verdicts.keys()])].filter((n) => mentions(note.said, n));
	for (const name of names) {
		const held = verdicts.get(name);
		if (held && question) out.verdicts.push({ name, correct: held === "solid" });
		else if (held === "shaky") out.claims.push({ name, level: "recall" }); // "I'm unsure of it": heard of it
		else if (held === "solid" || note.kind === "known") out.claims.push({ name, level: "explain" });
	}
	return out;
}
