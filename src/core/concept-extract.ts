/**
 * The free concept extractor: no model, runs on every upload, deterministic.
 *
 * 1. Candidates. RAKE-style (Rose et al. 2010): a document is cut at
 *    punctuation and stopwords, and the runs of content words left between
 *    the cuts are the candidate phrases (every 1-4 word piece of a run).
 * 2. Termhood. TF-IDF across the library, longer phrases weighted up, plus
 *    the signals a teacher leaves around a real term: a heading, bold, a
 *    definition sentence ("X is ...", "X är ..."), an acronym with its
 *    expansion, a gloss in brackets. A piece that almost never occurs
 *    outside a longer accepted phrase is dropped (the nestedness idea of
 *    C-value, Frantzi et al. 2000). A lone word that is ordinary in everyday
 *    language and used here at an ordinary rate ("function", "product") is a
 *    concept only when the text marks it: termhood against a general
 *    frequency list, the "weirdness" ratio of Ahmad, Gillam and Tostevin (1999).
 * 3. One concept per idea across documents: English plural folding, the
 *    Snowball Swedish inflection step, acronyms folded into their expansion.
 * 4. Links, all from the text:
 *    - prerequisite: RefD, the reference distance of Liang et al. (EMNLP 2015)
 *      over document sections, checked against reading order; and phrase
 *      containment ("covariance matrix" needs "matrix");
 *    - same-as: a gloss, "egenvärde (eigenvalue)";
 *    - contrast: "A vs B", "A compared to B", "A jämfört med B";
 *    - application: "A is used to/for B", "A används för B";
 *    - related: section co-occurrence, normalised PMI.
 */

import { isBoilerplate, isStopword, keysOf, singularEn, stemSv, tokens, type StudyLang, type Token } from "./study-text.ts";

export type LinkType = "prerequisite" | "same-as" | "contrast" | "application" | "part-of" | "related";

export interface ExtractSection {
	id: string;
	title: string;
	text: string;
}

export interface ExtractDoc {
	id: string;
	folder: string;
	/** The course's own name: a document naming its course is not a concept of it. */
	folderTitle?: string;
	lang: StudyLang;
	sections: readonly ExtractSection[];
	/** Terms a model named for this document ("Deepen with Claude"): kept when the text has them. */
	extraTerms?: readonly string[];
	/** Its title: a course's documents in title order ("F1", "F2", "Lecture 3") are its reading sequence. */
	title?: string;
}

export interface ConceptOccurrenceRaw {
	doc: string;
	section: string;
	count: number;
	snippet: string;
	defines: boolean;
}

export interface IndexedConcept {
	/** The concept's one name, in conceptName form: lowercase, singular. */
	name: string;
	/** Every key it is found by (see keysOf). */
	keys: string[];
	/** Other ways the documents write it: an acronym, a plural, a casing. */
	aliases: string[];
	/** Documents where it is a real term of that document, strongest first. */
	docs: { doc: string; score: number }[];
	occurrences: ConceptOccurrenceRaw[];
	/** Where it is defined first, in reading order. */
	defined?: { doc: string; section: string };
}

export interface TextLink {
	/** For prerequisite: a is needed first. For application: a is used for b. For part-of: a is part of b. */
	a: string;
	b: string;
	type: LinkType;
	strength: number;
	how: string;
	/** "statistical": inferred from where the two come up (RefD, co-occurrence), not stated by the text. */
	evidence?: "statistical";
}

/** How common each key is in everyday language (share of all words), per language; see src/store/general-words.ts. */
export interface GeneralFrequencies {
	en: ReadonlyMap<string, number>;
	sv: ReadonlyMap<string, number>;
}

/**
 * Weirdness below which a lone word reads as everyday vocabulary: its share of the library's words is
 * under this many times its share of everyday language. On the samples the everyday words ("function",
 * "product", "square", "entry", "växer") score 10-190 and the subject words ("transformation",
 * "regression", "matrix", "eigenvalue") 450 and up.
 */
export const GENERAL_WEIRDNESS = 300;

export interface LibraryConcepts {
	concepts: IndexedConcept[];
	links: TextLink[];
}

const MAX_N = 4;
/** A title that starts with its section number: "3.4 Pipelines", "1 Introduction". */
const SECTION_NUMBER = /^(?:\d+(?:\.\d+)+|\d+(?=\s+\p{Lu}))\s/u;
/** A lone word that is a part of at least this many distinct titles of one document is a subject word of it. */
const HEAD_PARTS = 3;
/** An unmarked term has to come up at least once per this many words of its document. */
const RARE_PER_WORDS = 10_000;
const SPLIT = /[.!?;:()[\]{}"“”‘’,•▪●■◦·…=+*/\\<>|#~^$%&@\n\r\t]|\s[-–—]\s|^\s*[-–—]\s/u;

/**
 * A heading as a title, or null when it is not one. PDF text turns page markers ("Page 8"), figure labels and
 * the first line of a paragraph into "headings" ("## sleep for N seconds (page 20)"); only a real title may
 * carry the heading signal. Cleans the furniture a title wears ("(page 13)", the dot leaders and page number of a
 * table-of-contents line) and refuses what reads as a sentence fragment: it starts in lower case, is long,
 * ends mid-sentence, or is mostly symbols. A number in front ("3.4 Pipelines") is a section number and stays.
 */
export function cleanHeading(raw: string): string | null {
	let h = raw.replace(/\*\*|__|`/g, "").replace(/\s*\(page\s+\d+\)\s*$/i, "").trim();
	// Table of contents: "6.2.1 Cache Analysis . . . . . 95" and "Cache Analysis ....... 95".
	h = h.replace(/(?:\s*\.){3,}\s*\d*\s*$/, "").replace(/\s*\(page\s+\d+\)\s*$/i, "").trim();
	if (!h || /^page\s+\d+$/i.test(h)) return null;
	const numbered = /^(?:\d+(?:\.\d+)+|\d+(?=\s+\p{Lu}))\s+/u.exec(h);
	const listItem = /^\d+[.)]\s+/.exec(h);
	const body = h.slice((numbered ?? listItem)?.[0].length ?? 0).trim();
	const words = body.split(/\s+/).filter(Boolean);
	if (!words.length || words.length > 9 || h.length > 90) return null;
	if (/^\p{Ll}/u.test(body)) return null;
	if ((body.match(/[\p{L}\s]/gu) ?? []).length < 0.7 * body.length) return null;
	if (/[,;:]$/.test(body) || /\.\s+\p{L}/u.test(body)) return null;
	if (words.length > 4 && /\.$/.test(body)) return null;
	if (/^(?:and|or|of|the|a|an|to|in|is|are|that|which|for|with|on|by|as|at|from|if|then|than|but)$/i.test(words[words.length - 1]!)) return null;
	if (/^chapter\s+\d+$/i.test(body) || /^(?:contents|table of contents|index)$/i.test(body)) return null;
	return h;
}

/** Lines of a section's text that are numbered titles ("1.3 Amdahl's Law", a table-of-contents entry), cleaned. */
export function numberedHeadings(text: string): string[] {
	const out: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const l = line.trim();
		if (l.length < 6 || l.length > 140 || !/^\d+(?:\.\d+)+\s+\S/.test(l)) continue;
		const h = cleanHeading(l);
		if (h) out.push(h);
	}
	return out;
}

/** A stopword chained to its neighbours by hyphens ("out-of-order", "state-of-the-art"): part of the word, not a gap between terms. */
function hyphenBound(src: string, t: Token, lang: StudyLang): boolean {
	if (t.word.length < 2 || !isStopword(t.word, lang === "sv" ? "any" : "en")) return false;
	const letter = (ch: string | undefined) => ch !== undefined && /\p{L}/u.test(ch);
	return (src[t.start - 1] === "-" && letter(src[t.start - 2])) || (src[t.end] === "-" && letter(src[t.end + 1]));
}

/** A token can be part of a term: real letters, not a stopword, not a lone symbol. */
function termWord(word: string, lang: StudyLang): boolean {
	if (word.length > 28) return false;
	if (/^\d+([.,]\d+)?$/.test(word)) return false;
	if (/\d/.test(word) && !/^l\d$/.test(word)) return false;
	if (word.length < 2) return false;
	return !isStopword(word, lang === "sv" ? "any" : "en");
}

interface Fragment {
	tokens: Token[];
	text: string;
}

/**
 * A document's step in its course: the series its title names and the number after it, past the course code
 * ("RT1101 F3 - ..." is F 3, "Lecture notes 2" is lecture 2, "Övning 1" is övning 1). Steps compare only within
 * one series: exercises are numbered on their own ("Övning 1" practises F3). Null for the course PM, a formula
 * sheet or your notes, which are references, not steps: in plain title order "Course PM" came first and
 * seemed to teach everything.
 */
export function courseStep(title: string | undefined): { series: string; n: number } | null {
	const m = /^\s*([\p{L}]+)[\p{L}\s-]*?\s*(\d+)\b/u.exec((title ?? "").replace(/^[A-ZÅÄÖ]{2,4}\d{3,4}\b/, ""));
	return m ? { series: m[1]!.toLocaleLowerCase(), n: Number(m[2]) } : null;
}

/**
 * Joins a line that continues in lower case on the next line; every offset stays the same. With `blank`,
 * also across one blank line, as PDF text often has it ("a weighted sum of its" / "" / "inputs, adds a
 * bias"): for the snippets a learner reads or hears. Not for the candidates: there it measured worse on
 * the fake semester (a real term lost, a clause fragment gained, prerequisite precision 64% -> 60%).
 */
export function unwrapLines(text: string, opts: { blank?: boolean } = {}): string {
	if (opts.blank) return text.replace(/(?<=[\p{L}\d,])[ \t]*\r?\n(?:[ \t]*\r?\n)?(?=[ \t]*\p{Ll})/gu, (m) => " ".repeat(m.length));
	return text.replace(/(?<=[\p{L}\d,])[ \t]*\r?\n(?=[ \t]*\p{Ll})/gu, (m) => " ".repeat(m.length));
}

function fragmentsOf(text: string): Fragment[] {
	const out: Fragment[] = [];
	let start = 0;
	const re = new RegExp(SPLIT.source, "gu");
	const push = (end: number) => {
		const part = text.slice(start, end);
		const toks = tokens(part).map((t) => ({ ...t, start: t.start + start, end: t.end + start }));
		if (toks.length) out.push({ tokens: toks, text: part });
	};
	for (const m of text.matchAll(re)) {
		push(m.index!);
		start = m.index! + m[0].length;
	}
	push(text.length);
	return out;
}

/**
 * Sentences with their offsets, for definitions, snippets, answers and the link patterns. A stop ends a
 * sentence only before a space or the end: "P(+) = 0.0545" and "2.5" stay whole (they read "P(+) = 0.").
 */
export function sentencesOf(text: string): { text: string; start: number }[] {
	const out: { text: string; start: number }[] = [];
	const re = /(?:[^.!?\n]|[.!?](?=[^\s.!?]))+(?:[.!?]+|\n+|$)/g;
	for (const m of text.matchAll(re)) {
		const t = m[0];
		if (t.trim()) out.push({ text: t, start: m.index! });
	}
	return out;
}

interface Candidate {
	key: string;
	keys: string[];
	n: number;
	tf: number;
	forms: Map<string, number>;
	heading: number;
	bold: number;
	defined: string | undefined;
	gloss: number;
	firstAt: number;
	/** Occurrences inside a formula ("ATA = [3 6; 6 14]"): letters of an equation, not a term. */
	math: number;
	/** Single-word occurrences followed by a variable, index or bracket ("sum x", "sum_i", "sum (w*x)"): used as an operator. */
	operator: number;
	/** Occurrences written in capitals ("ATA"); with no expansion anywhere, that is a symbol. */
	upper: number;
	/** A definition sentence names exactly this ("A basis is …"), not a phrase it opens ("A function T from Rn to Rm is …"). */
	definedExact: boolean;
	/** For a lone word: in how many distinct titles of the document it is a part ("cache" in "Direct-Mapped Caches", "Multi-Level Cache Hierarchies"). */
	headPart: number;
	/** Heading credits from numbered titles ("3.4 Pipelines", a table-of-contents line): a section the book is built from. */
	numbered: number;
	/** Where in its section the defining sentence starts: the snippet a learner reads (or hears) for it. */
	definedPos?: number;
}

/** What follows a word that is used as an operator: "sum x = 3", "sum_i", "sum (w*x)", "sum xy = 11". */
const OPERATOR_USE = /^(?:\s*[_^(]|\s+[A-Za-z]{1,2}(?:_|\^|\s*=))/;
/** A lone word that is an operator in at least this share of the library's uses is a symbol, not a term. Fake semester:
 *  "sum" 47%; the most operator-like real words ("matrix", "likelihood", "sigmoid") 14%, 11%, 9%. */
export const OPERATOR_SHARE = 1 / 3;
const MATH_CHAR = /[\d=+\-*/^()[\];|<>≤≥≈∑∫√λμσ·×]/u;
/** True when a span sits in an equation: next to "=", or among mostly digits and operators. */
function inFormula(text: string, start: number, end: number): boolean {
	const near = text.slice(Math.max(0, start - 3), Math.min(text.length, end + 3));
	if (/[=≈≤≥<>]/.test(near)) return true;
	const around = text.slice(Math.max(0, start - 14), start) + text.slice(end, end + 14);
	const visible = [...around].filter((ch) => !/\s/.test(ch));
	return visible.length >= 6 && visible.filter((ch) => MATH_CHAR.test(ch)).length / visible.length >= 0.45;
}

interface DocPass {
	doc: ExtractDoc;
	cands: Map<string, Candidate>;
	acronyms: Map<string, string>; // acronym key -> expansion key
	glosses: [string, string][]; // [local key, english key]
	/** Words in the document, for the share of the library's words a term takes. */
	words: number;
}

const canonicalKey = (phrase: string, lang: StudyLang) => {
	const keys = keysOf(phrase, lang);
	return keys[keys.length - 1]!;
};

/** The leading run of term words of a phrase, at most MAX_N, articles skipped. */
function leadRun(phrase: string, lang: StudyLang): string | undefined {
	const toks = tokens(phrase).map((t) => t.word).filter((w, i) => !(i === 0 && /^(an?|the|en|ett|den|det|this|that)$/.test(w)));
	const run: string[] = [];
	for (const w of toks) {
		if (!termWord(w, lang)) break;
		run.push(w);
		if (run.length === MAX_N) break;
	}
	return run.length ? run.join(" ") : undefined;
}

function tailRun(phrase: string, lang: StudyLang, max = 3): string[] {
	const toks = tokens(phrase).map((t) => t.word);
	const run: string[] = [];
	for (let i = toks.length - 1; i >= 0 && run.length < max; i--) {
		if (!termWord(toks[i]!, lang)) break;
		run.unshift(toks[i]!);
	}
	return run;
}

// "X is called Y" names Y, not X ("Two events are called disjoint" defines "disjoint"): "called" has its
// own pattern, which takes the word after it.
const DEF_EN = [
	/^\s*(?:an?|the)?\s*([\p{L}][\p{L}\s-]{1,60}?)\s+(?:is|are)\s+(?:defined as|an?|the|said to be)\b/iu,
	/\b(?:is|are)\s+called\s+(?:an?\s+|the\s+)?([\p{L}][\p{L}\s-]{1,50})/iu,
	/\bwe\s+call\s+(?:this|it|such\s+\p{L}+)\s+(?:an?\s+|the\s+)?([\p{L}][\p{L}\s-]{1,50})/iu,
	/\b(?:known|referred\s+to)\s+as\s+(?:an?\s+|the\s+)?([\p{L}][\p{L}\s-]{1,50})/iu,
	/^\s*(?:an?|the)?\s*([\p{L}][\p{L}\s-]{1,60}?)\s+(?:is|are)\s+defined\b/iu,
	/^\s*definition\b[^:]*:\s*(?:an?|the)?\s*([\p{L}][\p{L}\s-]{1,60})/iu,
	// "The rectified linear unit, or ReLU, is ...": the second name is defined too.
	/^\s*(?:an?|the)?\s*[\p{L}][\p{L}\s-]{1,60}?,\s+or\s+([\p{L}][\p{L}-]{1,30}),\s+(?:is|are)\b/iu,
];
const DEF_SV = [
	// "kallas" stays here: dropping it measured one real term lost ("linjärt system") and no junk gained.
	/^\s*(?:en|ett|den|det)?\s*([\p{L}][\p{L}\s-]{1,60}?)\s+(?:är|kallas)\s+(?:en|ett|den|det|för)?\b/iu,
	/\bkallas\s+(?:för\s+)?(?:en\s+|ett\s+)?([\p{L}][\p{L}\s-]{1,50})/iu,
	/^\s*(?:en|ett|den|det)?\s*([\p{L}][\p{L}\s-]{1,60}?)\s+definieras\s+som\b/iu,
	/^\s*definition\b[^:]*:\s*(?:en|ett)?\s*([\p{L}][\p{L}\s-]{1,60})/iu,
];

/** Everyday Swedish: about the 5,000 commonest words (Zipf 4 and up). */
const EVERYDAY_SV = 1e-5;
/** A phrase made only of clearly everyday words (Zipf 4.5 and up: "större problem", not "loss function"). */
const EVERYDAY_PHRASE = 10 ** -4.5;

function passDoc(doc: ExtractDoc, general?: GeneralFrequencies): DocPass {
	const cands = new Map<string, Candidate>();
	const acronyms = new Map<string, string>();
	const glosses: [string, string][] = [];
	const lang = doc.lang;
	let offset = 0;
	let words = 0;
	const headParts = new Map<string, number>();
	const add = (phrase: string, at: number, bump: Partial<Pick<Candidate, "heading" | "bold" | "gloss">> & { defined?: string; definedPos?: number; exact?: boolean; count?: boolean; math?: boolean; operator?: boolean; upper?: boolean } = {}) => {
		const keys = keysOf(phrase, lang);
		const key = keys[keys.length - 1]!;
		if (!key) return undefined;
		let c = cands.get(key);
		if (!c) {
c = { key, keys, n: key.split(" ").length, tf: 0, forms: new Map(), heading: 0, bold: 0, defined: undefined, gloss: 0, firstAt: at, math: 0, operator: 0, upper: 0, definedExact: false, headPart: 0, numbered: 0 };
			cands.set(key, c);
		}
		if (bump.count !== false) c.tf++;
		if (bump.math) c.math++;
		if (bump.operator) c.operator++;
		if (bump.upper) c.upper++;
		const form = phrase.toLowerCase().replace(/\s+/g, " ").trim();
		c.forms.set(form, (c.forms.get(form) ?? 0) + 1);
		c.heading += bump.heading ?? 0;
		c.bold += bump.bold ?? 0;
		c.gloss += bump.gloss ?? 0;
		if (bump.defined && !c.defined) {
			c.defined = bump.defined;
			if (bump.definedPos !== undefined) c.definedPos = bump.definedPos;
		}
		if (bump.exact) c.definedExact = true;
		c.firstAt = Math.min(c.firstAt, at);
		return c;
	};

	for (const section of doc.sections) {
		const text = section.text;
		words += tokens(text).length;
		// Candidates: every 1..MAX_N piece of every run of term words. A PDF line that wraps
		// mid-phrase ("called a square", line break, "matrix") is one line here (same length, so offsets hold).
		const flat = unwrapLines(text);
		for (const frag of fragmentsOf(flat)) {
			let run: Token[] = [];
			const flush = () => {
				for (let i = 0; i < run.length; i++) {
					for (let n = 1; n <= MAX_N && i + n <= run.length; n++) {
						const piece = run.slice(i, i + n);
						if (isBoilerplate(piece[0]!.word) || isBoilerplate(piece[piece.length - 1]!.word)) continue;
						if (n === 1 && piece[0]!.word.length < 3) continue;
						add(piece.map((t) => t.word).join(" "), offset + piece[0]!.start, {
							math: inFormula(text, piece[0]!.start, piece[piece.length - 1]!.end),
							operator: n === 1 && OPERATOR_USE.test(text.slice(piece[0]!.end, piece[0]!.end + 12)),
							upper: n === 1 && /^\p{Lu}{2,}$/u.test(text.slice(piece[0]!.start, piece[0]!.end)),
						});
					}
				}
				run = [];
			};
			for (const t of frag.tokens) {
				if (termWord(t.word, lang) || hyphenBound(flat, t, lang)) run.push(t);
				else flush();
			}
			flush();
		}
		// Headings: the section title, Markdown heading lines and numbered titles (a table of contents is
		// a list of them). Only real titles count; see cleanHeading.
		const headings = [section.title, ...[...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1]!), ...numberedHeadings(text)]
			.map(cleanHeading).filter((h): h is string => h !== null);
		for (const h of headings) {
			const parts = new Set<string>();
			// Only the whole run of term words gets the credit: "Square matrices" is about
			// square matrices, not about "square".
			for (const frag of fragmentsOf(h)) {
				let run: string[] = [];
				const credit = () => {
					// The whole run (its last MAX_N words), with boilerplate trimmed off the ends.
					let piece = run.slice(-MAX_N);
					while (piece.length && isBoilerplate(piece[0]!)) piece = piece.slice(1);
					while (piece.length && isBoilerplate(piece[piece.length - 1]!)) piece = piece.slice(0, -1);
					const c = piece.length ? cands.get(canonicalKey(piece.join(" "), lang)) : undefined;
					if (c) { c.heading++; if (SECTION_NUMBER.test(h)) c.numbered++; }
					for (const w of piece) parts.add(canonicalKey(w, lang));
					run = [];
				};
				for (const t of frag.tokens) {
					if (termWord(t.word, lang) || hyphenBound(h, t, lang)) run.push(t.word);
					else credit();
				}
				credit();
			}
			for (const k of parts) headParts.set(k, (headParts.get(k) ?? 0) + 1);
		}
		// Bold: **term** and __term__.
		for (const m of text.matchAll(/\*\*([^*\n]{2,60})\*\*|__([^_\n]{2,60})__/g)) {
			const inner = m[1] ?? m[2] ?? "";
			const run = leadRun(inner, lang);
			// One word cut out of a longer bold phrase ("**ordinary least squares**" stops at the stopword
			// "least") is not what was marked.
			const cut = run && !run.includes(" ") && tokens(inner).filter((t, i) => !(i === 0 && /^(an?|the|en|ett|den|det|this|that)$/.test(t.word))).length > 1;
			if (run && !cut) add(run, offset + m.index!, { bold: 1, count: false });
		}
		// Definitions, over wrapped lines joined as for the candidates ("is called a square" / "matrix" on the
		// next line names "square matrix", not "square").
		for (const s of sentencesOf(unwrapLines(text))) {
			for (const re of lang === "sv" ? [...DEF_SV, ...DEF_EN] : DEF_EN) {
				const m = s.text.replace(/\*\*|__/g, "").match(re);
				const run = m ? leadRun(m[1]!, lang) : undefined;
				if (!run) continue;
				// "The examiner is the course coordinator", "the curve is a probability": "the" points at one
				// particular thing, so the sentence names it but does not define a term exactly (an everyday word
				// stays out); "the identity matrix is ..." keeps its subject word, and "the likelihood function of
				// the sample is ..." still defines exactly. Swedish has the same rule for its definite form, below.
				const plain = s.text.replace(/\*\*|__/g, "");
				const theLed = (re === DEF_EN[0] || re === DEF_EN[4]) && /^\s*the\s/i.test(plain) && !/^\s+(?:of|for|on|in)\b/i.test(plain.slice(plain.toLowerCase().indexOf(run) + run.length));
				// "... is called (a) square": one word after "called" or "called a" is often a predicate adjective,
				// so not exact either: an everyday word stays out, a subject word ("disjoint", "an eigenvector")
				// still counts. "Is called the estimate" names a noun.
				const predicate = re === DEF_EN[1] && !run.includes(" ") && !/called\s+the\s/i.test(m![0]);
				// A one- or two-letter word is a symbol ("dz is the error signal"), as in the candidates above.
				if (!run.includes(" ") && run.length < 3) break;
				if (!isBoilerplate(run.split(" ")[0]!)) {
					// Exact: the defined subject is the run itself, or the run and its complement ("A basis of Rn is …");
					// not a run with something else after it ("A function T from Rn to Rm is …" defines a transformation).
					const subject = tokens(m![1]!).map((t) => t.word).filter((w, i) => !(i === 0 && /^(an?|the|en|ett|den|det|this|that)$/.test(w)));
					const after = subject.slice(run.split(" ").length);
					// Swedish opens sentences with "X är …" for any noun: only "kallas", "definieras som", "Definition:" define exactly.
					const exact = re !== DEF_SV[0] && !theLed && !predicate && subject.slice(0, run.split(" ").length).join(" ") === run && (after.length === 0 || /^(of|for|on|over|in|av|för|på|över|i)$/.test(after[0]!));
					add(run, offset + s.start, { defined: section.id, definedPos: s.start, count: false, exact });
					break;
				}
			}
		}
		// Brackets: an acronym after its expansion, or a gloss after a Swedish term.
		for (const m of text.matchAll(/([\p{L}][\p{L}\s-]{1,80}?)\s*\(([^()\n]{1,60})\)/gu)) {
			const inner = m[2]!.trim();
			const left = tailRun(m[1]!, lang, 5);
			if (!left.length) continue;
			const acr = inner.match(/^([A-ZÅÄÖ]{2,6})s?$/u);
			if (acr) {
				const letters = acr[1]!.toLowerCase();
				const tail = left.slice(-letters.length);
				if (tail.length === letters.length && tail.every((w, i) => w[0] === letters[i])) {
					const exp = add(tail.join(" "), offset + m.index!, { gloss: 1, count: false });
					if (exp) acronyms.set(letters, exp.key);
				}
				continue;
			}
			const innerRun = leadRun(inner, "en");
			// A gloss is a translation: no Swedish letters, and words this Swedish text does not use on their own.
			const swedishWord = (w: string) => (cands.get(stemSv(w))?.tf ?? 0) + (cands.get(singularEn(w))?.tf ?? 0) >= 3;
			// A Swedish word in the brackets ("A en kvadratisk matris (systemmatrisen)"): commoner in everyday
			// Swedish than English, or a Swedish definite ending on a stem this text uses.
			const swedishInBrackets = (w: string) =>
				(general?.sv.get(stemSv(w)) ?? 0) > (general?.en.get(singularEn(w)) ?? 0) ||
				(/(?:en|et|na)$/.test(w) && stemSv(w) !== w && (cands.get(stemSv(w))?.tf ?? 0) >= 1);
			const enWords = innerRun?.split(" ") ?? [];
			if (lang === "sv" && innerRun && !/[åäö]/i.test(inner) && enWords.length <= 3 && !enWords.some(swedishWord) && !enWords.some(swedishInBrackets)) {
				// The Swedish side is as long as the English one, less one when its last word is a long
				// compound ("egenfrekvensen" = natural frequency, but "stationärt fel" = steady state error);
				// never from a genitive ("systemets överföringsfunktion" is about the transfer function).
				const last = left[left.length - 1]!;
				const want = Math.max(1, Math.min(left.length, 3, enWords.length - (last.length >= 11 && enWords.length > 1 ? 1 : 0)));
				let localKey: string | undefined;
				for (let k = want; k >= 1; k--) {
					const words = left.slice(-k);
					if (k > 1 && /(?:ets|ens|ans)$/.test(words[0]!) && words[0]!.length > 4) continue;
					const phrase = words.join(" ");
					if (!cands.has(canonicalKey(phrase, lang))) continue;
					// An English action word ("clamping") names what the Swedish verb phrase does ("begränsa
					// integralen (clamping)"), not its noun; a Swedish action noun matches it ("dämpning", "linjärisering").
					if (k === 1 && enWords.length === 1 && /ing$/.test(enWords[0]!) && !/(?:ning|ing|ande|ende|else|tion)$/.test(words[0]!)) break;
					// One everyday Swedish word ("delen", "procent", "fel") is a remark, not the term being glossed.
					if (k === 1 && (general?.sv.get(stemSv(words[0]!)) ?? 0) >= EVERYDAY_SV) {
						// ... unless the word before makes it a term: "statisk förstärkning" (static gain).
						const two = left.slice(-2);
						if (two.length === 2 && !/(?:ets|ens|ans)$/.test(two[0]!) && cands.has(canonicalKey(two.join(" "), lang))) localKey = add(two.join(" "), offset + m.index!, { gloss: 1, count: false })?.key;
						break;
					}
					localKey = add(phrase, offset + m.index!, { gloss: 1, count: false })?.key;
					break;
				}
				// The English side only when there is a Swedish term to pair it with.
				const en = localKey ? add(innerRun, offset + m.index!, { gloss: 1, count: false }) : undefined;
				if (localKey && en && localKey !== en.key) glosses.push([localKey, en.keys[0]!]);
			}
		}
		offset += text.length + 1;
	}
	// The document's title names its topics ("Lecture 2 - Gradient descent and regularization"): each whole
	// run of term words in it counts as a heading, when the text uses it at least twice.
	for (const frag of fragmentsOf(doc.title ?? "")) {
		const run: string[] = [];
		const credit = () => {
			let piece = run.slice(-MAX_N);
			while (piece.length && isBoilerplate(piece[0]!)) piece = piece.slice(1);
			while (piece.length && isBoilerplate(piece[piece.length - 1]!)) piece = piece.slice(0, -1);
			const c = piece.length ? cands.get(canonicalKey(piece.join(" "), lang)) : undefined;
			if (c && c.tf >= 2) c.heading++;
			run.length = 0;
		};
		for (const t of frag.tokens) {
			if (termWord(t.word, lang)) run.push(t.word);
			else credit();
		}
		credit();
	}
	for (const c of cands.values()) if (c.n === 1) c.headPart = headParts.get(c.key) ?? 0;
	// Terms a model named: marked like a bold term, if the text uses them at all.
	for (const term of doc.extraTerms ?? []) {
		const c = cands.get(canonicalKey(term, lang));
		if (c && c.tf > 0) c.bold++;
	}
	return { doc, cands, acronyms, glosses, words };
}

/** The name to show: the singular when the text ever writes it ("eigenvalue"), else the form it uses ("least squares"). */
function displayName(c: Candidate, lang: StudyLang): string {
	const forms = [...c.forms.keys()];
	if (lang !== "sv" && forms.includes(c.keys[0]!)) return c.keys[0]!;
	if (lang === "sv") {
		// A form the text itself marks (bold, glossed, "X kallas ...") is a name as written: "egenfrekvens" ends in -ens like a
		// genitive of a definite form but is the base noun, and the heuristic cannot tell them apart.
		const marked = c.bold > 0 || c.gloss > 0 || c.definedExact;
		const rank = (f: string) => (marked ? Number(f.split(" ").some(svDefinite)) : svInflected(f));
		const best = forms.sort((a, b) => rank(a) - rank(b) || a.length - b.length || (c.forms.get(b) ?? 0) - (c.forms.get(a) ?? 0))[0] ?? c.key;
		return marked ? best : svUngenitive(best);
	}
	return forms.sort((a, b) => (c.forms.get(b) ?? 0) - (c.forms.get(a) ?? 0) || a.length - b.length)[0] ?? c.key;
}

/** Score the document's candidates and keep its real terms. */
/** A Swedish word in its definite form ("lösningen", "systemet", "polerna"), not "stabilitet" or "enhet". */
const svDefinite = (w: string) => /(?:[^i]en|na|[^ht]et)$/.test(w) && w.length > 4;
/** A Swedish genitive of a definite form ("studieresultatens", "systemets", "polernas"): never a term's name, the form without the s is. */
const svGenitive = (w: string) => w.endsWith("s") && svDefinite(w.slice(0, -1));
/** 0 for the base form, 1 for a definite form, 2 for a genitive: a term's name is its least inflected written form. */
const svInflected = (phrase: string) => Math.max(0, ...phrase.split(" ").map((w) => (svGenitive(w) ? 2 : svDefinite(w) ? 1 : 0)));
const svUngenitive = (phrase: string) => phrase.split(" ").map((w) => (svGenitive(w) ? w.slice(0, -1) : w)).join(" ");

/** Closed word classes, like the stopwords: Greek letter names and their decorations, and number words. */
const GREEK = /^(?:alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|omicron|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega)$/;
const DECORATION = /^(?:hat|bar|tilde|dot|prime|star|vector)$/;
const NUMBER_WORD = /^(?:one|two|three|four|five|six|seven|eight|nine|ten|en|ett|två|tre|fyra|fem|sex|sju|åtta|nio|tio)$/;

/** An English word that reads as an adjective, adverb or verb form: a term only when the text marks it as one. */
const NOT_A_NOUN = /(?:al|ic|ous|ive|able|ible|ar|ing|ed|ly|ful|less)$/;

function acceptTerms(pass: DocPass, df: Map<string, number>, docCount: number, heads: ReadonlySet<string>, skip: ReadonlySet<string>, modifiers: ReadonlySet<string>, everyday: (c: Candidate) => boolean = () => false, operatorWord: (c: Candidate) => boolean = () => false, generalSv?: ReadonlyMap<string, number>, keep: ReadonlySet<string> = new Set()): { key: string; score: number; c: Candidate }[] {
	const scored: { key: string; score: number; c: Candidate }[] = [];
	const sv = pass.doc.lang === "sv";
	for (const c of pass.cands.values()) {
		const signals = c.heading * 4 + c.bold * 3 + (c.defined ? 6 : 0) + c.gloss * 5;
		// Swedish sentences open with "X är …" for any noun, so a short Swedish word needs more than that.
		const definedCounts = c.defined !== undefined && !(sv && c.n === 1 && c.key.length < 9);
		const strong = definedCounts || c.bold > 0 || c.gloss > 0 || (c.heading > 0 && c.tf >= 2);
		// A lone word must be marked as a term, or be the head noun of phrases the library uses
		// ("matrix" in "covariance matrix"); Swedish compounds stand alone, so length counts there.
		// Swedish: a word only ever seen in its definite form ("lösningen", "systemet") is prose, not a term.
		const onlyDefinite = sv && [...c.forms.keys()].every((f) => svDefinite(f) || svGenitive(f));
		// ... or be a part of several of the document's own titles ("cache" in "Direct-Mapped Caches", "Cache
		// Hierarchies"): a subject word of the document, even when it mostly qualifies other words in the text.
		const single = c.n === 1 && c.tf >= 4 && ((sv ? c.key.length >= 9 && !onlyDefinite : heads.has(c.key) && !modifiers.has(c.key) && !NOT_A_NOUN.test(c.key)) || (c.headPart >= HEAD_PARTS && !onlyDefinite && !NOT_A_NOUN.test(c.key)));
		// A short lone word ("ata" from A^T A) needs the text to mark it.
		const enough = (strong && !(c.n === 1 && c.key.length <= 4 && c.heading === 0 && !c.defined && !c.bold)) || (c.n >= 2 && c.tf >= 3) || single;
		if (skip.has(c.key)) continue;
		// The learner has evidence on it: it stays while the text has it, however the scoring would rate it.
		if (keep.has(c.key) && c.tf > 0) {
			scored.push({ key: c.key, score: (Math.log(1 + c.tf) * Math.log(1 + (docCount + 1) / Math.max(1, df.get(c.key) ?? 1))) * (1 + 0.6 * (c.n - 1)) + signals, c });
			continue;
		}
		// Mostly seen inside equations and never marked as a term: matrix letters ("ATA"), not a concept.
		if (c.math * 2 >= c.tf && c.defined === undefined && !c.bold && !c.gloss) continue;
		// Always in capitals and never spelled out "(…)" in any document (acronyms are folded before this): a symbol.
		if (c.n === 1 && c.tf > 0 && c.upper === c.tf && c.defined === undefined && !c.bold && !c.gloss) continue;
		// "Systemet är …" defines a particular system, not a term: only a gloss rescues a definite-only word.
		// A bold word that is not itself a definite form is the author's term even when it ends like a genitive ("egenfrekvens" ends in -ens).
		if (c.n === 1 && onlyDefinite && !c.gloss && !(c.bold > 0 && [...c.forms.keys()].some((f) => !svDefinite(f)))) continue;
		const words = c.key.split(" ");
		// The same word twice ("vertices vertex", "data data") is a figure's labels run together, not a term.
		if (c.n >= 2 && new Set(words).size < words.length) continue;
		// A symbol spelled out: a Greek letter's name, with or without its decoration ("beta", "sigma hat").
		if (words.every((w) => GREEK.test(w) || DECORATION.test(w) || w.length === 1) && words.some((w) => GREEK.test(w))) continue;
		// A count, not a name: a number and a plural ("two events", "tre poler") or a participle ("two sided");
		// "one hot encoding" and "two sample t test" are names.
		if (c.n >= 2 && NUMBER_WORD.test(words[0]!) && !(c.bold > 0 || c.gloss > 0) && [...c.forms.keys()].every((f) => {
			const w = f.split(" ")[1]!;
			return (sv ? stemSv(w) !== w && /(?:er|ar|or)$/.test(w) : singularEn(w) !== w) || /(?:ed|ade|ad)$/.test(w);
		})) continue;
		// Swedish: a definite noun and an everyday word after it is a clause, "polen ligger" (the pole lies);
		// a term puts its adjective first ("komplexa poler", "sluten reglering").
		if (sv && c.n >= 2 && !c.gloss && !c.bold && [...c.forms.keys()].every((f) => {
			const fw = f.split(" ");
			return svDefinite(fw[0]!) && stemSv(fw[0]!) !== fw[0] && pass.cands.has(stemSv(fw[0]!)) && (generalSv?.get(stemSv(fw[fw.length - 1]!)) ?? 0) >= EVERYDAY_SV;
		})) continue;
		// Everyday vocabulary at an everyday rate: only a word the text itself marks as a term.
		if (everyday(c) && !(c.bold > 0 || c.gloss > 0 || c.definedExact || (c.n === 1 && c.numbered >= 2))) continue;
		// An operator word ("sum x", "sum_i") that the text never marks as a term.
		if (operatorWord(c) && !(c.bold > 0 || c.gloss > 0 || c.definedExact)) continue;
		// Swedish: a phrase with a definite genitive in it ("systemets poler", "slutna systemets") is a
		// possessive construction around a term, not a term.
		if (sv && c.n >= 2 && !c.gloss && !c.bold && [...c.forms.keys()].every((f) => f.split(" ").some((w) => w.length > 4 && /(?:ets|ens|ans)$/.test(w)))) continue;
		if (!enough) continue;
		const idf = Math.log(1 + (docCount + 1) / Math.max(1, df.get(c.key) ?? 1));
		const score = (Math.log(1 + c.tf) * idf) * (1 + 0.6 * (c.n - 1)) + signals;
		scored.push({ key: c.key, score, c });
	}
	scored.sort((a, b) => b.score - a.score);
	// Nestedness: drop a piece that almost only occurs inside a longer kept phrase.
	const kept: typeof scored = [];
	for (const s of scored) {
		const words = ` ${s.key} `;
		const inside = scored.filter((o) => o.c.n > s.c.n && ` ${o.key} `.includes(words));
		const outside = s.c.tf - inside.reduce((sum, o) => sum + o.c.tf, 0);
		const signalled = s.c.defined !== undefined || s.c.bold > 0 || s.c.gloss > 0 || keep.has(s.key);
		if (inside.length && outside < Math.max(2, 0.25 * s.c.tf) && !signalled) continue;
		kept.push(s);
	}
	const strong = kept.filter((s) => s.c.defined !== undefined || s.c.bold > 0 || s.c.gloss > 0);
	// No count of terms per document: a course book yields as many as it has. What an unmarked term needs, besides
	// passing the tests above, is to come up more than by chance for a text this long: at least once per
	// RARE_PER_WORDS words (never fewer than 3 times), so a 170-page book does not keep every phrase it says
	// three times ("add rax", "int hi") while a handout keeps all it has. A term the text titles is marked.
	const minTf = Math.max(3, Math.ceil(pass.words / RARE_PER_WORDS));
	const titled = (s: { c: Candidate }) => s.c.heading > 0 && s.c.tf >= 2;
	const rest = kept.filter((s) => !strong.includes(s) && (s.c.tf >= minTf || titled(s) || keep.has(s.key)));
	return [...strong, ...rest];
}

const snippetAt = (text: string, at: number): string => {
	// Whole sentences over wrapped lines (same offsets), as the definitions are read.
	const sentences = sentencesOf(unwrapLines(text, { blank: true }));
	const s = sentences.find((x) => at >= x.start && at < x.start + x.text.length) ?? sentences[0];
	const raw = (s?.text ?? text.slice(Math.max(0, at - 80), at + 160)).replace(/\s+/g, " ").replace(/^([-*•▪●◦#]+|\d+[.)])\s+/, "").replace(/\*\*/g, "").trim();
	return raw.length > 260 ? `${raw.slice(0, 257)}…` : raw;
};

const CONTRAST = /\b(vs\.?|versus|compared\s+(?:to|with)|in\s+contrast\s+to|as\s+opposed\s+to|rather\s+than|instead\s+of|jämfört\s+med|till\s+skillnad\s+från|i\s+motsats\s+till)\b/iu;
const APPLY = /\b(is\s+used\s+(?:to|for|in)|are\s+used\s+(?:to|for|in)|can\s+be\s+used\s+(?:to|for)|is\s+applied\s+to|used\s+to\s+(?:compute|find|solve|reduce|estimate|train)|används\s+(?:för|till|i|vid)|tillämpas\s+på)\b/iu;

/** Builds the library's concepts and text links from every document at once. */
export function extractConcepts(docs: readonly ExtractDoc[], options: { general?: GeneralFrequencies; /** Names the learner has evidence on (answers, review cards, notes): they stay while the text still has them, whatever the scoring says. */ keep?: readonly string[] } = {}): LibraryConcepts {
	// English documents first, so an English term in a Swedish note joins the English concept.
	const ordered = [...docs].sort((a, b) => (a.lang === b.lang ? 0 : a.lang === "sv" ? 1 : -1));
	const passes = ordered.map((d) => passDoc(d, options.general));
	const keep = new Set<string>();
	for (const name of options.keep ?? []) for (const p of passes) for (const k of keysOf(name, p.doc.lang)) keep.add(k);
	const df = new Map<string, number>();
	for (const p of passes) for (const key of p.cands.keys()) df.set(key, (df.get(key) ?? 0) + 1);
	// Termhood against everyday language: the library's share of a word, per language, over its everyday share.
	const libOp = new Map<string, number>();
	const libTf = { en: new Map<string, number>(), sv: new Map<string, number>() };
	const libWords = { en: 0, sv: 0 };
	for (const p of passes) {
		const lang = p.doc.lang === "sv" ? "sv" : "en";
		libWords[lang] += p.words;
		for (const c of p.cands.values()) {
			libTf[lang].set(c.key, (libTf[lang].get(c.key) ?? 0) + c.tf);
			if (c.operator) libOp.set(c.key, (libOp.get(c.key) ?? 0) + c.operator);
		}
	}
	// A lone word the library mostly uses as an operator ("sum x"): measured over all its documents, per word.
	const operatorWord = (c: Candidate): boolean => {
		const op = libOp.get(c.key) ?? 0;
		return c.n === 1 && op >= 3 && op >= OPERATOR_SHARE * ((libTf.en.get(c.key) ?? 0) + (libTf.sv.get(c.key) ?? 0));
	};
	const everydayIn = (lang: "en" | "sv") => (c: Candidate): boolean => {
		// A phrase of everyday words only ("graded pass", "större problem", "termen avtar") that the
		// library uses fewer than three times is a turn of phrase, not a term.
		if (c.n >= 2) {
			const g = options.general?.[lang];
			// ... unless its head names a family of terms here ("loss function" beside "transfer function", "density function").
			const words = c.key.split(" ");
			return Boolean(g) && (libTf[lang].get(c.key) ?? 0) < 3 && (headPhrases.get(words[words.length - 1]!)?.size ?? 0) < 3 && words.every((w) => (g!.get(w) ?? 0) >= EVERYDAY_PHRASE);
		}
		const general = options.general?.[lang].get(c.key);
		if (!general || !libWords[lang]) return false; // not in the everyday list: a rare word, a subject word
		return (libTf[lang].get(c.key) ?? 0) / libWords[lang] / general < GENERAL_WEIRDNESS;
	};

	// "caches" folds to "cach" and "cache" stays: a plural in -ches/-shes/-sses/-xes/-zes is one idea with the singular in -e
	// ("cache", "size") whenever both are written; a key also finds the key with that e added or dropped.
	const eVariants = (key: string): string[] => {
		const words = key.split(" ");
		const out: string[] = [];
		words.forEach((w, i) => {
			const alt = /(?:ch|sh|ss|x|z)e$/.test(w) ? w.slice(0, -1) : /(?:ch|sh|ss|x|z)$/.test(w) ? `${w}e` : undefined;
			if (alt) out.push(words.map((x, j) => (j === i ? alt : x)).join(" "));
		});
		return out;
	};

	// Global concepts: any key -> one concept.
	interface Building { name: string; keys: Set<string>; aliases: Set<string>; docs: Map<string, number>; nameLen: number; marked?: boolean }
	const byKey = new Map<string, Building>();
	const all: Building[] = [];
	const register = (b: Building, key: string) => {
		b.keys.add(key);
		if (!byKey.has(key)) byKey.set(key, b);
	};
	// Head nouns: the last word of every phrase used at least twice anywhere.
	const heads = new Set<string>();
	const asHead = new Map<string, number>(), asModifier = new Map<string, number>();
	/** The distinct phrases each word heads ("function": transfer, activation, density, loss function). */
	const headPhrases = new Map<string, Set<string>>();
	for (const p of passes) {
		for (const c of p.cands.values()) {
			if (c.n < 2 || c.tf < 2) continue;
			const words = c.key.split(" ");
			heads.add(words[words.length - 1]!);
			headPhrases.set(words[words.length - 1]!, (headPhrases.get(words[words.length - 1]!) ?? new Set<string>()).add(c.key));
			asHead.set(words[words.length - 1]!, (asHead.get(words[words.length - 1]!) ?? 0) + c.tf);
			asModifier.set(words[0]!, (asModifier.get(words[0]!) ?? 0) + c.tf);
		}
	}
	// A word that mostly qualifies others ("square" in "square matrix") is not a head noun.
	const modifiers = new Set([...asModifier].filter(([w, n]) => n > (asHead.get(w) ?? 0)).map(([w]) => w));
	// Acronyms are folded into their expansion, and course names are not concepts of their courses.
	const skip = new Set<string>();
	for (const p of passes) for (const acr of p.acronyms.keys()) skip.add(acr);
	for (const d of docs) {
		if (!d.folderTitle) continue;
		// The course name and its words: "Linear Algebra" on every page is not the concept "algebra".
		const words = tokens(d.folderTitle).map((t) => t.word);
		for (let i = 0; i < words.length; i++) for (let j = i + 1; j <= words.length; j++) for (const k of keysOf(words.slice(i, j).join(" "), d.lang)) skip.add(k);
	}
	for (const p of passes) {
		for (const t of acceptTerms(p, df, passes.length, heads, skip, modifiers, everydayIn(p.doc.lang === "sv" ? "sv" : "en"), operatorWord, options.general?.sv, keep)) {
			const existing = t.c.keys.flatMap((k) => [k, ...eVariants(k)]).map((k) => byKey.get(k)).find(Boolean);
			const b: Building = existing ?? { name: displayName(t.c, p.doc.lang), keys: new Set(), aliases: new Set(), docs: new Map(), nameLen: 0 };
			if (!existing) all.push(b);
			for (const k of t.c.keys) register(b, k);
			if (t.c.bold > 0 || t.c.gloss > 0 || t.c.definedExact || keep.has(t.key)) b.marked = true;
			for (const form of t.c.forms.keys()) if (form !== b.name) b.aliases.add(form);
			b.docs.set(p.doc.id, Math.max(b.docs.get(p.doc.id) ?? 0, t.score));
		}
	}
	// A name the learner or the curation already holds keeps its spelling: when the text now writes it mostly in
	// another inflection ("potential fields"), the held name stays the concept's name so nothing curated is orphaned.
	const heldNames = new Set((options.keep ?? []).map((n) => n.toLowerCase()));
	// When the idea is held under both its singular and its plural ("associative cache", "associative caches"), the
	// singular is the name and the plural an alias: the held evidence joins it through the alias.
	const isSingular = (x: string) => x.split(" ").map(singularEn).join(" ") === x;
	for (const b of all) {
		const held = [...b.aliases].filter((x) => heldNames.has(x.toLowerCase()));
		if (heldNames.has(b.name.toLowerCase())) {
			const single = isSingular(b.name) ? undefined : held.find(isSingular);
			if (single) { b.aliases.delete(single); b.aliases.add(b.name); b.name = single; }
			continue;
		}
		const pick = held.find(isSingular) ?? held[0];
		if (pick) { b.aliases.delete(pick); b.aliases.add(b.name); b.name = pick; }
	}
	// An acronym is defined by one document ("orientation regions (OR)"). It is that document's shorthand: it
	// never matches in another document, and never when it is an ordinary word of the language ("or", "as").
	const acronymDocs = new Map<string, Set<string>>();
	for (const p of passes) {
		const everyday = options.general?.[p.doc.lang === "sv" ? "sv" : "en"];
		for (const [acr, expKey] of p.acronyms) {
			if (everyday?.has(acr)) continue;
			const b = byKey.get(expKey);
			if (b && (!byKey.has(acr) || acronymDocs.has(acr))) {
				register(b, acr);
				b.aliases.add(acr.toUpperCase());
				acronymDocs.set(acr, (acronymDocs.get(acr) ?? new Set<string>()).add(p.doc.id));
			}
		}
	}

	// Occurrences: every section of every document, scanned for every concept.
	const occ = new Map<Building, ConceptOccurrenceRaw[]>();
	const sectionSets = new Map<string, Set<Building>>(); // doc#section -> concepts present
	const firstPos = new Map<Building, Map<string, number>>(); // concept -> doc -> first offset in reading order
	const definedAt = new Map<Building, { doc: string; section: string }>();
	const sentenceHits: { doc: ExtractDoc; text: string; hits: { b: Building; start: number; end: number }[] }[] = [];
	// Maximal mentions only (longest match): "matrix" inside "covariance matrix" is a mention of the
	// longer concept, not of "matrix". Prerequisite evidence counts these, so a phrase never makes its
	// own words look like they are used together (the nestedness idea of C-value again).
	const maxSections = new Map<Building, Map<string, number>>();
	const maxSentences: Building[][] = [];
	const passOf = new Map(passes.map((p) => [p.doc.id, p]));
	for (const p of passes) {
		const doc = p.doc;
		let base = 0;
		for (const section of doc.sections) {
			const toks = tokens(section.text);
			const keyAt = (i: number, n: number) => {
				const words = toks.slice(i, i + n).map((t) => t.word);
				const en = words.map(singularEn).join(" ");
				if (doc.lang !== "sv") return [en];
				return [en, words.map(stemSv).join(" ")];
			};
			const counts = new Map<Building, { count: number; first: number }>();
			const hits: { b: Building; start: number; end: number }[] = [];
			for (let i = 0; i < toks.length; i++) {
				for (let n = MAX_N; n >= 1; n--) {
					if (i + n > toks.length) continue;
					const b = keyAt(i, n).filter((k) => !acronymDocs.has(k) || acronymDocs.get(k)!.has(doc.id)).map((k) => byKey.get(k)).find(Boolean);
					if (!b) continue;
					const cur = counts.get(b);
					if (cur) cur.count++;
					else counts.set(b, { count: 1, first: toks[i]!.start });
					hits.push({ b, start: toks[i]!.start, end: toks[i + n - 1]!.end });
				}
			}
			const present = new Set<Building>();
			for (const [b, { count, first }] of counts) {
				present.add(b);
				const defKey = [...b.keys].find((k) => passOf.get(doc.id)?.cands.get(k)?.defined === section.id);
				const defines = defKey !== undefined;
				if (defines && !definedAt.has(b)) definedAt.set(b, { doc: doc.id, section: section.id });
				const list = occ.get(b) ?? [];
				// Where it is defined, the snippet is the defining sentence, not its first mention there (which
				// can be a question: "Varför minskar återkoppling störningar?").
				const at = defines ? passOf.get(doc.id)?.cands.get(defKey!)?.definedPos ?? first : first;
				list.push({ doc: doc.id, section: section.id, count, snippet: snippetAt(section.text, at), defines });
				occ.set(b, list);
				const fp = firstPos.get(b) ?? new Map<string, number>();
				if (!fp.has(doc.id)) fp.set(doc.id, base + first);
				firstPos.set(b, fp);
			}
			sectionSets.set(`${doc.id}#${section.id}`, present);
			const maximal = hits.filter((h) => !hits.some((o) => o !== h && o.start <= h.start && o.end >= h.end && o.end - o.start > h.end - h.start));
			for (const h of maximal) {
				const m = maxSections.get(h.b) ?? new Map<string, number>();
				m.set(`${doc.id}#${section.id}`, (m.get(`${doc.id}#${section.id}`) ?? 0) + 1);
				maxSections.set(h.b, m);
			}
			for (const s of sentencesOf(section.text)) {
				const own = [...new Set(maximal.filter((h) => h.start >= s.start && h.end <= s.start + s.text.length).map((h) => h.b))];
				if (own.length >= 2) maxSentences.push(own);
				const inside = hits.filter((h) => h.start >= s.start && h.end <= s.start + s.text.length);
				if (inside.length >= 2) sentenceHits.push({ doc, text: section.text, hits: inside.map((h) => ({ ...h, start: h.start - s.start, end: h.end - s.start })) });
				if (inside.length >= 2) sentenceHits[sentenceHits.length - 1]!.text = s.text;
			}
			base += section.text.length + 1;
		}
	}

	// Seen once, in one document, and never marked as a term there: a passing word
	// (a course PM's "kursansvarig", "mottagningstid"), not a concept of the course.
	const passing = (b: Building) => {
		const o = occ.get(b) ?? [];
		return !b.marked && new Set(o.map((x) => x.doc)).size === 1 && o.reduce((n, x) => n + x.count, 0) <= 1;
	};
	// A fragment of longer concepts: almost every mention sits inside one ("deviation" in "standard deviation",
	// "central limit" in "central limit theorem"). The nestedness check above works per document; this one
	// counts maximal mentions over the whole library (C-value's idea again). Fake semester: drops 3 fragments,
	// no real concept; "regression", a real head of many terms, is 25% maximal.
	const total = (b: Building) => (occ.get(b) ?? []).reduce((n, x) => n + x.count, 0);
	const maximal = (b: Building) => [...(maxSections.get(b) ?? new Map<string, number>()).values()].reduce((n, x) => n + x, 0);
	const fragment = (b: Building) => !b.marked && maximal(b) < 0.2 * total(b);
	// Shared by two courses only through their PMs or notes, never in a lecture or exercise: course admin
	// ("graded pass"), not an idea the courses share. A shared idea is taught in at least one of them.
	const stepDocs = new Set(ordered.filter((d) => courseStep(d.title) !== null).map((d) => d.id));
	const folderOf = new Map(ordered.map((d) => [d.id, d.folder]));
	const adminShared = (b: Building) => {
		const o = occ.get(b) ?? [];
		return !b.marked && new Set(o.map((x) => folderOf.get(x.doc))).size >= 2 && o.every((x) => !stepDocs.has(x.doc));
	};
	const concepts = all.filter((b) => occ.has(b) && !passing(b) && !fragment(b) && !adminShared(b));
	const linkMap = new Map<string, TextLink>();
	const pairKey = (a: string, b: string, type: LinkType) => (type === "same-as" || type === "related" || type === "contrast" ? [a, b].sort().join("\u0000") : `${a}\u0000${b}`) + `\u0000${type}`;
	const linked = (a: string, b: string) => [...linkMap.values()].some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
	const addLink = (l: TextLink) => {
		if (l.a === l.b) return;
		const k = pairKey(l.a, l.b, l.type);
		const cur = linkMap.get(k);
		// What the text states beats what the statistics infer, whatever their strengths.
		const stated = (x: TextLink) => (x.evidence === "statistical" ? 0 : 1);
		if (!cur || stated(l) > stated(cur) || (stated(l) === stated(cur) && cur.strength < l.strength)) linkMap.set(k, l);
	};

	// same-as: glosses.
	for (const p of passes) {
		for (const [local, en] of p.glosses) {
			const a = byKey.get(local), b = byKey.get(en);
			if (a && b && a !== b) addLink({ a: a.name, b: b.name, type: "same-as", strength: 1, how: `The ${p.doc.lang === "sv" ? "Swedish" : ""} notes give "${b.name}" as the name of "${a.name}".`.replace("The  notes", "The notes") });
		}
	}

	// contrast and application: sentence patterns between two concepts.
	for (const { text, hits } of sentenceHits) {
		const sorted = [...hits].sort((x, y) => x.start - y.start || y.end - x.end);
		for (const re of [CONTRAST, APPLY]) {
			const m = text.match(re);
			if (!m) continue;
			const cueStart = m.index!, cueEnd = cueStart + m[0].length;
			// Both sides must stand right at the cue ("A vs B", "A is used for B"), a few words at most.
			const before = sorted.filter((h) => h.end <= cueStart && cueStart - h.end <= 24).sort((x, y) => y.end - x.end || (y.end - y.start) - (x.end - x.start))[0];
			const after = sorted.filter((h) => h.start >= cueEnd && h.start - cueEnd <= 24).sort((x, y) => x.start - y.start || (y.end - y.start) - (x.end - x.start))[0];
			if (!before || !after || before.b === after.b) continue;
			const sentence = text.replace(/\s+/g, " ").trim().slice(0, 200);
			if (re === CONTRAST) addLink({ a: before.b.name, b: after.b.name, type: "contrast", strength: 0.8, how: `Set against each other in the text: "${sentence}"` });
			else addLink({ a: before.b.name, b: after.b.name, type: "application", strength: 0.7, how: `The text uses one for the other: "${sentence}"` });
		}
	}

	// Sentences that name both concepts: the closest evidence that one is used to say the other.
	const together = new Map<string, number>();
	for (const bs of maxSentences) {
		const names = [...new Set(bs.map((b) => b.name))];
		for (const x of names) for (const y of names) if (x < y) together.set(`${x}\u0000${y}`, (together.get(`${x}\u0000${y}`) ?? 0) + 1);
	}
	const sentencesWith = (x: string, y: string) => together.get(x < y ? `${x}\u0000${y}` : `${y}\u0000${x}`) ?? 0;

	// prerequisite: RefD over sections, with reading order as the check, and at least one
	// sentence that names both (a word that only shares sections, like "square", is not a prerequisite).
	const sectionsOf = new Map<Building, Map<string, number>>();
	for (const b of concepts) sectionsOf.set(b, maxSections.get(b) ?? new Map<string, number>());
	const refers = (from: Building, to: Building) => {
		const s = sectionsOf.get(from)!;
		const target = sectionsOf.get(to)!;
		let num = 0, den = 0;
		for (const [sec, w] of s) {
			den += w;
			if (target.has(sec)) num += w;
		}
		return den ? num / den : 0;
	};
	const orderBefore = (a: Building, b: Building) => {
		const fa = firstPos.get(a), fb = firstPos.get(b);
		let before = 0, after = 0;
		for (const [doc, pa] of fa ?? []) {
			const pb = fb?.get(doc);
			if (pb === undefined) continue;
			if (pa < pb) before++;
			else if (pa > pb) after++;
		}
		return before - after;
	};
	// The course sequence: each document's step (courseStep; a PM, formula sheet or notes count as before step
	// 1, since they list the course up front), and where in it a concept first comes. A prerequisite does not
	// first appear after what needs it, in any course that has both (fake semester gold: precision 62% -> 64%,
	// recall unchanged; plain title order measured the same).
	// Across series here, unlike the reader's "Earlier in this course": kept apart by series, it measured 62%.
	const seqRank = new Map<string, number>();
	for (const d of ordered) {
		const step = courseStep(d.title);
		if (step !== null) seqRank.set(d.id, step.n);
	}
	const courseFirst = new Map<Building, Map<string, [number, number]>>();
	for (const [b, fp] of firstPos) {
		const m = new Map<string, [number, number]>();
		for (const [doc, at] of fp) {
			const rank = seqRank.get(doc) ?? -1;
			const f = folderOf.get(doc)!, here: [number, number] = [rank, at];
			const cur = m.get(f);
			if (!cur || here[0] < cur[0] || (here[0] === cur[0] && here[1] < cur[1])) m.set(f, here);
		}
		courseFirst.set(b, m);
	}
	const courseOrder = (a: Building, b: Building) => {
		let o = 0;
		for (const [f, pa] of courseFirst.get(a) ?? []) {
			const pb = courseFirst.get(b)?.get(f);
			if (pb) o += Math.sign(pb[0] - pa[0] || pb[1] - pa[1]);
		}
		return o;
	};
	const N = sectionSets.size || 1;
	for (const b of concepts) {
		const sb = sectionsOf.get(b)!;
		const candidates: { a: Building; refd: number; co: number }[] = [];
		for (const a of concepts) {
			if (a === b) continue;
			const sa = sectionsOf.get(a)!;
			let co = 0;
			for (const sec of sb.keys()) if (sa.has(sec)) co++;
			if (co < 2 || sa.size < 2 || sb.size < 2) continue;
			const refd = refers(b, a) - refers(a, b);
			candidates.push({ a, refd, co });
		}
		candidates
			.filter((c) => {
				if (sectionsOf.get(c.a)!.size < 3 || orderBefore(c.a, b) < 0 || courseOrder(c.a, b) < 0) return false;
				// A phrase is never a prerequisite of its own part (containment says the opposite below).
				if (` ${c.a.name} `.includes(` ${b.name} `)) return false;
				const said = sentencesWith(c.a.name, b.name);
				return (c.refd >= 0.5 && said >= 1) || (c.refd >= 0.25 && orderBefore(c.a, b) > 0 && said >= 2);
			})
			.sort((x, y) => y.refd - x.refd)
			.slice(0, 2)
			.forEach(({ a, refd, co }) => {
				addLink({ a: a.name, b: b.name, type: "prerequisite", strength: Math.min(1, refd), evidence: "statistical", how: `Your pages on ${b.name} keep using ${a.name} (${co} sections share them), but not the other way round${orderBefore(a, b) > 0 ? "; it also comes earlier in your reading" : ""}.` });
			});
	}
	// prerequisite by containment: a phrase needs its parts.
	for (const b of concepts) {
		const words = ` ${b.name} `;
		for (const a of concepts) {
			if (a === b || a.name.split(" ").length >= b.name.split(" ").length) continue;
			if (words.includes(` ${a.name} `)) addLink({ a: a.name, b: b.name, type: "prerequisite", strength: 0.6, how: "" }); // no reason to give: the name says it, and a sentence that repeats the name is filler
		}
	}
	// related: normalised PMI of section co-occurrence, for pairs not linked otherwise.
	for (const x of concepts) {
		const sx = sectionsOf.get(x)!;
		const scored: { y: Building; npmi: number; co: number }[] = [];
		for (const y of concepts) {
			if (y === x) continue;
			const sy = sectionsOf.get(y)!;
			let co = 0;
			for (const sec of sx.keys()) if (sy.has(sec)) co++;
			if (co < 2) continue;
			const pxy = co / N, px = sx.size / N, py = sy.size / N;
			if (pxy >= 1) continue;
			const npmi = Math.log(pxy / (px * py)) / -Math.log(pxy);
			if (npmi >= 0.35) scored.push({ y, npmi, co });
		}
		scored.sort((p, q) => q.npmi - p.npmi).slice(0, 4).forEach(({ y, npmi, co }) => {
			if (!linked(x.name, y.name)) addLink({ a: x.name, b: y.name, type: "related", strength: Math.min(1, npmi), evidence: "statistical", how: `They come up in the same places (${co} sections together).` });
		});
	}

	return {
		concepts: concepts.map((b) => ({
			name: b.name,
			keys: [...b.keys],
			aliases: [...b.aliases].filter((a) => a !== b.name).slice(0, 8),
			docs: [...b.docs].map(([doc, score]) => ({ doc, score: Math.round(score * 100) / 100 })).sort((x, y) => y.score - x.score),
			occurrences: occ.get(b) ?? [],
			...(definedAt.get(b) ? { defined: definedAt.get(b)! } : {}),
		})),
		links: oneLinkPerIdea([...linkMap.values()]),
	};
}

/**
 * The same idea under two names (a same-as pair, "återkoppling" = "feedback") is one node for every other
 * relation: a name is never a prerequisite of its own translation (the Swedish notes print the English
 * name beside the Swedish, so the two always share sections), and "pol > asymptotiskt stabilt" beside
 * "pol > asymptotically stable" says one thing twice; the stronger is kept.
 */
function oneLinkPerIdea(links: TextLink[]): TextLink[] {
	const parent = new Map<string, string>();
	const find = (x: string): string => {
		let r = x;
		while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
		return r;
	};
	for (const l of links) if (l.type === "same-as") { const a = find(l.a), b = find(l.b); if (a !== b) parent.set(b, a); }
	const kept = new Map<string, TextLink>();
	const out: TextLink[] = [];
	for (const l of links) {
		if (l.type === "same-as") { out.push(l); continue; }
		const a = find(l.a), b = find(l.b);
		if (a === b) continue;
		const symmetric = l.type === "related" || l.type === "contrast";
		const key = `${symmetric ? [a, b].sort().join("\u0000") : `${a}\u0000${b}`}\u0000${l.type}`;
		const cur = kept.get(key);
		if (!cur || cur.strength < l.strength) kept.set(key, l);
	}
	return [...out, ...kept.values()];
}

/** Where concepts occur in one text, for highlighting: non-overlapping, longest first. */
export function findConceptSpans(text: string, lang: StudyLang, keyToName: ReadonlyMap<string, string>): { start: number; end: number; name: string }[] {
	const toks = tokens(text);
	const spans: { start: number; end: number; name: string }[] = [];
	for (let i = 0; i < toks.length; ) {
		let matched = 0;
		for (let n = MAX_N; n >= 1 && !matched; n--) {
			if (i + n > toks.length) continue;
			const words = toks.slice(i, i + n).map((t) => t.word);
			const keys = lang === "sv" ? [words.map(singularEn).join(" "), words.map(stemSv).join(" ")] : [words.map(singularEn).join(" ")];
			const name = keys.map((k) => keyToName.get(k)).find(Boolean);
			if (name) {
				spans.push({ start: toks[i]!.start, end: toks[i + n - 1]!.end, name });
				matched = n;
			}
		}
		i += matched || 1;
	}
	return spans;
}
