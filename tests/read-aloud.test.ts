import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { latexToSpeech, detectLang, pickVoice, splitForSpeech, stripForSpeech, voicesForLang } from "../lib/speech-text.ts";
import { browserRecognitionLang, whisperContext, whisperQuery } from "../components/dictation.tsx";
import type { DictationLanguage } from "../src/core/dictation.ts";

const V = (name: string, lang: string, def = false) => ({ name, lang, default: def });

describe("pickVoice", () => {
	const voices = [
		V("Microsoft David - English (United States)", "en-US", true),
		V("Microsoft Zira - English (United States)", "en-US"),
		V("Google UK English Female", "en-GB"),
		V("Microsoft Sofie Online (Natural) - Swedish (Sweden)", "sv-SE"),
		V("Microsoft Aria Online (Natural) - English (United States)", "en-US"),
		V("Microsoft Mattias Online (Natural) - Swedish (Sweden)", "sv-SE"),
	];
	test("prefers Natural/Online voices of the language", () => {
		assert.equal(pickVoice(voices, "en")?.name, "Microsoft Aria Online (Natural) - English (United States)");
		assert.equal(pickVoice(voices, "sv")?.name, "Microsoft Sofie Online (Natural) - Swedish (Sweden)");
	});
	test("Natural beats plain Online, Online beats Google, Google beats local", () => {
		assert.equal(pickVoice([V("A Online", "en-US"), V("B Natural", "en-US")], "en")?.name, "B Natural");
		assert.equal(pickVoice([V("Google US English", "en-US"), V("Microsoft Zira", "en-US"), V("C Online", "en-US")], "en")?.name, "C Online");
		assert.equal(pickVoice([V("Microsoft Zira", "en-US"), V("Google US English", "en-US")], "en")?.name, "Google US English");
	});
	test("a local Piper voice beats the old Windows voices, but not Edge's Natural ones", () => {
		const piperSv = { name: "Lisa (local)", lang: "sv", local: true, default: false };
		const piperEn = { name: "Lessac (local)", lang: "en", local: true, default: false };
		// This PC: only David, Mark, Zira. Swedish must not fall back to an English voice when Piper has one.
		const pc = [V("Microsoft David - English (United States)", "en-US", true), V("Microsoft Zira - English (United States)", "en-US"), piperEn, piperSv];
		assert.equal(pickVoice(pc, "sv")?.name, "Lisa (local)");
		assert.equal(pickVoice(pc, "en")?.name, "Lessac (local)");
		assert.equal(pickVoice([...voices, piperEn, piperSv], "sv")?.name, "Microsoft Sofie Online (Natural) - Swedish (Sweden)");
		assert.equal(pickVoice([V("C Online", "en-US"), piperEn], "en")?.name, "Lessac (local)");
	});
	test("any voice of the language, else the default, else the first", () => {
		assert.equal(pickVoice([V("Zira", "en-US"), V("Hedvig", "sv-SE")], "sv")?.name, "Hedvig");
		assert.equal(pickVoice([V("Zira", "en-US"), V("Dave", "en-US", true)], "fr")?.name, "Dave");
		assert.equal(pickVoice([V("Zira", "en-US"), V("Dave", "en-US")], "fr")?.name, "Zira");
		assert.equal(pickVoice([], "en"), null);
	});
	test("exact region wins within a rank; underscore tags work", () => {
		const vs = [V("X Natural US", "en-US"), V("Y Natural GB", "en-GB")];
		assert.equal(pickVoice(vs, "en-GB")?.name, "Y Natural GB");
		assert.equal(pickVoice([V("Android", "en_US")], "en")?.name, "Android");
	});
	test("voicesForLang lists best first", () => {
		assert.deepEqual(voicesForLang(voices, "en").map((v) => v.lang), ["en-US", "en-GB", "en-US", "en-US"]);
		assert.equal(voicesForLang(voices, "en")[0]?.name, "Microsoft Aria Online (Natural) - English (United States)");
	});
});

describe("detectLang", () => {
	test("English", () => {
		assert.equal(detectLang("The eigenvalue of a matrix tells how much its eigenvector is stretched."), "en");
	});
	test("Swedish", () => {
		assert.equal(detectLang("Egenvärdet för en matris är det som talar om hur mycket egenvektorn sträcks."), "sv");
		assert.equal(detectLang("Det är inte så att vi kan lösa det här på ett enkelt sätt."), "sv");
	});
	test("empty and symbols fall back to English", () => {
		assert.equal(detectLang(""), "en");
		assert.equal(detectLang("x^2 + y^2 = 1"), "en");
	});
});

describe("stripForSpeech", () => {
	test("removes dollar signs and keeps the formula", () => {
		const out = stripForSpeech("The area is $x^2$ and $$y = \\frac{a}{b}$$ done.");
		assert.ok(out.includes("x squared"));
		assert.ok(!out.includes("$"));
		assert.ok(out.includes("a over b"));
	});
	test("prices are not math", () => {
		assert.equal(stripForSpeech("It costs $5 and then $10."), "It costs $5 and then $10.");
	});
	test("latex commands become words", () => {
		const out = stripForSpeech("Let $\\lambda \\leq \\sqrt{2}\\cdot\\pi$.");
		assert.equal(out, "Let lambda is at most square root of 2 times pi.");
	});
	test("links keep text, images keep alt, URLs vanish", () => {
		const out = stripForSpeech("See [the notes](https://example.com/a) and ![a plot](img/p.png). Also https://x.org/y.");
		assert.equal(out, "See the notes and a plot. Also");
		assert.ok(!out.includes("http"));
	});
	test("headings, emphasis, lists, quotes, code", () => {
		const md = "# Title\n\n**Bold** and *italic* and `code`.\n\n- one\n- two\n1. three\n\n> quoted\n\n```py\nprint(1)\n```\nAfter.";
		const out = stripForSpeech(md);
		assert.ok(!/[#*`>]/.test(out), out);
		assert.ok(!out.includes("print"));
		for (const w of ["Title", "Bold", "italic", "code", "one", "two", "three", "quoted", "After."]) assert.ok(out.includes(w), w);
	});
	test("snake_case words are left alone", () => {
		assert.equal(stripForSpeech("use some_var_name here"), "use some_var_name here");
	});
	test("table pipes become pauses", () => {
		const out = stripForSpeech("| a | b |\n|---|---|\n| 1 | 2 |");
		assert.ok(!out.includes("|") && !out.includes("---"), out);
		assert.ok(out.includes("a, b") && out.includes("1, 2"), out);
	});
});

describe("latexToSpeech (spoken like a teacher)", () => {
	const cases: [string, string][] = [
		["x^2", "x squared"], ["x^3", "x cubed"], ["x^{n}", "x to the power n"], ["x^n", "x to the power n"],
		["A^{-1}", "A inverse"], [String.raw`\mathbf{A}^{-1}`, "A inverse"], ["x^{-1}", "x to the minus one"], ["A^T", "A transpose"], [String.raw`A^{\top}`, "A transpose"],
		["x_i", "x sub i"], ["x_{ij}", "x sub i j"],
		["a=b+c-d", "a equals b plus c minus d"], ["a<b", "a is less than b"], ["a>b", "a is greater than b"], ["a/b", "a over b"],
		[String.raw`a\cdot b`, "a times b"], [String.raw`a\times b`, "a times b"],
		[String.raw`\begin{pmatrix}a & b\\c & d\end{pmatrix}`, "the matrix with rows: a, b; c, d"],
		[String.raw`\mathbf{v}`, "v"], [String.raw`\|v\|`, "the norm of v"], ["|x|", "the absolute value of x"],
		[String.raw`\sum_{i=1}^{n} x_i`, "the sum from i equals 1 to n of x sub i"],
		[String.raw`\frac{x^2}{2}`, "x squared over 2"], [String.raw`\foo`, "foo"],
	];
	for (const [tex, want] of cases) test(tex, () => assert.equal(latexToSpeech(tex), want));
	test("never leaves a backslash", () => assert.ok(!latexToSpeech(String.raw`\weird{q} \alpha_1^2`).includes("\\")));
});

describe("splitForSpeech", () => {
	test("short text stays one piece", () => {
		assert.deepEqual(splitForSpeech("Hello there. General Kenobi."), ["Hello there. General Kenobi."]);
	});
	test("long text is cut at sentence boundaries under the limit", () => {
		const sentence = "This is a fairly ordinary sentence about matrices. ";
		const text = sentence.repeat(100);
		const parts = splitForSpeech(text, 1400);
		assert.ok(parts.length > 1);
		for (const p of parts) {
			assert.ok(p.length <= 1400, `${p.length}`);
			assert.ok(p.endsWith("."), p.slice(-20));
		}
		assert.equal(parts.join(" "), text.trim());
	});
	test("one giant sentence is still cut", () => {
		const parts = splitForSpeech("word ".repeat(1000).trim(), 1400);
		assert.ok(parts.length > 1);
		for (const p of parts) assert.ok(p.length <= 1400);
		assert.equal(parts.join(" ").split(" ").length, 1000);
	});
});

describe("whisperQuery (local dictation)", () => {
	test("the chosen language is used as chosen, never detected", () => {
		assert.equal(whisperQuery("en"), "lang=en");
		assert.equal(whisperQuery("sv-SE" as DictationLanguage), "lang=sv");
		assert.equal(whisperQuery("de"), "lang=de");
	});
});

describe("whisperContext (the course whose terms Whisper expects)", () => {
	test("takes the folder or document from the page", () => {
		assert.equal(whisperContext("/folder/reglerteknik", ""), "&folder=reglerteknik");
		assert.equal(whisperContext("/doc/d_12ab", "?q=pol"), "&doc=d_12ab");
		assert.equal(whisperContext("/review", "?folder=machine-learning&x=1"), "&folder=machine-learning");
		assert.equal(whisperContext("/study", "?course=RT1101&doc=d_9"), "&doc=d_9");
		assert.equal(whisperContext("/", ""), "");
		assert.equal(whisperContext("/review", "?folder=a%26b"), "&folder=a%26b", "re-encoded");
	});
});

describe("browserRecognitionLang", () => {
	test("maps Deepgram codes to BCP-47", () => {
		assert.equal(browserRecognitionLang("en"), "en-US");
		assert.equal(browserRecognitionLang("sv"), "sv-SE");
		assert.equal(browserRecognitionLang("en-GB"), "en-GB");
	});
});

describe("a braced power is closed off before what follows (12 Nov)", () => {
	test("A^{10}v is not heard as 'ten-v'", () => {
		assert.equal(latexToSpeech("A^{10}v"), "A to the power 10, times v");
		assert.equal(stripForSpeech("Take $A^{10}v$ next."), "Take A to the power 10, times v next.");
	});
	test("other powers", () => {
		assert.equal(latexToSpeech("x^{2}y"), "x squared, times y");
		assert.equal(latexToSpeech("e^{i\\pi}"), "e to the power i pi");
		assert.equal(latexToSpeech("2^{n}"), "2 to the power n");
		assert.equal(latexToSpeech("x^{n}\\alpha"), "x to the power n, times alpha");
		assert.equal(latexToSpeech("x^2 + 1"), "x squared plus 1");
	});
});
