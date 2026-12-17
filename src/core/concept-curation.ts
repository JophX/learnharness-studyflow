/**
 * Concept curation: what the free extractor cannot tell, asked of a cheap model in small batches,
 * recorded as verdicts, and applied on top of the extractor's output (never by editing data).
 *
 * Three questions, each a pure prompt builder plus a strict parser (so a model that answers badly
 * changes nothing):
 *  1. quality   Is this a term of the subject? Drops a lecturer's name, a fragment ("ment"), a generic
 *               word ("name", "ratio"), a slide example ("dna sequence"); merges near-duplicates
 *               ("vertices vertex" into "vertex"). Termhood and unithood, the two halves of term
 *               extraction (Kageura and Umino 1996), judged by a model after the statistical filters
 *               (RAKE, C-value, weirdness) in concept-extract.ts have done the cheap part.
 *  2. homonyms  The same name in two courses with different meanings ("vector": std::vector versus a
 *               math vector) is split into one concept per course, "vector (cg)", "vector (prestanda)".
 *  3. bridges   Links by meaning between concepts, found by nearest neighbours of their glosses and confirmed
 *               by the model (concept-tree.ts); this file keeps only how a bridge type is stored.
 *
 * Linking by exact name only ever finds the five words two courses happen to share; meaning is what
 * joins courses (cf. entity alignment across knowledge graphs, Zeng et al. 2021, "A comprehensive
 * survey of entity alignment for knowledge graphs").
 */

import type { ConceptLinkType } from "./contracts/library.ts";
import type { ConceptBridgeType } from "./contracts/concept-tree.ts";
import type { IndexedConcept, LibraryConcepts, TextLink } from "./concept-extract.ts";

/** A concept as one course sees it, with a short sentence of what the course says about it. */
export interface CourseConcept {
	name: string;
	folder: string;
	gist: string;
}

export interface QualityLine { kind: "quality"; name: string; verdict: "keep" | "drop" | "merge"; into?: string; reason?: string; at?: string }
export interface HomonymLine { kind: "homonym"; name: string; same: boolean; /** Forget the verdict: ask again. */ reset?: boolean; at?: string }
/** A near-duplicate pair judged by the model: same = fold `name` into `other`. */
export interface DupLine { kind: "dup"; name: string; other: string; same: boolean; /** Forget the pair: undo its merge and ask about it again. */ reset?: boolean; at?: string }
/** A one-to-two sentence meaning of a concept as its course uses it. source "model": the passages were too thin and the model wrote it from general knowledge of the topic. */
export interface GlossLine { kind: "gloss"; name: string; text: string; source: "passages" | "model"; at?: string }
/** A pair the model has answered about (linked or "none"): never asked again. */
export interface PairLine { kind: "pair"; name: string; other: string; at?: string }
/** A concept whose neighbours have all been put to the model: only pairs with a concept NOT scanned are asked next time. */
export interface ScanLine { kind: "scan"; name: string; at?: string }
/** The English equivalent of a concept named in another language ("begriplighet" -> "comprehensibility"). text "" = judged, the name is English or has no English term. */
export interface EnLine { kind: "en"; name: string; text: string; at?: string }
/** The plain term for a concept the extractor named by a symbol or identifier ("xobs" -> "obstacle region"). to "" = judged, the name is a term already. */
export interface RenameLine { kind: "rename"; name: string; to: string; at?: string }
export type CurationLine = QualityLine | HomonymLine | DupLine | GlossLine | PairLine | ScanLine | EnLine | RenameLine;
/** Same shape as pairKey in concept-tree.ts. */
export const pairId = (a: string, b: string) => [a, b].sort().join("\u0000");
export const dupKey = (a: string, b: string) => [a, b].sort().join("|");

export interface Curation {
	/** Name -> reason. */
	dropped: Map<string, string>;
	/** Name -> the name it is a duplicate of. */
	merged: Map<string, string>;
	/** Names that mean different things in different courses. */
	homonyms: Set<string>;
	/** Everything already judged, so a second run only asks about what is new. */
	judged: { quality: Set<string>; homonym: Set<string>; dup: Set<string>; gloss: Set<string>; pair: Set<string>; scan: Set<string>; en: Set<string>; rename: Set<string> };
	/** Name -> the written meaning. */
	glosses: Map<string, { text: string; source: "passages" | "model" }>;
	/** Name -> its English equivalent, for names taught in another language. */
	english: Map<string, string>;
	/** Old name -> its plain term (the old name stays as an alias). */
	renamed: Map<string, string>;
}

export const emptyCuration = (): Curation => ({ dropped: new Map(), merged: new Map(), homonyms: new Set(), judged: { quality: new Set(), homonym: new Set(), dup: new Set(), gloss: new Set(), pair: new Set(), scan: new Set(), en: new Set(), rename: new Set() }, glosses: new Map(), english: new Map(), renamed: new Map() });

/** The newest verdict per name stands. */
export function curationFrom(lines: readonly CurationLine[]): Curation {
	const c = emptyCuration();
	for (const l of lines) {
		if (l.kind === "quality") {
			c.judged.quality.add(l.name);
			c.dropped.delete(l.name);
			c.merged.delete(l.name);
			if (l.verdict === "drop") c.dropped.set(l.name, l.reason ?? "");
			else if (l.verdict === "merge" && l.into && l.into !== l.name) c.merged.set(l.name, l.into);
		} else if (l.kind === "pair") {
			c.judged.pair.add(pairId(l.name, l.other));
		} else if (l.kind === "scan") {
			c.judged.scan.add(l.name);
		} else if (l.kind === "rename") {
			// The new name is judged too: a plain term is not asked about again.
			c.judged.rename.add(l.name);
			if (l.to) { c.renamed.set(l.name, l.to); c.judged.rename.add(l.to); }
			else c.renamed.delete(l.name);
		} else if (l.kind === "en") {
			c.judged.en.add(l.name);
			if (l.text) c.english.set(l.name, l.text);
			else c.english.delete(l.name);
		} else if (l.kind === "gloss") {
			c.judged.gloss.add(l.name);
			c.glosses.set(l.name, { text: l.text, source: l.source });
		} else if (l.kind === "dup" && l.reset) {
			c.judged.dup.delete(dupKey(l.name, l.other));
			if (c.merged.get(l.name) === l.other) c.merged.delete(l.name);
		} else if (l.kind === "dup") {
			c.judged.dup.add(dupKey(l.name, l.other));
			// Either direction of an earlier merge of this pair: a newer verdict replaces it (a flip changes which name is kept, never a cycle).
			if (c.merged.get(l.other) === l.name) c.merged.delete(l.other);
			if (c.merged.get(l.name) === l.other) c.merged.delete(l.name);
			if (l.same && l.other !== l.name && !c.dropped.has(l.name)) c.merged.set(l.name, l.other);
		} else if (l.reset) {
			c.judged.homonym.delete(l.name);
			c.homonyms.delete(l.name);
		} else {
			c.judged.homonym.add(l.name);
			if (l.same) c.homonyms.delete(l.name);
			else c.homonyms.add(l.name);
		}
	}
	// The meaning written for the old name is the renamed concept's meaning until one is written for the new name.
	for (const [old, to] of c.renamed) {
		const g = c.glosses.get(old);
		if (g && !c.glosses.has(to)) { c.glosses.set(to, g); c.judged.gloss.add(to); }
	}
	return c;
}

export const splitName = (name: string, folder: string) => `${name} (${folder})`;

// ─── Applying verdicts ─────────────────────────────────────────────────────

/**
 * The extractor's concepts and links with the verdicts applied: dropped concepts and their links go,
 * merged ones fold into their target (name kept as an alias, occurrences joined), homonyms split
 * into one concept per course where each is a real term, with the text links that join two courses'
 * concepts kept only on the copy in the course of the other end.
 */
export function curate(lib: LibraryConcepts, folderOf: (doc: string) => string | undefined, curation: Curation): LibraryConcepts {
	const renamed = applyRenames(lib, { ...curation, merged: new Map([...typoMerges(lib.concepts, folderOf, curation), ...curation.merged]) });
	lib = renamed.lib;
	const cur = renamed.cur;
	const byName = new Map(lib.concepts.map((c) => [c.name, c]));
	// Follow merge chains to the end (a cycle stops where it started).
	const target = (name: string): string => {
		const seen = new Set<string>();
		let at = name;
		while (cur.merged.has(at) && !seen.has(at)) {
			seen.add(at);
			const next = cur.merged.get(at)!;
			if (!byName.has(next) || cur.dropped.has(next)) break;
			at = next;
		}
		return at;
	};
	const gone = (name: string) => cur.dropped.has(name);

	const joined = new Map<string, IndexedConcept>();
	for (const c of lib.concepts) {
		if (gone(c.name)) continue;
		const into = target(c.name);
		const base = joined.get(into);
		if (!base) {
			joined.set(into, into === c.name ? { ...c, aliases: [...c.aliases] } : { ...(byName.get(into) ?? c), aliases: [...(byName.get(into)?.aliases ?? c.aliases)] });
		}
		if (into !== c.name) {
			const host = joined.get(into)!;
			// The merged concept's name and keys become the host's, so teacher-written names and text mentions find it.
			host.aliases = [...new Set([...host.aliases, c.name, ...c.aliases])].filter((a) => a !== host.name).slice(0, 8);
			host.keys = [...new Set([...host.keys, ...c.keys])];
			const docs = new Map(host.docs.map((d) => [d.doc, d.score]));
			for (const d of c.docs) docs.set(d.doc, Math.max(docs.get(d.doc) ?? 0, d.score));
			host.docs = [...docs].map(([doc, score]) => ({ doc, score })).sort((x, y) => y.score - x.score);
			const seen = new Set(host.occurrences.map((o) => `${o.doc}#${o.section}`));
			host.occurrences = [...host.occurrences, ...c.occurrences.filter((o) => !seen.has(`${o.doc}#${o.section}`))];
		}
	}

	// Homonyms: one copy per course where the name is a term of a document there.
	const copies = new Map<string, Map<string, string>>(); // original name -> folder -> copy's name
	const concepts: IndexedConcept[] = [];
	for (const c of joined.values()) {
		const folders = [...new Set(c.docs.map((d) => folderOf(d.doc)).filter((f): f is string => Boolean(f)))];
		// Safe default: a name in two or more courses stays one concept only once the homonym pass said "same". Until it is
		// judged it reads as split (course-local), so credit from one course never shows in another by name alone.
		if (folders.length < 2 || (!cur.homonyms.has(c.name) && cur.judged.homonym.has(c.name))) {
			concepts.push(c);
			continue;
		}
		const per = new Map<string, string>();
		for (const f of folders) {
			const copy = splitName(c.name, f);
			per.set(f, copy);
			concepts.push({
				...c,
				name: copy,
				// Mentions of the bare name are ambiguous; only the original's own aliases that are not the bare name stay.
				keys: [],
				aliases: c.aliases.slice(),
				docs: c.docs.filter((d) => folderOf(d.doc) === f),
				occurrences: c.occurrences.filter((o) => folderOf(o.doc) === f),
				...(c.defined && folderOf(c.defined.doc) === f ? { defined: c.defined } : {}),
			});
		}
		copies.set(c.name, per);
	}

	const folderSetOf = (name: string): Set<string> => {
		const c = concepts.find((x) => x.name === name);
		return new Set((c?.docs ?? []).map((d) => folderOf(d.doc)).filter((f): f is string => Boolean(f)));
	};
	const names = new Set(concepts.map((c) => c.name));
	const links: TextLink[] = [];
	const seen = new Set<string>();
	const push = (l: TextLink) => {
		if (l.a === l.b || !names.has(l.a) || !names.has(l.b)) return;
		const k = `${l.a}\u0000${l.b}\u0000${l.type}`;
		if (seen.has(k)) return;
		seen.add(k);
		links.push(l);
	};
	// An end that was split maps to the copy in a course the other end lives in; with no shared course it has no meaning here.
	const ends = (name: string, other: string): string[] => {
		const t = target(name);
		const per = copies.get(t);
		if (!per) return [t];
		const otherFolders = copies.has(target(other)) ? new Set(copies.get(target(other))!.keys()) : folderSetOf(target(other));
		return [...per].filter(([f]) => otherFolders.has(f)).map(([, copy]) => copy);
	};
	for (const l of lib.links) {
		if (gone(l.a) || gone(l.b)) continue;
		for (const a of ends(l.a, l.b)) for (const b of ends(l.b, l.a)) {
			// Two splits: a copy only pairs with the copy of the same course.
			if (copies.has(target(l.a)) && copies.has(target(l.b))) {
				const fa = [...copies.get(target(l.a))!].find(([, copy]) => copy === a)?.[0];
				const fb = [...copies.get(target(l.b))!].find(([, copy]) => copy === b)?.[0];
				if (fa !== fb) continue;
			}
			push({ ...l, a, b });
		}
	}
	return { concepts, links };
}

/** Edit distance, giving up once it passes `max`. */
function editDistance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) return max + 1;
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		let low = i;
		for (let j = 1; j <= b.length; j++) {
			row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
			low = Math.min(low, row[j]!);
		}
		if (low > max) return max + 1;
		prev = row;
	}
	return prev[b.length]!;
}

/**
 * Typos of one another: two names in one course a letter or two apart ("sensor fission" for "sensor fusion") are one concept.
 * One edit from 8 letters, two from 12 (shorter names two edits apart are often different words: regression / progression).
 * A difference in digits is never a typo (layer 1 / layer 2), nor is a pair already judged (a person's "different" stands).
 * Only when one is clearly the slip: at most 3 mentions against at least three times as many. The better-attested name is kept; the other becomes its alias.
 * Computed at read time from the extractor's output: nothing is written, and a recorded verdict still overrides it.
 */
export function typoMerges(concepts: readonly IndexedConcept[], folderOf: (doc: string) => string | undefined, curation: Curation): Map<string, string> {
	const out = new Map<string, string>();
	const live = concepts.filter((c) => c.name.length >= 8 && !curation.dropped.has(c.name) && !curation.merged.has(c.name));
	const folders = new Map(live.map((c) => [c.name, new Set(c.docs.map((d) => folderOf(d.doc)).filter((f): f is string => Boolean(f)))]));
	const weight = (c: IndexedConcept) => [c.docs.length, c.occurrences.reduce((n, o) => n + o.count, 0)] as const;
	const digits = (s: string) => s.replace(/\D/g, "");
	for (let i = 0; i < live.length; i++) {
		for (let j = i + 1; j < live.length; j++) {
			const a = live[i]!, b = live[j]!;
			const max = Math.min(a.name.length, b.name.length) >= 12 ? 2 : 1;
			if (editDistance(a.name, b.name, max) > max) continue;
			if (digits(a.name) !== digits(b.name)) continue;
			// Only a space apart is a compound beside its spelled-out form (Swedish laplacetransform / English laplace transform): a pair for same-as, not a slip.
			if (a.name.replace(/\s+/gu, "") === b.name.replace(/\s+/gu, "")) continue;
			if (curation.judged.dup.has(dupKey(a.name, b.name))) continue;
			if (![...folders.get(a.name)!].some((f) => folders.get(b.name)!.has(f))) continue;
			const wa = weight(a), wb = weight(b);
			const aWins = wa[0] !== wb[0] ? wa[0] > wb[0] : wa[1] !== wb[1] ? wa[1] > wb[1] : a.name.length <= b.name.length;
			const [keep, lose, wk, wl] = aWins ? [a, b, wa, wb] as const : [b, a, wb, wa] as const;
			// A slip is rare next to the right spelling; two well-attested names a word apart (local / global grid) are two ideas.
			if (wl[1] > 3 || wk[1] < 3 * wl[1]) continue;
			if (!out.has(lose.name)) out.set(lose.name, keep.name);
		}
	}
	return out;
}

/**
 * Renames first, so everything after sees the plain term: a renamed concept takes its new name and keeps the old as an alias
 * (its keys stay, so teacher text and mentions of the old name still find it). A new name that already is a concept, or that
 * another rename took, is a merge into it. Verdicts and links written under the old name follow it.
 */
function applyRenames(lib: LibraryConcepts, cur: Curation): { lib: LibraryConcepts; cur: Curation } {
	if (!cur.renamed.size) return { lib, cur };
	const have = new Set(lib.concepts.map((c) => c.name));
	const rn = new Map<string, string>(); // old -> new, a real rename
	const merged = new Map(cur.merged);
	for (const [old, to] of cur.renamed) {
		if (!have.has(old) || old === to || cur.renamed.has(to) && !have.has(to)) continue;
		if (have.has(to) || [...rn.values()].includes(to)) merged.set(old, to);
		else rn.set(old, to);
	}
	// A merge into a name a rename moved goes to the new name.
	const at = (n: string) => rn.get(n) ?? n;
	const swap = <T>(m: Map<string, T>, v: (x: T) => T = (x) => x) => new Map([...m].map(([k, x]) => [at(k), v(x)]));
	const out: Curation = {
		...cur,
		merged: new Map([...merged].map(([k, to]) => [at(k), at(to)] as [string, string]).filter(([k, to]) => k !== to)),
		dropped: swap(cur.dropped),
		homonyms: new Set([...cur.homonyms].map(at)),
		judged: { ...cur.judged, homonym: new Set([...cur.judged.homonym].map(at)) },
	};
	const concepts = lib.concepts.map((c) => {
		const to = rn.get(c.name);
		return to ? { ...c, name: to, aliases: [...new Set([c.name, ...c.aliases])].filter((a) => a !== to).slice(0, 8) } : c;
	});
	return { lib: { concepts, links: lib.links.map((l) => ({ ...l, a: at(l.a), b: at(l.b) })) }, cur: out };
}

// ─── The questions ─────────────────────────────────────────────────────────

export const QUALITY_SYSTEM = [
	"You check a list of candidate concepts that a program pulled out of a student's course documents. The student will browse what survives as the concept list of the course and be quizzed on it, so a junk entry wastes their attention and a wrongly dropped one hides a real idea.",
	"A concept is a term of the subject a student could be asked to explain: 'cache miss', 'spatial locality', 'vertex shader'.",
	"Report only the candidates that are NOT good concepts, each with one verdict:",
	"- drop: a person's name (a lecturer, an author), a broken fragment of a word ('ment'), a generic everyday word that names no idea of the subject ('name', 'ratio', 'effect'), a phrase that is just slide wording ('handles tasks', 'reference card'), or a worked example's data ('dna sequence' in a lecture about memory layout).",
	"- merge: the same idea as another candidate in the list (a plural or repeated word like 'vertices vertex' is 'vertex'); give that other candidate's exact name in 'into'.",
	"Each line is a candidate, then '::' and the sentence of the course where it comes up. Use the sentence: a word that looks generic can be a real term there ('latency' in a systems course is a concept; 'latency' in a sentence about the lecture schedule is not).",
	"Example. Candidates: 'cache line', 'cache lines', 'prof andersson', 'ment', 'the slide', 'write back'. Answer: drop 'prof andersson' (reason 'a lecturer'), drop 'ment' ('broken word'), drop 'the slide' ('slide wording'), merge 'cache lines' into 'cache line' ('plural'). 'write back' stays: it is a cache policy.",
	"Keep anything you are unsure about: leave it out of your answer. Most lists are mostly good; an answer that reports a third of the list is probably too harsh. Do not drop a term only because it is short, an acronym, Swedish or unfamiliar; do not merge ideas that are related but different ('cache' and 'cache miss' are two concepts).",
	"Use the candidates' exact spelling. Give a reason of at most six words.",
].join("\n");

export const HOMONYM_SYSTEM = [
	"Each name below is a concept name found in two or more courses, followed by the sentence each course uses it in. For each, decide whether the courses mean the same idea by it. If you say they differ, the app splits the name into one entry per course, so the student never reads one course's definition under another course's lesson.",
	"Answer same=false only when the meanings differ in kind: a C++ std::vector container versus a mathematical vector; 'kernel' as operating-system core versus a convolution kernel; 'bus' on a motherboard versus a bus in a network diagram.",
	"Answer same=true when it is the same idea taught at a different depth, with a different example, notation or emphasis ('cache' in a computer architecture course and in an operating systems course; 'graph' in two algorithm courses), and when one sentence is too thin to show a difference. When unsure, same=true: a wrongly merged name costs less than a wrongly split one, because the student can still find both.",
	"Judge from the sentences given, not from your own idea of what the word could mean in some other field.",
	"Answer every listed name, using its exact spelling.",
].join("\n");

/** A concept to define: the passages the courses give for it (each with its course), possibly none. */
export interface GlossItem { name: string; passages: { course: string; text: string }[] }

export const GLOSS_SYSTEM = [
	"You write the meaning of each course concept, so a student can tell concepts apart by what they mean, not by what they are called. Your sentence is what the student reads when they open the concept, and the app compares these sentences to find which concepts are the same idea or are related, so each one must say what is specific about its concept.",
	"For every concept write ONE definition in English, one or two sentences (at most 40 words): what it is and what it is for in this course. The passages are slide text, may be fragmentary, and may be Swedish or English. Use them when they say what the concept is.",
	"If the passages are missing, only repeat the name, or are too thin to define it, write the definition from your general knowledge of the course topic and set grounded to false. Never answer with the bare name. Say what makes the concept differ from a neighbouring one (an actuator drives a joint; an effector is the part that acts on the world).",
	"Example. Concept 'spatial locality', passage 'if address A is used, A+1 is likely next'. Good: 'The tendency of a program to use addresses near one it just used, which is why a cache loads a whole line at once.' Bad: 'Spatial locality is about locality in space.' (repeats the name) or 'An important concept in computer architecture.' (could be anything).",
	"A passage that is about several terms at once (a slide listing 'cache, TLB, register') does not define each of them: use it only for what it says of this one, and ground the rest in your own knowledge (grounded false).",
	"A name that is a symbol, a code identifier or an acronym: expand it and define the idea ('rrt: a sampling-based planner that grows a tree of reachable configurations'). A name you cannot place in the course topic: say what you do know, plainly, with grounded false; never invent a course-specific meaning.",
	"Never use the words 'concept', 'important', 'refers to' or 'is used in the field of'. Write in plain sentences with no markdown.",
	"Answer every concept, using its exact name.",
].join("\n");

const GLOSS_PASSAGE = 220;

/**
 * Is this text Swedish? No model: Swedish letters, or more words commoner in everyday Swedish than in English
 * (the same everyday lists the extractor uses; `sv`/`en` give a word's share, keyed as the extractor keys them).
 */
export function isSwedishText(text: string, freq: { sv: (w: string) => number; en: (w: string) => number }): boolean {
	const words = text.toLowerCase().match(/[a-zåäö]{3,}/g) ?? [];
	let sv = (text.match(/[åäö]/gi) ?? []).length, en = 0;
	for (const w of words) {
		const s = freq.sv(w), e = freq.en(w);
		if (s > e) sv++;
		else if (e > s) en++;
	}
	return sv > en;
}

/**
 * Does this concept name need an English equivalent beside it? The name is not English: å/ä/ö, or its words are clearly
 * commoner in everyday Swedish; failing both, the language of most documents it is a term of (rule 43). No model.
 */
export function needsEnglish(name: string, docLangs: readonly string[], freq: { sv: (w: string) => number; en: (w: string) => number }): boolean {
	if (/[åäö]/i.test(name)) return true;
	let en = 0, sv = 0;
	for (const w of name.toLowerCase().split(/\s+/)) { en += freq.en(w); sv += freq.sv(w); }
	if (sv > 2 * en) return true;
	if (en > 2 * sv) return false;
	return docLangs.length > 0 && docLangs.filter((l) => l === "sv").length * 2 > docLangs.length;
}

export const EN_SYSTEM = [
	"You give English study names to course terms. Each bulleted line is a key term from a course document, possibly Swedish, possibly a word form cut loose from its phrase. A student who studies in English sees your answer beside the original term and searches the web with it, so give the name a textbook or lecture would use.",
	"For every term give its standard English equivalent as a student would look it up (1 to 4 words, lowercase unless a proper noun): 'begriplighet' is 'comprehensibility'; 'flaskhals' is 'bottleneck'; 'minnesåtkomst' is 'memory access'.",
	"Answer an empty string when the term is already English, or is a code, acronym or name with no English counterpart ('tlb', 'ros', 'dijkstra'), and when you are not sure what it means. A wrong translation is worse than none.",
	"Translate the field's term, not the word: 'tråd' in a systems course is 'thread', not 'wire'; 'stack' stays 'stack'. If a cut-loose word form ('cache-minn') has a clear phrase, give the phrase's English ('cache memory').",
	"Never explain, never add a second option, never answer with the Swedish term again. Use the exact term as given.",
].join("\n");

/** Batches of not-yet-judged names, about 40 per prompt. */
export function englishPrompts(names: readonly string[], judged: ReadonlySet<string>, per = 40): Prompt[] {
	const todo = names.filter((n) => !judged.has(n));
	const out: Prompt[] = [];
	for (let i = 0; i < todo.length; i += per) {
		const part = todo.slice(i, i + per);
		out.push({ system: EN_SYSTEM, names: part, prompt: part.map((n) => `* ${n}`).join("\n") });
	}
	return out;
}

/** The answer only respells the name (hyphen, a dropped word): it adds nothing beside it. */
const sameTerm = (en: string, name: string) => {
	const w = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	const a = w(en), b = new Set(w(name));
	return a.join("") === [...b].join("") || a.join("") === w(name).join("") || a.every((x) => b.has(x));
};

/** One line per listed name; an answer that is the name itself, or too long to be a term, counts as "no English term". */
export function parseEnglish(raw: unknown, listed: ReadonlySet<string>): EnLine[] {
	const items = (raw as { terms?: unknown })?.terms;
	if (!Array.isArray(items)) return [];
	const out = new Map<string, EnLine>();
	for (const it of items) {
		if (typeof it !== "object" || it === null) continue;
		const { name, english } = it as Record<string, unknown>;
		if (typeof name !== "string" || !listed.has(name) || typeof english !== "string") continue;
		const text = english.replace(/\s+/g, " ").trim();
		out.set(name, { kind: "en", name, text: !text || text.length > 60 || sameTerm(text, name) ? "" : text });
	}
	return [...out.values()];
}

export const RENAME_SYSTEM = [
	"Each bulleted line is a concept of a course: its name as the program found it, then '::' and what the course says it is.",
	"Report only the concepts whose NAME is a bare symbol and not a word of the subject: a math variable or subscripted notation ('xobs', 'qgoal'), or a made-up code identifier ('numnodes').",
	"For each, give the plain term a student would use for that idea, 1 to 4 words, lowercase, the term the description itself uses or the standard one ('xobs' described as the obstacle region of the configuration space is 'obstacle region').",
	"Leave out, which is the usual case: a name that is a word or phrase of the subject even if clumsy; a language keyword, instruction, register, function or tool name (it is the term students meet in code); an accepted acronym ('tlb', 'rrt'); a name whose description does not say what it stands for. Never reword, expand or correct a name that is already words, and never invent a term the description does not support.",
	"Use the exact name as given.",
].join("\n");

/** Batches of not-yet-judged concepts, each with its meaning, about 40 per prompt. */
export function renamePrompts(items: readonly { name: string; gloss: string }[], judged: ReadonlySet<string>, per = 40): Prompt[] {
	const todo = items.filter((i) => !judged.has(i.name));
	const out: Prompt[] = [];
	for (let i = 0; i < todo.length; i += per) {
		const part = todo.slice(i, i + per);
		out.push({ system: RENAME_SYSTEM, names: part.map((p) => p.name), prompt: part.map((p) => `* ${p.name}${p.gloss ? ` :: ${p.gloss.replace(/\s+/g, " ").slice(0, 200)}` : ""}`).join("\n") });
	}
	return out;
}

/** Only listed names with a real new term (not the name again, not empty, short enough to be a term); anything else is ignored. */
export function parseRenames(raw: unknown, listed: ReadonlySet<string>): RenameLine[] {
	const items = (raw as { renames?: unknown })?.renames;
	if (!Array.isArray(items)) return [];
	const out = new Map<string, RenameLine>();
	for (const it of items) {
		if (typeof it !== "object" || it === null) continue;
		const { name, term } = it as Record<string, unknown>;
		if (typeof name !== "string" || !listed.has(name) || typeof term !== "string") continue;
		const to = term.replace(/\s+/g, " ").trim().toLowerCase();
		if (!/\p{L}/u.test(to) || to.length > 60 || to.split(" ").length > 5 || to === name.toLowerCase()) continue;
		out.set(name, { kind: "rename", name, to });
	}
	return [...out.values()];
}

/** Batches of not-yet-glossed concepts, about 25 per prompt. */
export function glossPrompts(items: readonly GlossItem[], judged: ReadonlySet<string>, per = 25): Prompt[] {
	const todo = items.filter((i) => !judged.has(i.name));
	const out: Prompt[] = [];
	for (let i = 0; i < todo.length; i += per) {
		const part = todo.slice(i, i + per);
		const body = part.map((it) => `* ${it.name}\n${it.passages.length ? it.passages.slice(0, 3).map((p) => `   [${p.course}] ${p.text.replace(/\s+/g, " ").slice(0, GLOSS_PASSAGE)}`).join("\n") : "   (no passage)"}`).join("\n");
		out.push({ system: GLOSS_SYSTEM, names: part.map((p) => p.name), prompt: body });
	}
	return out;
}

/** One gloss per listed name; empty text, the bare name, or a very short answer is dropped (asked again next time). */
export function parseGloss(raw: unknown, listed: ReadonlySet<string>): GlossLine[] {
	const items = (raw as { glosses?: unknown })?.glosses;
	if (!Array.isArray(items)) return [];
	const out = new Map<string, GlossLine>();
	for (const it of items) {
		if (typeof it !== "object" || it === null) continue;
		const { name, gloss, grounded } = it as Record<string, unknown>;
		if (typeof name !== "string" || !listed.has(name) || typeof gloss !== "string") continue;
		const text = gloss.replace(/\s+/g, " ").trim().slice(0, 400);
		if (text.length < 15 || text.toLowerCase() === name.toLowerCase()) continue;
		out.set(name, { kind: "gloss", name, text, source: grounded === false ? "model" : "passages" });
	}
	return [...out.values()];
}

export interface Prompt { system: string; prompt: string; folder?: string; names: string[]; /** Bridge prompts: the course of each listed concept. */ courseOf?: Record<string, string>; /** Pair prompts: the pairs asked, numbered from 1. */ pairs?: [string, string][] }

const line = (c: CourseConcept) => `- ${c.name}${c.gist ? ` :: ${c.gist.replace(/\s+/g, " ").slice(0, 140)}` : ""}`;

const chunks = <T>(xs: readonly T[], n: number): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
	return out;
};

/** One prompt per chunk of a course's not-yet-judged concepts. */
export function qualityPrompts(concepts: readonly CourseConcept[], titleOf: (folder: string) => string, judged: ReadonlySet<string>, per = 60): Prompt[] {
	const folders = [...new Set(concepts.map((c) => c.folder))];
	const out: Prompt[] = [];
	// A name taught in two courses is judged once (the verdict is per name).
	const placed = new Set<string>();
	for (const folder of folders) {
		const all = concepts.filter((c) => c.folder === folder);
		const fresh = all.filter((c) => !judged.has(c.name) && !placed.has(c.name));
		for (const c of fresh) placed.add(c.name);
		for (const part of chunks(fresh, per)) {
			out.push({ system: QUALITY_SYSTEM, folder, names: part.map((c) => c.name), prompt: `Course: ${titleOf(folder)}\nOther candidates of this course (for merging only): ${all.length - part.length}\n\nCandidates:\n${part.map(line).join("\n")}` });
		}
	}
	return out;
}

export interface QualityVerdict { name: string; verdict: "drop" | "merge"; into?: string; reason: string }

/** Only verdicts on listed names; a merge needs a real, different target. Anything else is ignored. */
export function parseQuality(raw: unknown, listed: ReadonlySet<string>, known: ReadonlySet<string>): QualityVerdict[] {
	const items = (raw as { verdicts?: unknown })?.verdicts;
	if (!Array.isArray(items)) return [];
	const out = new Map<string, QualityVerdict>();
	for (const it of items) {
		if (typeof it !== "object" || it === null) continue;
		const { name, verdict, into, reason } = it as Record<string, unknown>;
		if (typeof name !== "string" || !listed.has(name)) continue;
		const why = typeof reason === "string" ? reason.slice(0, 80) : "";
		if (verdict === "drop") out.set(name, { name, verdict: "drop", reason: why });
		else if (verdict === "merge" && typeof into === "string" && into !== name && known.has(into)) out.set(name, { name, verdict: "merge", into, reason: why });
	}
	return [...out.values()];
}

/** Names found in at least two courses, with what each course says, in small prompts. */
export function homonymPrompts(concepts: readonly CourseConcept[], titleOf: (folder: string) => string, judged: ReadonlySet<string>, per = 8): Prompt[] {
	const byName = new Map<string, CourseConcept[]>();
	for (const c of concepts) byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
	const shared = [...byName].filter(([name, cs]) => new Set(cs.map((c) => c.folder)).size >= 2 && !judged.has(name));
	return chunks(shared, per).map((part) => ({
		system: HOMONYM_SYSTEM,
		names: part.map(([n]) => n),
		prompt: part.map(([name, cs]) => `${name}\n${cs.map((c) => `  in ${titleOf(c.folder)}: ${c.gist.replace(/\s+/g, " ").slice(0, 160) || "(no sentence)"}`).join("\n")}`).join("\n\n"),
	}));
}

export function parseHomonyms(raw: unknown, listed: ReadonlySet<string>): { name: string; same: boolean }[] {
	const items = (raw as { names?: unknown })?.names;
	if (!Array.isArray(items)) return [];
	const out = new Map<string, boolean>();
	for (const it of items) {
		if (typeof it !== "object" || it === null) continue;
		const { name, same } = it as Record<string, unknown>;
		if (typeof name === "string" && listed.has(name) && typeof same === "boolean") out.set(name, same);
	}
	return [...out].map(([name, same]) => ({ name, same }));
}

/** How a bridge is stored among the written links (a kind-of is stored as part-of; same idea or overlap as related). */
export const linkTypeOfBridge = (t: ConceptBridgeType): ConceptLinkType => ({ contrast: "contrast", overlaps: "related", needs: "prerequisite", "kind-of": "part-of", "part-of": "part-of" } as const)[t];

/** And back, for the tree: what a stored link says about how two concepts relate. */
export const bridgeTypeOfLink = (t: ConceptLinkType | undefined): ConceptBridgeType => (t === "contrast" ? "contrast" : t === "prerequisite" ? "needs" : t === "part-of" ? "part-of" : "overlaps");
