/**
 * Which document a piece of StudyFlow work is about, from the two titles alone: "Övning 1: stabilitet
 * och stegsvar" is the exercise sheet "RT1101 Övning 1 - Stabilitet och stegsvar", "Read lecture notes 3:
 * estimation" is "MS1402 Lecture notes 3 - Estimation". No match is better than a wrong one: Study then
 * opens the course folder, as before.
 *
 * A numbered item is named by its number and the word before it ("övning 1", "notes 3", "set 2", or one
 * token such as "f3"); the document must carry every such name of the work. Work with no number must
 * have all its content words (two or more) in the document's title. A course code ("RT1101") counts as
 * neither. Among several, the one sharing more words and adding fewer wins; an exact tie is no match.
 */
import { isStopword, tokens } from "./study-text.ts";

export interface TitledDoc { id: string; title: string }

const COURSE_CODE = /^[a-zåäö]{2,4}\d{3,4}[a-z]?$/i;

function names(title: string): { ids: Set<string>; words: Set<string> } {
	const toks = tokens(title).map((t) => t.word).filter((w) => !COURSE_CODE.test(w));
	const ids = new Set<string>();
	const words = new Set<string>();
	toks.forEach((w, i) => {
		if (/^\d+$/.test(w)) ids.add(i > 0 && !/\d/.test(toks[i - 1]!) ? `${toks[i - 1]} ${w}` : w);
		else if (/\d/.test(w)) ids.add(w);
		else if (w.length >= 3 && !isStopword(w)) words.add(w);
	});
	return { ids, words };
}

export function matchWorkDoc(workTitle: string, docs: readonly TitledDoc[]): TitledDoc | undefined {
	const work = names(workTitle);
	if (!work.ids.size && work.words.size < 2) return undefined;
	let best: TitledDoc | undefined;
	let bestScore = 0;
	let tie = false;
	for (const d of docs) {
		const doc = names(d.title);
		if (work.ids.size) {
			if (![...work.ids].every((id) => doc.ids.has(id))) continue;
		} else if (![...work.words].every((w) => doc.words.has(w))) continue;
		// More of the work's words, then fewer words the work does not have ("Övning 1" over "Lösningar övning 1").
		const shared = [...work.words].filter((w) => doc.words.has(w)).length;
		const score = shared + 10 * work.ids.size - 0.01 * (doc.words.size - shared);
		if (score > bestScore) { best = d; bestScore = score; tie = false; }
		else if (score === bestScore) tie = true;
	}
	return tie ? undefined : best;
}
