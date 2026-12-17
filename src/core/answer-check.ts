/**
 * A free check of a recall answer: which of the card's key ideas the answer names, in English or Swedish,
 * by the extractor's own keys (so "eigenvalues" names "eigenvalue", "polerna" names "pol"). It does not
 * judge whether the answer is right; it shows what is there and what is missing, before you grade yourself.
 * "Check with Claude" is the click for a real judgement.
 */
import { findConceptSpans } from "./concept-extract.ts";
import { guessLang, keysOf } from "./study-text.ts";

export function answerCoverage(answer: string, ideas: readonly { name: string; aliases?: readonly string[] }[]): { named: string[]; missing: string[] } {
	const text = answer.trim();
	if (!text || !ideas.length) return { named: [], missing: [] };
	const lang = guessLang(text);
	const keyToName = new Map<string, string>();
	for (const idea of ideas) {
		for (const form of [idea.name, ...(idea.aliases ?? [])]) {
			for (const l of ["en", "sv"] as const) for (const k of keysOf(form, l)) if (k && !keyToName.has(k)) keyToName.set(k, idea.name);
		}
	}
	const found = new Set(findConceptSpans(text, lang, keyToName).map((s) => s.name));
	// The other language's keys too: a Swedish answer about an English term, or the reverse.
	for (const s of findConceptSpans(text, lang === "sv" ? "en" : "sv", keyToName)) found.add(s.name);
	const named = ideas.map((i) => i.name).filter((n) => found.has(n));
	return { named, missing: ideas.map((i) => i.name).filter((n) => !found.has(n)) };
}
