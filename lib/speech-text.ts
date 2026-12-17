/**
 * Pure helpers for read-aloud (no browser globals, unit-tested in
 * tests/read-aloud.test.ts): voice choice, language detection, and turning
 * Markdown/LaTeX into text a speech engine can read.
 */

export type VoiceLike = { name: string; lang: string; default?: boolean; voiceURI?: string };

/** "en_US" / "EN-us" -> primary subtag "en". */
export function primaryLang(lang: string): string {
	return lang.replace(/_/g, "-").toLowerCase().split("-")[0] ?? "";
}

/** Higher = better. Natural neural voices > the app's local Piper voices > Online > Google > anything else
 *  (the old Windows voices David and Zira come last). */
function voiceRank(v: VoiceLike): number {
	if (/natural/i.test(v.name)) return 3;
	if ((v as { local?: boolean }).local) return 2.5;
	if (/online/i.test(v.name)) return 2;
	if (/google/i.test(v.name)) return 1;
	return 0;
}

/** Voices of one language, best first (stable within a rank). */
export function voicesForLang<T extends VoiceLike>(voices: readonly T[], lang: string): T[] {
	const want = primaryLang(lang);
	return voices
		.map((v, i) => ({ v, i }))
		.filter(({ v }) => primaryLang(v.lang) === want)
		.sort((a, b) => voiceRank(b.v) - voiceRank(a.v) || a.i - b.i)
		.map(({ v }) => v);
}

/**
 * Best voice for a BCP-47 language ("en", "sv", "en-GB"): Natural/Online,
 * then Google, then any voice of that language (an exact region match wins
 * within a rank), then the default voice, then the first voice.
 */
export function pickVoice<T extends VoiceLike>(voices: readonly T[], lang: string): T | null {
	const norm = lang.replace(/_/g, "-").toLowerCase();
	const ranked = voicesForLang(voices, lang);
	const first = ranked[0];
	if (first) {
		const best = voiceRank(first);
		const top = ranked.filter((v) => voiceRank(v) === best);
		return top.find((v) => v.lang.replace(/_/g, "-").toLowerCase() === norm) ?? first;
	}
	return voices.find((v) => v.default) ?? voices[0] ?? null;
}

const SV_WORDS = new Set(["och", "att", "är", "som", "för", "med", "på", "det", "inte", "av", "en", "ett", "till", "den", "har", "om", "jag", "kan", "ska", "vi", "de", "man", "från", "eller"]);
const EN_WORDS = new Set(["the", "and", "of", "to", "is", "in", "that", "for", "with", "it", "as", "on", "are", "this", "be", "by", "an", "or", "from", "which", "not", "have", "can"]);

/** "sv" or "en" by Swedish vs English function words plus å/ä/ö frequency. */
export function detectLang(text: string): "sv" | "en" {
	const words = text.toLowerCase().match(/[a-zåäöéü]+/g) ?? [];
	let sv = 0;
	let en = 0;
	for (const w of words) {
		if (SV_WORDS.has(w)) sv++;
		if (EN_WORDS.has(w)) en++;
	}
	const letters = text.replace(/[^\p{L}]/gu, "").length;
	const diacritics = (text.match(/[åäöÅÄÖ]/g) ?? []).length;
	// Each å/ä/ö counts like a function word once they exceed ~1% of letters.
	if (letters > 0) sv += diacritics >= 2 && diacritics / letters > 0.01 ? Math.round((diacritics / letters) * 100) : 0;
	return sv > en ? "sv" : "en";
}

const GREEK: Record<string, string> = {
	alpha: "alpha", beta: "beta", gamma: "gamma", delta: "delta", epsilon: "epsilon", varepsilon: "epsilon", zeta: "zeta",
	eta: "eta", theta: "theta", iota: "iota", kappa: "kappa", lambda: "lambda", mu: "mu", nu: "nu", xi: "xi", pi: "pi",
	rho: "rho", sigma: "sigma", tau: "tau", upsilon: "upsilon", phi: "phi", varphi: "phi", chi: "chi", psi: "psi", omega: "omega",
	Gamma: "capital gamma", Delta: "capital delta", Theta: "capital theta", Lambda: "capital lambda", Pi: "capital pi",
	Sigma: "capital sigma", Phi: "capital phi", Psi: "capital psi", Omega: "capital omega",
};
const SYMBOLS: Record<string, string> = {
	cdot: " times ", times: " times ", leq: " is at most ", le: " is at most ", geq: " is at least ", ge: " is at least ",
	neq: " is not equal to ", ne: " is not equal to ", approx: " is approximately ", infty: " infinity ", to: " to ",
	rightarrow: " to ", Rightarrow: " implies ", leftrightarrow: " if and only if ", in: " in ", sum: " sum ", prod: " product ",
	int: " integral ", partial: " partial ", nabla: " nabla ", pm: " plus or minus ", ldots: " ", cdots: " ", dots: " ",
};

const STYLE_CMD = /\\(?:text|mathrm|mathbf|mathbb|mathcal|operatorname|textbf|boldsymbol|vec|hat|bar)\s*\{([^{}]*)\}/g;
const ARG = String.raw`(\{[^{}]*\}|\\[A-Za-z]+|[^\s{}])`;
const unbrace = (a: string) => (a.startsWith("{") ? a.slice(1, -1) : a);

function superscript(base: string, raw: string): string {
	const e = unbrace(raw).trim();
	if (e === "2") return `${base} squared`;
	if (e === "3") return `${base} cubed`;
	if (/^(T|\\top|\\mathsf\{T\}|\\intercal)$/.test(e)) return `${base} transpose`;
	if (e === "-1") return /^[A-Z]$/.test(base.slice(-1)) ? `${base} inverse` : `${base} to the minus one`;
	if (e === "\\circ") return `${base} degrees`;
	return `${base} to the power ${e}`;
}

/** LaTeX body (no delimiters) -> speakable text, the way a teacher reads it aloud. Unknown commands are spoken by name. */
export function latexToSpeech(tex: string): string {
	let s = tex;
	// matrices: "the matrix with rows: a, b; c, d"
	s = s.replace(/\\begin\{([pbB]?matrix)\}([\s\S]*?)\\end\{\1\}/g, (_m, _k: string, body: string) => {
		const rows = body
			.split(/\\\\/)
			.map((r) => r.split("&").map((c) => latexToSpeech(c)).filter(Boolean).join(", "))
			.filter(Boolean);
		return ` the matrix with rows: ${rows.join("; ")} `;
	});
	s = s.replace(/\\left\s*\./g, "").replace(/\\right\s*\./g, "").replace(/\\(?:left|right|big|Big|bigg|Bigg)(?![A-Za-z])\s*/g, "");
	// norms and absolute values
	s = s.replace(/(?:\\\||\\Vert|\\lVert)([^|]*?)(?:\\\||\\Vert|\\rVert)/g, " the norm of $1 ");
	s = s.replace(/(?<!\\)\|([^|\n]+?)\|/g, " the absolute value of $1 ");
	// sums and products with bounds
	s = s.replace(new RegExp(String.raw`\\(sum|prod)\s*_\s*${ARG}\s*\^\s*${ARG}`, "g"), (_m, k: string, lo: string, hi: string) => ` the ${k === "sum" ? "sum" : "product"} from ${unbrace(lo)} to ${unbrace(hi)} of `);
	s = s.replace(new RegExp(String.raw`\\(sum|prod)\s*_\s*${ARG}`, "g"), (_m, k: string, lo: string) => ` the ${k === "sum" ? "sum" : "product"} over ${unbrace(lo)} of `);
	for (let i = 0; i < 3; i++) s = s.replace(STYLE_CMD, "$1");
	// powers and subscripts
	// A power followed at once by a letter, digit or Greek name ("A^{10}v", "x^{2}y") is a product: the spoken power is closed off
	// ("A to the power 10, times v") so the exponent is not heard as one number with what follows ("10v").
	s = s.replace(new RegExp(String.raw`([A-Za-z0-9)\]]?)\s*\^\s*${ARG}`, "g"), (m, base: string, e: string, offset: number, whole: string) => {
		const rest = whole.slice(offset + m.length);
		const g = /^\\([A-Za-z]+)/.exec(rest);
		const product = /^[A-Za-z0-9(]/.test(rest) || (g !== null && g[1]! in GREEK);
		return superscript(base, e) + (product ? ", times " : "");
	});
	s = s.replace(new RegExp(String.raw`(?<!\\)_\s*${ARG}`, "g"), (_m, a: string) => {
		const g = unbrace(a).trim();
		return ` sub ${/^[A-Za-z]{2,}$/.test(g) ? g.split("").join(" ") : g} `;
	});
	for (let i = 0; i < 4; i++) {
		s = s
			.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1 over $2")
			.replace(/\\sqrt\s*\{([^{}]*)\}/g, "square root of $1")
			.replace(STYLE_CMD, "$1");
	}
	s = s
		.replace(/\\([A-Za-z]+)/g, (_m, name: string) => ` ${GREEK[name] ?? SYMBOLS[name] ?? name} `)
		.replace(/\\[,;:! ]/g, " ")
		.replace(/\\([{}%&_#$])/g, "$1")
		.replace(/\\\\/g, " ")
		.replace(/[{}]/g, "")
		.replace(/=/g, " equals ")
		.replace(/\+/g, " plus ")
		.replace(/-/g, " minus ")
		.replace(/</g, " is less than ")
		.replace(/>/g, " is greater than ")
		.replace(/\//g, " over ")
		.replace(/\s+/g, " ")
		.trim();
	return s;
}

/**
 * Markdown (+ LaTeX) -> plain prose for speech: fenced code dropped, image and
 * link URLs dropped (text/alt kept), emphasis/heading/list/quote/table syntax
 * removed, `$x^2$` read as "x squared" without dollar signs.
 */
export function stripForSpeech(md: string): string {
	let s = md.replace(/\r\n?/g, "\n");
	s = s.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, " "); // fenced code
	s = s.replace(/^(```|~~~)[\s\S]*$/m, " "); // unterminated fence
	// LaTeX before emphasis so `_`/`*` inside math survive.
	s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_m, t: string) => ` ${latexToSpeech(t)} `);
	s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_m, t: string) => ` ${latexToSpeech(t)} `);
	s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_m, t: string) => ` ${latexToSpeech(t)} `);
	s = s.replace(/(?<![\\$\d])\$(?!\s)([^$\n]+?)(?<!\s)\$(?![\d$])/g, (_m, t: string) => latexToSpeech(t));
	s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1"); // images -> alt
	s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"); // links -> text
	s = s.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1"); // reference links
	s = s.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ""); // reference definitions
	s = s.replace(/<(https?:\/\/[^>]+)>/g, ""); // autolinks
	s = s.replace(/https?:\/\/\S+/g, ""); // bare URLs
	s = s.replace(/<\/?[A-Za-z][^>]*>/g, " "); // html tags
	s = s.replace(/^\s{0,3}#{1,6}\s+/gm, ""); // headings
	s = s.replace(/^\s*>+\s?/gm, ""); // quotes
	s = s.replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, ""); // list markers
	s = s.replace(/^\s*[-*_]{3,}\s*$/gm, ""); // hr
	s = s.replace(/^\s*\|?[\s:|-]*-{2,}[\s:|-]*$/gm, ""); // table separator rows
	s = s.replace(/\s*\|\s*/g, ", ").replace(/^, |, $/gm, ""); // table cells
	s = s.replace(/(\*\*|__)(.+?)\1/g, "$2");
	s = s.replace(/(?<![\w*])([*_])(?!\s)(.+?)(?<!\s)\1(?![\w*])/g, "$2");
	s = s.replace(/~~(.+?)~~/g, "$1");
	s = s.replace(/`([^`\n]+)`/g, "$1");
	s = s.replace(/\\([\\`*_{}\[\]()#+\-.!$|])/g, "$1"); // markdown escapes
	s = s.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n");
	return s.trim();
}

/**
 * Split text into pieces of at most `max` characters, at sentence boundaries
 * (then clause, then word boundaries for a monster sentence). Chromium cuts
 * off long utterances, so every piece stays well under ~1,500 chars.
 */
export function splitForSpeech(text: string, max = 1400): string[] {
	const out: string[] = [];
	let buf = "";
	const push = () => {
		const t = buf.trim();
		if (t) out.push(t);
		buf = "";
	};
	const sentences = text.split(/(?<=[.!?…:;])\s+|\n+/).filter((x) => x.trim());
	for (const sentence of sentences) {
		let rest = sentence.trim();
		while (rest.length > max) {
			let cut = rest.lastIndexOf(", ", max);
			if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
			if (cut < max / 2) cut = max;
			push();
			out.push(rest.slice(0, cut + 1).trim());
			rest = rest.slice(cut + 1).trim();
		}
		if (buf && buf.length + 1 + rest.length > max) push();
		buf = buf ? `${buf} ${rest}` : rest;
	}
	push();
	return out;
}
