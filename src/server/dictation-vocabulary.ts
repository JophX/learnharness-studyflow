/**
 * The words a student is likely to dictate: the library's own concept names, per language, most used
 * first, from one folder when the page knows it. Local Whisper gets them as its initial prompt, which
 * is how Whisper is told the vocabulary of a domain (Radford et al. 2022, the "prompt" of previous
 * text). Measured 5 Nov on the fake semester (Piper speaking 30 English sentences, Whisper small
 * hearing): 1.3% -> 0.8% word errors with these 40 terms, course sentences 1.7% -> 1.0%. Swedish
 * goes to KBLab's Swedish model instead, which does better without them (scripts/voice_server.py).
 */
import { libraryConcepts, listDocs } from "../store/library.ts";

export type DictationVocabulary = Partial<Record<"en" | "sv", string[]>>;

const MAX_TERMS = 40;
const MAX_CHARS = 600; // Whisper's prompt is at most 223 tokens; stay well under it

/** The page's folder, or the folder of the document it shows; the whole library otherwise. */
export function dictationVocabulary(where: { folder?: string | null; doc?: string | null } = {}): DictationVocabulary {
	const docs = listDocs();
	if (!docs.length) return {};
	const folder = where.folder || (where.doc ? docs.find((d) => d.id === where.doc)?.folder : null);
	const docLang = new Map(docs.map((d) => [d.id, d.lang === "sv" ? "sv" : "en"] as const));
	const docFolder = new Map(docs.map((d) => [d.id, d.folder]));
	const inFolder = folder && docs.some((d) => d.folder === folder) ? folder : null;
	const counts: Record<"en" | "sv", Map<string, number>> = { en: new Map(), sv: new Map() };
	for (const c of libraryConcepts().concepts) {
		for (const o of c.occurrences) {
			if (inFolder && docFolder.get(o.doc) !== inFolder) continue;
			const lang = docLang.get(o.doc);
			if (!lang) continue;
			counts[lang].set(c.name, (counts[lang].get(c.name) ?? 0) + o.count);
		}
	}
	const out: DictationVocabulary = {};
	for (const lang of ["en", "sv"] as const) {
		const terms: string[] = [];
		let chars = 0;
		for (const [name] of [...counts[lang]].sort((a, b) => b[1] - a[1])) {
			if (terms.length >= MAX_TERMS || chars + name.length + 2 > MAX_CHARS) break;
			terms.push(name);
			chars += name.length + 2;
		}
		if (terms.length) out[lang] = terms;
	}
	return out;
}
