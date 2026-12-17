/**
 * Search the library: every section of every document, by meaning-preserving keys rather than letters.
 *
 * - Inflections match: "eigenvalues" finds "eigenvalue", "egenvärdena" finds "egenvärde" (the
 *   extractor's own keys: English singular, Swedish stem).
 * - The same idea under another name is searched too: "eigenvalue" also finds the Swedish pages on
 *   "egenvärde", through the concept map's same-as links, and says so on the hit.
 * - Ranking is BM25 (Robertson and Zaragoza 2009) over sections, with a bonus when the words of a
 *   phrase stand together in order.
 * - A question is not a phrase: words the library never uses ("squash" in "how does the sigmoid
 *   squash") are left out and said so, and when no section has all the words, the sections with the
 *   most of them are shown, each with the words it lacks (web search's "Missing: ...").
 */
import type { ConceptSummary } from "../core/contracts.ts";
import { isStopword, singularEn, stemSv, tokens } from "../core/study-text.ts";
import { docSections, libraryRevision, listDocs } from "../store/library.ts";
import { listFolders } from "../store/folders.ts";
import { conceptMap } from "./library.ts";
import { matchConceptNames } from "../core/concept-search.ts";
import { shownCourseName } from "../core/course-name.ts";

export interface SearchHit {
	doc: string;
	docTitle: string;
	folder: string;
	folderTitle: string;
	section: string;
	sectionTitle: string;
	page?: number;
	/** The sentence that matches best, and where the matched words are in it. */
	snippet: string;
	marks: [number, number][];
	score: number;
	/** Found through another name of the same idea ("egenvärde" for "eigenvalue"). */
	via?: string;
	/** The words to highlight in the reader. */
	words: string[];
	/** Query words this section lacks, when no section had them all. */
	missing?: string[];
}

export interface SearchResult {
	query: string;
	concepts: { name: string; state: ConceptSummary["state"]; folders: string[]; exact: boolean }[];
	hits: SearchHit[];
	/** Other names of the idea that were searched as well. */
	twins: string[];
	/** Query words no document uses, left out of the search. */
	unknown?: string[];
}

interface IndexedSection {
	doc: string;
	section: string;
	title: string;
	page?: number;
	text: string;
	/** Per token: its keys and where it is. */
	toks: { keys: string[]; start: number; end: number; word: string }[];
	tf: Map<string, number>;
	lang: string;
}

let index: { revision: number; sections: IndexedSection[]; df: Map<string, number>; avgLen: number } | null = null;

const keysOfWord = (word: string, lang: string): string[] => {
	const en = singularEn(word);
	if (lang !== "sv") return [en];
	const sv = stemSv(word);
	return sv === en ? [en] : [en, sv];
};

/** Markdown as plain text: heading marks, bold and italic markers, list bullets and link syntax go. Exported for the test. */
export function plainText(md: string): string {
	return md
		.replace(/^\s{0,3}#{1,6}\s+/gm, "")
		.replace(/^\s*[-*+]\s+/gm, "")
		.replace(/\*\*|__/g, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

function sectionsIndex() {
	const revision = libraryRevision();
	if (index && index.revision === revision) return index;
	const sections: IndexedSection[] = [];
	const df = new Map<string, number>();
	let total = 0;
	for (const d of listDocs()) {
		for (const raw of docSections(d.id)) {
			if (!raw.text) continue;
			// Snippets are read, not rendered: no Markdown markers ("## Vad menas…", "**marginell stabilitet**").
			const s = { ...raw, text: plainText(raw.text) };
			const toks = tokens(s.text).map((t) => ({ keys: keysOfWord(t.word, d.lang), start: t.start, end: t.end, word: t.word }));
			const tf = new Map<string, number>();
			for (const t of toks) for (const k of t.keys) tf.set(k, (tf.get(k) ?? 0) + 1);
			for (const k of tf.keys()) df.set(k, (df.get(k) ?? 0) + 1);
			total += toks.length;
			sections.push({ doc: d.id, section: s.id, title: s.title, ...(s.page !== undefined ? { page: s.page } : {}), text: s.text, toks, tf, lang: d.lang });
		}
	}
	index = { revision, sections, df, avgLen: sections.length ? total / sections.length : 1 };
	return index;
}

/** A query's words, each as the keys it may be found by (English singular or Swedish stem: the query's language is unknown). */
type QueryTerm = { word: string; keys: string[]; /** Swedish stem: only a Swedish section is read through it ("pointer" is not "points" in English notes). */ sv: string[] };
const termKeys = (t: QueryTerm): string[] => [...t.keys, ...t.sv];
function queryTerms(phrase: string): QueryTerm[] {
	const all = tokens(phrase).map((t) => t.word);
	const content = all.filter((w) => !isStopword(w, "any") && w.length > 1);
	return (content.length ? content : all).map((word) => {
		const keys = [...new Set([singularEn(word), word])];
		return { word, keys, sv: [stemSv(word)].filter((k) => !keys.includes(k)) };
	});
}

const K1 = 1.2;
const B = 0.75;

/** Snippet: the sentence with the most matched words, trimmed around them. */
function snippetOf(s: IndexedSection, matched: Set<number>): { snippet: string; marks: [number, number][] } {
	const sentences: { start: number; end: number }[] = [];
	// A stop ends a sentence only before a space or the end: "0.01", "e.g." and "2.5" stay whole.
	const re = /(?:[^.!?\n]|[.!?](?=[^\s.!?]))+[.!?]*/g;
	for (const m of s.text.matchAll(re)) if (m[0].trim()) sentences.push({ start: m.index!, end: m.index! + m[0].length });
	let best = sentences[0] ?? { start: 0, end: Math.min(s.text.length, 200) };
	let bestN = -1;
	for (const sen of sentences) {
		let n = 0;
		for (const i of matched) if (s.toks[i]!.start >= sen.start && s.toks[i]!.end <= sen.end) n++;
		if (n > bestN) { best = sen; bestN = n; }
	}
	let { start, end } = best;
	// Long sentences (a PDF page without stops): a window around the first match.
	if (end - start > 260) {
		const first = [...matched].map((i) => s.toks[i]!).filter((t) => t.start >= start && t.end <= end).sort((a, b) => a.start - b.start)[0];
		const centre = first ? first.start : start;
		start = Math.max(start, centre - 90);
		end = Math.min(end, start + 240);
	}
	const raw = s.text.slice(start, end);
	const lead = raw.length - raw.trimStart().length;
	const snippet = raw.trim().replace(/\s+/g, " ");
	// Marks against the collapsed snippet: recompute by walking the original slice.
	const marks: [number, number][] = [];
	const map: number[] = []; // original offset (from start+lead) -> snippet offset
	let out = 0;
	let prevSpace = false;
	const body = raw.slice(lead).trimEnd();
	for (let i = 0; i < body.length; i++) {
		const space = /\s/.test(body[i]!);
		if (space && prevSpace) { map.push(out); continue; }
		map.push(out);
		out++;
		prevSpace = space;
	}
	for (const i of matched) {
		const t = s.toks[i]!;
		const a = t.start - start - lead, b = t.end - start - lead;
		if (a < 0 || b > body.length) continue;
		marks.push([map[a]!, (map[b - 1] ?? map[a]!) + 1]);
	}
	marks.sort((x, y) => x[0] - y[0]);
	return { snippet: (start > best.start ? "…" : "") + snippet + (end < best.end ? "…" : ""), marks: start > best.start ? marks.map(([a, b]) => [a + 1, b + 1] as [number, number]) : marks };
}

/** Search every document section; at most `limit` hits, best first. */
type NamedConcept = { name: string; aliases?: string[]; docs?: unknown[] };
/** The concept the query names outright: its name, or a full alias in any case ("TLB" = translation lookaside buffer). */
export function findExactConcept<C extends NamedConcept>(all: readonly C[], lower: string, qKey: string): C | undefined {
	return all.find((c) => c.name === lower || c.name === qKey) ?? all.find((c) => c.aliases?.some((x) => x.toLowerCase() === lower));
}
/** Partial hits: every query word is in the name or an alias (matchConceptNames), most-documented first. Ranked below `exact`. */
export function relatedConcepts<C extends NamedConcept>(all: readonly C[], exact: C | undefined, qWords: readonly string[]): C[] {
	return all.filter((c) => c !== exact && qWords.every((w) => matchConceptNames(w, [c.name], c.aliases ?? []) || matchConceptNames(singularEn(w), [c.name], c.aliases ?? [])))
		.sort((a, b) => (b.docs?.length ?? 0) - (a.docs?.length ?? 0));
}

/** `opts.folder` keeps the hits to one folder's documents (a course's materials); the word statistics stay those of the whole library. */
export function searchLibrary(query: string, limit = 30, opts: { folder?: string } = {}): SearchResult {
	const q = query.trim().slice(0, 200);
	const empty: SearchResult = { query: q, concepts: [], hits: [], twins: [] };
	if (!q) return empty;
	const idx = sectionsIndex();
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const folderTitle = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));

	// The idea behind the query: a concept by name or alias, and its other names (same-as).
	const concepts = conceptMap();
	const lower = q.toLowerCase();
	const qKey = tokens(q).map((t) => singularEn(t.word)).join(" ");
	const exact = findExactConcept([...concepts.values()], lower, qKey);
	const twins = exact ? exact.links.filter((l) => l.role === "same-as").map((l) => l.other).filter((n) => n !== exact.name) : [];
	// A word the library never uses may be the start of one it does: "backprop" finds "backpropagation".
	const words: QueryTerm[] = queryTerms(q).map((t) => {
		if (t.word.length < 4 || termKeys(t).some((k) => idx.df.has(k))) return t;
		const longer = [...idx.df].filter(([k]) => !k.includes(" ") && termKeys(t).some((q0) => k.startsWith(q0)) && k.length > t.word.length).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k);
		return longer.length ? { word: longer[0]!, keys: [...t.keys, ...longer], sv: t.sv } : t;
	});
	// Words no section uses cannot be found; they are said, not required ("squash").
	const known = words.filter((t) => termKeys(t).some((k) => idx.df.has(k)));
	const unknown = words.filter((t) => !known.includes(t)).map((t) => t.word);
	if (known.length) words.splice(0, words.length, ...known);
	const qWords = words.map((w) => w.word);
	const related = relatedConcepts([...concepts.values()], exact, qWords).slice(0, exact ? 5 : 6);
	const conceptHits = [...(exact ? [exact] : []), ...related].map((c) => ({ name: c.name, state: c.state, folders: (c.folders ?? []).map((f) => folderTitle.get(f) ?? f), exact: c === exact }));

	const groups: { terms: QueryTerm[]; weight: number; via?: string }[] = [
		{ terms: words, weight: 1 },
		...twins.map((t) => ({ terms: queryTerms(t), weight: 0.8, via: t })),
	];
	const N = idx.sections.length || 1;
	const idfOf = (term: QueryTerm) => {
		// The word itself sets how rare the term is; its stem only when the word is not used at all.
		const own = Math.max(...term.keys.map((k) => idx.df.get(k) ?? 0));
		const df = own || Math.max(...term.sv.map((k) => idx.df.get(k) ?? 0));
		return Math.log(1 + (N - df + 0.5) / (df + 0.5));
	};
	// Another name of the same idea weighs what the asked name weighs: "egenvärde" is rarer than "eigenvalue"
	// in this library, but that must not rank the Swedish pages above the English ones.
	const askedIdf = words.reduce((n, t) => n + idfOf(t), 0) / Math.max(1, words.length);
	const scored: (SearchHit & { full: boolean; covered: number })[] = [];
	for (const s of idx.sections) {
		if (opts.folder && docs.get(s.doc)?.folder !== opts.folder) continue;
		let best: { score: number; matched: Set<number>; via?: string; words: string[]; full: boolean; covered: number; missing: string[] } | null = null;
		for (const g of groups) {
			let score = 0;
			let covered = 0;
			const missing: string[] = [];
			const matched = new Set<number>();
			const len = s.toks.length;
			for (const term of g.terms) {
				const own = Math.max(...term.keys.map((k) => s.tf.get(k) ?? 0));
				const stemmed = s.lang === "sv" ? Math.max(0, ...term.sv.map((k) => s.tf.get(k) ?? 0)) : 0;
				const tf = Math.max(own, stemmed);
				if (!tf) { missing.push(term.word); continue; }
				covered++;
				const idf = g.via ? askedIdf : idfOf(term);
				// The word itself outranks a word that only shares its stem.
				score += (own ? 1 : 0.6) * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * len) / idx.avgLen)));
				const usable = s.lang === "sv" ? termKeys(term) : term.keys;
				s.toks.forEach((t, i) => { if (t.keys.some((k) => usable.includes(k))) matched.add(i); });
			}
			// A phrase: every word needed (a lone extra word may be missing in a long query).
			const need = g.terms.length <= 2 ? g.terms.length : g.terms.length - 1;
			if (!covered) continue;
			const full = covered >= need;
			// The words together, in order: a strong signal for a term ("gradient descent").
			if (g.terms.length > 1) {
				let together = 0;
				for (let i = 0; i + g.terms.length <= s.toks.length; i++) {
					if (g.terms.every((term, j) => s.toks[i + j]!.keys.some((k) => (s.lang === "sv" ? termKeys(term) : term.keys).includes(k)))) together++;
				}
				score *= 1 + Math.min(3, together) * 0.5;
				if (!together) score *= 0.6;
			}
			// A section whose title carries the words is about them.
			const titleKeys = new Set(tokens(s.title).flatMap((t) => keysOfWord(t.word, docs.get(s.doc)?.lang ?? "en")));
			if (g.terms.every((t) => (s.lang === "sv" ? termKeys(t) : t.keys).some((k) => titleKeys.has(k)))) score *= 1.5;
			score *= g.weight;
			const better = !best || Number(full) > Number(best.full) || (full === best.full && (covered > best.covered || (covered === best.covered && score > best.score)));
			if (better) best = { score, matched, ...(g.via ? { via: g.via } : {}), words: g.terms.filter((t) => !missing.includes(t.word)).map((t) => t.word), full, covered, missing };
		}
		if (!best) continue;
		const d = docs.get(s.doc);
		if (!d) continue;
		const { snippet, marks } = snippetOf(s, best.matched);
		scored.push({
			doc: s.doc, docTitle: d.title, folder: d.folder, folderTitle: folderTitle.get(d.folder) ?? d.folder,
			section: s.section, sectionTitle: s.title, ...(s.page !== undefined ? { page: s.page } : {}),
			snippet, marks, score: Math.round(best.score * 100) / 100, ...(best.via ? { via: best.via } : {}), words: best.words,
			...(best.missing.length ? { missing: best.missing } : {}), full: best.full, covered: best.covered,
		});
	}
	// Sections with all the words; only when there are none, the ones with the most of them.
	const full = scored.filter((h) => h.full).sort((a, b) => b.score - a.score);
	const shown = full.length ? full : scored.sort((a, b) => b.covered - a.covered || b.score - a.score);
	const hits: SearchHit[] = shown.slice(0, limit).map(({ full: _f, covered: _c, missing, ...h }) => ({ ...h, ...(!full.length && missing ? { missing } : {}) }));
	return { query: q, concepts: conceptHits, hits, twins, ...(unknown.length ? { unknown } : {}) };
}
