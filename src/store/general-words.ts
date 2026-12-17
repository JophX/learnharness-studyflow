/**
 * How common a word is in everyday language, by the concept extractor's own keys (singular English,
 * Swedish stem), as a share of all words. Server-only: the data is ~230 KB and the browser never needs it.
 * See scripts/make-general-words.py for the source and why.
 */
import { keysOf, type StudyLang } from "../core/study-text.ts";
import type { GeneralFrequencies } from "../core/concept-extract.ts";
import { GENERAL_EN, GENERAL_SV } from "./general-words-data.ts";

function parse(data: string, lang: StudyLang): Map<string, number> {
	const out = new Map<string, number>();
	for (const line of data.split("\n")) {
		const [z, ...words] = line.split(" ");
		const p = 10 ** (Number(z) - 9);
		if (!Number.isFinite(p)) continue;
		for (const w of words) {
			const keys = keysOf(w, lang);
			const key = keys[keys.length - 1];
			// "function" and "functions" are one key: their shares add up.
			if (key) out.set(key, (out.get(key) ?? 0) + p);
		}
	}
	return out;
}

let cached: GeneralFrequencies | null = null;

export function generalFrequencies(): GeneralFrequencies {
	cached ??= { en: parse(GENERAL_EN, "en"), sv: parse(GENERAL_SV, "sv") };
	return cached;
}
