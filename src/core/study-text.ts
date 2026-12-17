/**
 * Words for the study library: tokenizing, stopwords and the light stemming
 * that lets "matrices" find "matrix" and "egenvärden" find "egenvärde".
 * Pure and browser-safe: the reader highlights with the same rules the
 * server extracts with, so a highlighted term is always one the index knows.
 */

/** Standard function-word lists (English after the SMART/NLTK lists, Swedish after Snowball's), trimmed. */
const EN_STOP = new Set(`a about above after again against all almost also although always am among an and another any are around as at
be became because become been before being below between both but by can cannot could did do does doing done down during each either
else enough etc even ever every few first for from further get gets getting give given gives go goes going got had has have having he
her here hers herself him himself his how however i if in into is it its itself just last least less let like likely made make makes
making many may me might more most mostly much must my myself near need needs neither never next no nor not now of off often on once
one only onto or other others otherwise our ours ourselves out over own per perhaps quite rather really same see seen several shall she
should since so some such than that the their theirs them themselves then there therefore these they this those though through thus
to together too toward towards under until up upon us use used uses using very via was we well were what whatever when where whether
which while who whom whose why will with within without would yet you your yours yourself yourselves s t can't don't isn't it's let's
we'll we're that's there's here's what's i.e e.g eg ie vs say says said note notes recall recalls`.split(/\s+/));

const SV_STOP = new Set(`alla allt att av blev bli blir blivit de dem den denna deras dess dessa det detta dig din dina ditt du där då efter ej eller
en er era ert ett från för ha hade han hans har henne hennes hon honom hur här i icke ingen inom inte jag ju kan kunde man med mellan
men mig min mina mitt mot mycket ni nu när någon något några och om oss på samma sedan sig sin sina sitta själv skulle som så sådan
sådana sådant till under upp ut utan vad var vara varför varit varje vars vart vem vi vid vilka vilkas vilken vilket vår våra vårt än
är åt över också även bara då dvs t.ex ex kallas finns får ger gäller görs kommer ska skall eftersom därför alltså enligt sätt fall
nedan ovan denne medan dock både sådan per helt där nästan alltid aldrig mer mest bra dvs sen ganska också redan ännu`.split(/\s+/));

/**
 * Teaching boilerplate: words every course document uses about itself, never
 * a concept on their own. They may still sit inside a phrase ("worked example" is dropped,
 * "example" alone is dropped, but "loss function" survives).
 */
const BOILERPLATE = new Set(`example examples figure fig table slide slides lecture lectures page pages note notes chapter section sections
definition definitions theorem lemma proof corollary remark exercise exercises solution solutions answer answers question questions
problem problems result results case cases way ways thing things part parts step steps today week course student students reading
summary overview introduction recap goal goals idea ideas point points value values number numbers term terms line lines time times
fact facts kind kinds sort type types form forms order end start set general simple important main key new old good bad big small large
true false right left let show shows shown find found gives give method methods approach use model see following follows follow
corresponding respective particular certain specific
exempel figur tabell bild föreläsning sida anteckning kapitel avsnitt definition sats bevis övning övningar lösning svar fråga
problem resultat fall sätt del steg vecka kurs student sammanfattning översikt inledning introduktion repetition mål idé punkt värde tal antal term rad tid
typ form ordning slut start allmän enkel viktig ny gammal stor liten sann falsk visa följande metod modell se
motsvarande respektive viss vissa`.split(/\s+/));

export type StudyLang = "en" | "sv";

export function isStopword(word: string, lang: StudyLang | "any" = "any"): boolean {
	if (lang === "en") return EN_STOP.has(word);
	if (lang === "sv") return SV_STOP.has(word);
	return EN_STOP.has(word) || SV_STOP.has(word);
}

export function isBoilerplate(word: string): boolean {
	return BOILERPLATE.has(word);
}

/** "sv" or "en", by the share of each language's function words (and å/ä/ö). */
export function guessLang(text: string): StudyLang {
	const words = text.toLowerCase().match(/[a-zåäöé]+/g) ?? [];
	let sv = 0, en = 0;
	for (const w of words.slice(0, 4000)) {
		if (SV_STOP.has(w) && !EN_STOP.has(w)) sv++;
		else if (EN_STOP.has(w) && !SV_STOP.has(w)) en++;
	}
	const marks = (text.match(/[åäöÅÄÖ]/g) ?? []).length;
	return sv + marks / 4 > en ? "sv" : "en";
}

/** Word tokens with their character offsets, so a match can be highlighted in the original text. */
export interface Token {
	word: string;
	start: number;
	end: number;
}

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu;

export function tokens(text: string): Token[] {
	const out: Token[] = [];
	for (const m of text.matchAll(WORD)) {
		const word = m[0].replace(/['’]s$/u, "");
		if (!word) continue;
		out.push({ word: word.toLowerCase(), start: m.index!, end: m.index! + word.length });
	}
	return out;
}

const EN_IRREGULAR: Record<string, string> = {
	matrices: "matrix", vertices: "vertex", indices: "index", indexes: "index", analyses: "analysis", bases: "basis",
	hypotheses: "hypothesis", theses: "thesis", criteria: "criterion", phenomena: "phenomenon", data: "data", children: "child",
	axes: "axis", radii: "radius", foci: "focus", loci: "locus", spectra: "spectrum", maxima: "maximum", minima: "minimum",
	derivatives: "derivative", gaussians: "gaussian", series: "series", species: "species", means: "mean", lasso: "lasso",
};

/** English plural to singular: enough that a term and its plural are one concept; not a full stemmer. */
export function singularEn(word: string): string {
	// Own keys only: "constructor" is a word of C++ courses, and a plain object answers it with Object().
	if (Object.hasOwn(EN_IRREGULAR, word)) return EN_IRREGULAR[word]!;
	if (word.length <= 3 || /(ss|us|is|ous|ics)$/.test(word)) return word;
	if (/ies$/.test(word) && word.length > 4) return word.slice(0, -3) + "y";
	if (/(sses|shes|ches|xes|zes)$/.test(word)) return word.slice(0, -2);
	if (/s$/.test(word) && !/[aiu]s$/.test(word)) return word.slice(0, -1);
	return word;
}

/**
 * Swedish: the Snowball Swedish stemmer's step 1 (inflectional endings), with
 * the R1 region, which is what folds "egenvärden", "egenvärdet" and
 * "egenvärdena" onto "egenvärde"'s stem. Steps 2-3 (derivational) are left out
 * on purpose: they merge words a student keeps apart.
 */
const SV_VOWEL = /[aeiouyäåö]/;
const SV_STEP1 = ["heterna", "hetens", "anden", "andes", "andet", "arens", "arnas", "ernas", "heten", "heter", "ornas", "andet", "arna", "erna", "orna", "ande", "arne", "aste", "aren", "ades", "erns", "ade", "are", "ern", "ens", "ena", "het", "ast", "ad", "en", "ar", "er", "or", "as", "es", "at", "a", "e"];
function svR1(word: string): number {
	for (let i = 1; i < word.length; i++) {
		if (!SV_VOWEL.test(word[i]!) && SV_VOWEL.test(word[i - 1]!)) return Math.max(3, i + 1);
	}
	return word.length;
}
export function stemSv(word: string): string {
	const r1 = svR1(word);
	// Beyond Snowball: the neuter definite "-et" ("egenvärdet", "systemet"), but not "-het"/"-tet" ("enhet", "stabilitet").
	if (/[^th]et$/.test(word) && word.length - 2 >= r1) return word.slice(0, -2);
	for (const suffix of SV_STEP1) {
		if (word.endsWith(suffix) && word.length - suffix.length >= r1) return word.slice(0, -suffix.length);
	}
	if (word.endsWith("s") && word.length - 1 >= r1 && /[bcdfghjklmnoprtvy]s$/.test(word)) return word.slice(0, -1);
	return word;
}

/** The matching key of one word in a document of this language. */
export function wordKey(word: string, lang: StudyLang): string {
	return lang === "sv" ? stemSv(word) : singularEn(word);
}

/** The matching key of a whole phrase: what makes "Eigenvalues" and "eigenvalue" one concept. */
export function phraseKey(phrase: string, lang: StudyLang): string {
	return tokens(phrase).map((t) => wordKey(t.word, lang)).join(" ");
}

/**
 * The keys a phrase is found by. English keys always; the Swedish stem only for
 * Swedish material, because Swedish notes quote English terms ("egenvärde
 * (eigenvalue)") while an English document never needs Swedish endings
 * folded (and folding them there would make "linear" find "lines").
 */
export function keysOf(phrase: string, lang: StudyLang): string[] {
	const words = tokens(phrase).map((t) => t.word);
	const en = words.map(singularEn).join(" ");
	if (lang !== "sv") return [en];
	const sv = words.map(stemSv).join(" ");
	return sv === en ? [en] : [en, sv];
}
