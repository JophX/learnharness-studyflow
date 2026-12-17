/**
 * Which open piece of StudyFlow work a learner means by their words ("the paper", "assignment 2", "the CG project").
 * Pure. A clear single best match is the answer; a tie or a weak match is a question for the learner, never a guess.
 */

export interface MatchableWork { taskId: string; course: string; title: string; kind?: string; dueAtMs?: number }
export type WorkMatch<T extends MatchableWork> =
	| { kind: "one"; item: T }
	| { kind: "ask"; candidates: T[] }
	| { kind: "none" };

const STOP = new Set(["the", "a", "an", "my", "our", "it", "its", "this", "that", "is", "are", "was", "were", "done", "finished", "finish", "handed", "hand", "in", "approved", "approval", "got", "have", "had", "i", "we", "to", "of", "for", "and", "with", "on", "at", "now", "just", "work", "task", "item", "submitted", "submit", "turned", "complete", "completed", "och", "att", "min", "mitt", "det", "den"]);

/** Lowercase words, accents kept, a trailing plural s dropped, stop words and one-letter words out. */
export function words(s: string): string[] {
	return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)).filter((w) => (w.length > 1 || /[0-9]/.test(w)) && !STOP.has(w));
}

export function matchWork<T extends MatchableWork>(what: string, items: readonly T[]): WorkMatch<T> {
	const want = new Set(words(what));
	if (!want.size || !items.length) return { kind: "none" };
	const scored = items.map((item) => {
		const have = new Set([...words(item.title), ...words(item.course), ...words(item.kind ?? "")]);
		let score = 0;
		for (const w of want) if (have.has(w)) score += /^\d+$/.test(w) ? 2 : 1; // "2" in "assignment 2" is what tells two assignments apart
		return { item, score };
	}).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || (a.item.dueAtMs ?? Infinity) - (b.item.dueAtMs ?? Infinity));
	if (!scored.length) return { kind: "none" };
	if (scored.length === 1 || scored[0]!.score > scored[1]!.score) return { kind: "one", item: scored[0]!.item };
	return { kind: "ask", candidates: scored.filter((x) => x.score === scored[0]!.score).slice(0, 4).map((x) => x.item) };
}
