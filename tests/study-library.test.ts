import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// The stores read LH_DATA_DIR at import (config.ts). scripts/test-safe.mjs sets it; if the file is run
// some other way, still never touch the real data folder.
if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-library-"));

const { guessLang, keysOf, singularEn, stemSv, tokens } = await import("../src/core/study-text.ts");
const { extractConcepts, findConceptSpans } = await import("../src/core/concept-extract.ts");
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const review = await import("../src/store/review.ts");
const concepts = { ...(await import("../src/store/concepts.ts")), conceptIndex: (await import("../src/server/learner-model.ts")).conceptIndex };
const { PATHS } = await import("../config.ts");

type ExtractDoc = Parameters<typeof extractConcepts>[0][number];
const doc = (id: string, lang: "en" | "sv", text: string, folder = "f"): ExtractDoc => ({ id, folder, lang, sections: [{ id: "s1", title: "", text }] });

describe("study-text", () => {
	it("singularEn folds plurals", () => {
		assert.equal(singularEn("matrices"), "matrix");
		assert.equal(singularEn("eigenvalues"), "eigenvalue");
		assert.equal(singularEn("boxes"), "box");
		assert.equal(singularEn("categories"), "category");
		assert.equal(singularEn("class"), "class");
		assert.equal(singularEn("analysis"), "analysis");
	});

	it("stemSv folds egenvärden onto the stem of egenvärde", () => {
		const base = stemSv("egenvärde");
		assert.equal(base, "egenvärd");
		assert.equal(stemSv("egenvärden"), base);
		assert.notEqual(stemSv("egenvektor"), base);
	});

	// BUG: src/core/study-text.ts SV_STEP1 (line ~70) has neither "ena" nor "et" (nor does Snowball): the
	// definite plural "egenvärdena" stems to "egenvärden" and "egenvärdet" stays "egenvärdet", while the
	// singular stems to "egenvärd". The doc comment above stemSv promises all three fold onto "egenvärde".
	for (const form of ["egenvärdena", "egenvärdet"]) {
		it(`stemSv folds ${form} onto the stem of egenvärde`, () => {
			assert.equal(stemSv(form), stemSv("egenvärde"));
		});
	}

	it("guessLang tells Swedish from English", () => {
		assert.equal(guessLang("Det här är en föreläsning om reglering av system och hur den påverkar stabiliteten."), "sv");
		assert.equal(guessLang("This is a lecture about the eigenvalues of a matrix and how they are used in practice."), "en");
		assert.equal(guessLang(""), "en");
	});

	it("keysOf gives a second (Swedish stem) key only for sv", () => {
		assert.equal(keysOf("egenvärden", "en").length, 1);
		const sv = keysOf("egenvärden", "sv");
		assert.equal(sv.length, 2);
		assert.equal(sv[1], stemSv("egenvärden"));
		assert.deepEqual(keysOf("Matrices", "en"), ["matrix"]);
	});

	it("tokens keeps offsets into the original text and drops a possessive", () => {
		const t = tokens("The matrix's rank, 3x3");
		assert.deepEqual(t.map((x) => x.word), ["the", "matrix", "rank", "3x3"]);
		assert.equal("The matrix's rank, 3x3".slice(t[1]!.start, t[1]!.end), "matrix");
	});
});

describe("termhood against everyday language", () => {
	// A small everyday list: "function" is ordinary (1 in 5,000 words), "eigenvalue" is not in it.
	const general = { en: new Map([["function", 2e-4], ["basis", 2e-4]]), sv: new Map<string, number>() };
	const filler = "Lorem ipsum dolor sit amet. ".repeat(400);
	const text = (lines: string[]) => [...lines, filler].join("\n");

	it("drops a lone everyday word the text never marks, and keeps it without the list", () => {
		const lines = ["A function T from Rn to Rm is a linear transformation when it keeps sums.", "The function maps vectors.", "Each function here is linear.", "Every function has a matrix.", "A function of two variables.", "The eigenvalue scales.", "An eigenvalue is a scalar. The eigenvalue of A.", "Each eigenvalue counts. The eigenvalue again."];
		const withList = extractConcepts([doc("a", "en", text(lines))], { general }).concepts.map((c) => c.name);
		const without = extractConcepts([doc("a", "en", text(lines))]).concepts.map((c) => c.name);
		assert.equal(withList.includes("function"), false, `got ${withList.join(", ")}`);
		assert.ok(withList.includes("eigenvalue"), "a word the list does not know is a subject word");
		assert.ok(without.includes("function"), `without a list the loose definition still lets it in: ${without.join(", ")}`);
	});

	it("keeps an everyday word that a sentence defines exactly, with or without a complement", () => {
		for (const def of ["A basis is a set of independent vectors.", "A basis of Rn is a set of n independent vectors."]) {
			const out = extractConcepts([doc("b", "en", text([def, "The basis spans.", "Pick a basis.", "This basis is nice.", "Each basis vector."]))], { general }).concepts.map((c) => c.name);
			assert.ok(out.includes("basis"), `"${def}": got ${out.join(", ")}`);
		}
	});

	it("does not take one word cut out of a longer bold phrase as marked (**ordinary least squares** is not 'ordinary')", () => {
		const g = { en: new Map([["ordinary", 2.5e-5]]), sv: new Map<string, number>() };
		const out = extractConcepts([doc("o", "en", text(["This is called **ordinary least squares** (OLS).", "An ordinary fit.", "The ordinary way."]))], { general: g }).concepts.map((c) => c.name);
		assert.equal(out.includes("ordinary"), false, `got ${out.join(", ")}`);
		const two = extractConcepts([doc("p", "en", text(["The **covariance matrix of X** is symmetric.", "A covariance matrix.", "Each covariance matrix."]))], { general: g }).concepts.map((c) => c.name);
		assert.ok(two.includes("covariance matrix"), `a two-word lead still counts: ${two.join(", ")}`);
	});

	it("keeps an everyday word in bold", () => {
		const out = extractConcepts([doc("c", "en", text(["The **function** is the key object.", "A function maps.", "The function again.", "Each function."]))], { general }).concepts.map((c) => c.name);
		assert.ok(out.includes("function"), `got ${out.join(", ")}`);
	});

	it("the real everyday list knows common words in both languages, by the extractor's keys", async () => {
		const { generalFrequencies } = await import("../src/store/general-words.ts");
		const g = generalFrequencies();
		assert.ok((g.en.get("function") ?? 0) > 1e-6, "function is everyday English");
		assert.ok((g.en.get("product") ?? 0) > (g.en.get("function") ?? 0), "product is commoner than function");
		assert.equal(g.en.get("eigenvalue"), undefined);
		assert.equal(g.en.get("covariance"), undefined);
		assert.ok([...g.sv.keys()].length > 5000, "a Swedish list too");
	});
});

describe("Swedish inflected forms are not names (rule 43)", () => {
	const sv = (lines: string[]) => extractConcepts([doc("sv1", "sv", lines.join(" "))]).concepts.map((c) => c.name);
	it("names a term by its base form, not its genitive", () => {
		const out = sv(["Vi förstår **studieresultat** i kursen.", "De förväntade studieresultaten är tydliga.", "Vi förstår studieresultatens innebörd och studieresultatens mål.", "Kursens studieresultat är viktiga."]);
		assert.equal(out.some((n) => n.endsWith("resultatens")), false, out.join(", "));
		assert.ok(out.includes("studieresultat"), out.join(", "));
	});
	it("a term seen only as a genitive is not admitted under that form", () => {
		const out = sv(["Vi förstår studieresultatens innebörd.", "Studieresultatens betydelse är stor.", "Om studieresultatens mål och studieresultatens nytta.", "Studieresultatens plats i kursen."]);
		assert.equal(out.some((n) => /\w+ens$|\w+ets$/.test(n)), false, out.join(", "));
	});
});

describe("extractConcepts on small documents", () => {
	it("folds an acronym into its expansion", () => {
		const text = [
			"Principal component analysis (PCA) reduces the dimension of data.",
			"Principal component analysis finds the directions of largest variance.",
			"Principal component analysis is a method for dimension reduction. PCA is fast.",
			"PCA projects the data on the leading components.",
		].join("\n");
		const out = extractConcepts([doc("a", "en", text), doc("b", "en", "We apply principal component analysis to images. Principal component analysis (PCA) works well.")]);
		const c = out.concepts.find((x) => x.name === "principal component analysis");
		assert.ok(c, `no concept; got ${out.concepts.map((x) => x.name).join(", ")}`);
		assert.ok(c.aliases.includes("PCA"), `aliases: ${c.aliases}`);
		assert.ok(c.keys.includes("pca"), `keys: ${c.keys}`);
		assert.equal(out.concepts.some((x) => x.name === "pca"), false, "PCA must not be a concept of its own");
	});

	it("an acronym is one document's shorthand: it never matches in another document", () => {
		const a = doc("a", "en", [
			"Principal component analysis (PCA) reduces the dimension of data.",
			"Principal component analysis finds the directions of largest variance.",
			"Principal component analysis is a method for dimension reduction. PCA is fast.",
		].join("\n"));
		const b = doc("b", "en", "We apply principal component analysis to images. Principal component analysis (PCA) works well.");
		const other = doc("c", "en", "A pca board is a printed circuit assembly. The pca is soldered. Another pca follows.");
		const c = extractConcepts([a, b, other]).concepts.find((x) => x.name === "principal component analysis");
		assert.ok(c, "concept found");
		assert.equal(c.occurrences.some((o) => o.doc === "c"), false, "PCA in an unrelated document is not this concept");
		assert.ok(c.occurrences.some((o) => o.doc === "a"));
	});

	it("links a Swedish gloss to the English term used elsewhere (same-as)", () => {
		const sv = doc("sv1", "sv", [
			"Ett egenvärde (eigenvalue) beskriver hur en matris skalar en egenvektor.",
			"Egenvärden räknas ut ur det karakteristiska polynomet. Ett egenvärde är en rot till polynomet.",
			"Varje egenvärde hör ihop med minst en egenvektor.",
			"Egenvärdena avgör stabiliteten hos systemet.",
		].join("\n\n"), "reg");
		const en = doc("en1", "en", [
			"An eigenvalue of a matrix A is a number such that Av = lambda v. Each eigenvalue has an eigenvector.",
			"The eigenvalue decides how the eigenvector is scaled. Every eigenvalue can be computed from the characteristic polynomial.",
			"Eigenvalues of a symmetric matrix are real. The eigenvalue problem is central.",
		].join("\n\n"), "lin");
		const out = extractConcepts([sv, en]);
		const link = out.links.find((l) => l.type === "same-as" && [l.a, l.b].sort().join("|") === ["egenvärde", "eigenvalue"].sort().join("|"));
		assert.ok(link, `links: ${JSON.stringify(out.links.map((l) => [l.a, l.type, l.b]))}; concepts: ${out.concepts.map((c) => c.name)}`);
	});

	it("finds a contrast link in 'L1 regularization vs L2 regularization'", () => {
		const text = [
			"L1 regularization vs L2 regularization: L1 regularization gives sparse weights.",
			"L2 regularization shrinks weights. L1 regularization vs L2 regularization is a common question.",
			"We compare L1 regularization vs L2 regularization on the same data.",
		].join("\n");
		const out = extractConcepts([doc("r", "en", text)]);
		const link = out.links.find((l) => l.type === "contrast");
		assert.ok(link, `links: ${JSON.stringify(out.links.map((l) => [l.a, l.type, l.b]))}; concepts: ${out.concepts.map((c) => c.name)}`);
		assert.deepEqual([link.a, link.b].sort(), ["l1 regularization", "l2 regularization"]);
	});

	it("makes a part a prerequisite of the phrase that contains it", () => {
		const text = [
			"A matrix is a rectangular array of numbers. Every matrix has a rank.",
			"The covariance matrix collects the covariances. The covariance matrix is symmetric.",
			"A covariance matrix is a matrix. Each covariance matrix is positive semidefinite.",
			"The matrix is multiplied by a vector. The matrix acts on vectors.",
		].join("\n");
		const out = extractConcepts([doc("m", "en", text)]);
		const link = out.links.find((l) => l.type === "prerequisite" && l.a === "matrix" && l.b === "covariance matrix");
		assert.ok(link, `links: ${JSON.stringify(out.links.map((l) => [l.a, l.type, l.b]))}; concepts: ${out.concepts.map((c) => c.name)}`);
	});

	it("does not take the letters of an equation for concepts (ATA, pi sigma)", () => {
		// The page heading of a PDF is its first line, here an equation: that heading credit must not rescue it.
		const text = [
			"The normal equations solve least squares. With A = [1 1; 1 2] we get ATA = [2 3; 3 5] and ATb = (3, 5).",
			"The determinant of ATA is 1, so ATA is invertible. Solving ATA x = ATb gives the least squares solution.",
			"The normal equation is the condition for a minimum. Each normal equation is linear. The normal equation has a unique solution. ATA is symmetric.",
			"The density is 1/(sqrt(2 pi sigma^2)) exp(-x^2 / (2 sigma^2)) and pi sigma^2 = 3.1 for sigma = 1.",
		].join("\n");
		const lsq = { id: "s1", title: "A = [1 1; 1 2] and ATA = [2 3; 3 5]", text };
		const out = extractConcepts([{ id: "m", folder: "f", lang: "en", sections: [lsq] }]);
		const names = out.concepts.map((c) => c.name);
		assert.equal(names.includes("ata"), false, `concepts: ${names}`);
		assert.equal(names.includes("atb"), false, `concepts: ${names}`);
		assert.equal(names.includes("pi sigma"), false, `concepts: ${names}`);
		assert.ok(names.includes("normal equation"), `the real term stays; concepts: ${names}`);
	});

	it("reads a phrase that a PDF line break cuts in two", () => {
		// PDF text keeps the page's line breaks: "called a square" / "matrix".
		const text = [
			"A matrix with the same number of rows and columns is called a square",
			"matrix. Only a square",
			"matrix has a determinant, and every square",
			"matrix has a trace. The determinant of a square",
			"matrix is a number.",
		].join("\n");
		const out = extractConcepts([doc("w", "en", text)]);
		const c = out.concepts.find((x) => x.name === "square matrix");
		assert.ok(c, `concepts: ${out.concepts.map((x) => x.name)}`);
	});

	it("is deterministic", () => {
		const docs = [doc("m", "en", "A matrix is an array. The covariance matrix is symmetric. A covariance matrix is a matrix. Each covariance matrix is nice.")];
		assert.deepEqual(extractConcepts(docs), extractConcepts(docs));
	});
});

describe("findConceptSpans", () => {
	it("finds a plural by the singular key", () => {
		const text = "Both eigenvalues are real.";
		const spans = findConceptSpans(text, "en", new Map([["eigenvalue", "eigenvalue"]]));
		assert.equal(spans.length, 1);
		assert.equal(text.slice(spans[0]!.start, spans[0]!.end), "eigenvalues");
		assert.equal(spans[0]!.name, "eigenvalue");
	});

	it("finds the Swedish plural for a Swedish key, but not in English text", () => {
		const text = "Alla egenvärden är reella.";
		const keys = new Map(keysOf("egenvärde", "sv").map((k) => [k, "egenvärde"] as [string, string]));
		const spans = findConceptSpans(text, "sv", keys);
		assert.deepEqual(spans.map((s) => text.slice(s.start, s.end)), ["egenvärden"]);
		assert.equal(findConceptSpans(text, "en", keys).length, 0);
	});

	for (const word of ["Egenvärdena", "Egenvärdet"]) {
		it(`finds the Swedish definite form ${word}`, () => {
			const keys = new Map(keysOf("egenvärde", "sv").map((k) => [k, "egenvärde"] as [string, string]));
			assert.equal(findConceptSpans(`${word} är reella.`, "sv", keys).length, 1);
		});
	}

	it("prefers the longest phrase and does not overlap", () => {
		const text = "The covariance matrix is symmetric.";
		const spans = findConceptSpans(text, "en", new Map([["covariance matrix", "covariance matrix"], ["matrix", "matrix"]]));
		assert.deepEqual(spans.map((s) => text.slice(s.start, s.end)), ["covariance matrix"]);
	});
});

// ─── The library, on the sample documents ───────────────────────────────────

const FIXTURES = path.join(import.meta.dirname, "fixtures", "study-library");
const read = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));

describe("library on the sample documents", () => {
	const docs: Record<string, Awaited<ReturnType<typeof library.addDocument>>> = {};
	let lib: ReturnType<typeof library.libraryConcepts>;
	let extractMs = 0;

	before(async () => {
		const la = ensureFolder("Linear Algebra");
		const ml = ensureFolder("Machine Learning");
		const reg = ensureFolder("Reglerteknik");
		const stat = ensureFolder("Statistics");
		const add = async (key: string, folder: string, file: string) => (docs[key] = await library.addDocument({ folder, fileName: file, bytes: read(file) }));
		await add("la", la, "Linear Algebra - Lecture notes 1-4.pdf");
		await add("mlpdf", ml, "ML - Lecture 5 slides.pdf");
		await add("mlpptx", ml, "ML - Lecture 6 slides.pptx");
		await add("reg", reg, "Reglerteknik - Föreläsning 3.pdf");
		await add("stat", stat, "Statistics - Week 2 notes.docx");
		await add("note", la, "My notes - eigen stuff.md");
		(await import("./judge-shared.ts")).judgeSharedSame();
		const t = performance.now();
		lib = library.libraryConcepts();
		extractMs = performance.now() - t;
		console.log(`# libraryConcepts() over ${Object.keys(docs).length} documents: ${extractMs.toFixed(0)} ms, ${lib.concepts.length} concepts, ${lib.links.length} links`);
	});

	it("reads every file as the right kind", () => {
		assert.equal(docs.la!.kind, "pdf");
		assert.equal(docs.mlpdf!.kind, "pdf");
		assert.equal(docs.mlpptx!.kind, "pptx");
		assert.equal(docs.reg!.kind, "pdf");
		assert.equal(docs.stat!.kind, "docx");
		assert.equal(docs.note!.kind, "md");
	});

	it("cuts sections: a slide each, a page each", async () => {
		for (const d of Object.values(docs)) assert.ok(d.sections > 0, `${d.title}: no sections`);
		assert.equal(docs.mlpptx!.sections, 7);
		const { convertPdf } = await import("../src/agent/subagents/pdf-ops.ts");
		for (const key of ["la", "mlpdf", "reg"]) {
			const pdf = await convertPdf(new Uint8Array(read(docs[key]!.fileName!)));
			assert.equal(pdf.kind, "converted", `${key}: ${pdf.kind}`);
			if (pdf.kind !== "converted") continue;
			const textPages = pdf.pages.filter((p) => p.kind === "text").length;
			assert.equal(docs[key]!.sections, textPages, `${key}: ${docs[key]!.sections} sections vs ${textPages} text pages`);
			assert.deepEqual(library.docSections(docs[key]!.id).map((s) => s.page), pdf.pages.filter((p) => p.kind === "text").map((p) => p.number));
		}
	});

	it("guesses the language", () => {
		assert.equal(docs.reg!.lang, "sv");
		for (const k of ["la", "mlpdf", "mlpptx", "stat", "note"]) assert.equal(docs[k]!.lang, "en", `${k} lang`);
	});

	it("counts words", () => {
		for (const k of ["la", "mlpdf", "mlpptx", "reg", "stat"]) assert.ok(docs[k]!.words > 300, `${k}: ${docs[k]!.words} words`);
		assert.ok(docs.note!.words > 0);
	});

	it("keeps the original, the sections and a Markdown copy on disk", () => {
		for (const d of Object.values(docs)) {
			assert.ok(library.docFile(d.id), `${d.title}: original missing`);
			assert.ok(fs.existsSync(library.docTextPath(d.id)));
			assert.equal(library.docSections(d.id).length, d.sections);
		}
		assert.equal(library.listDocs().length, 6);
	});

	it("finds the course concepts", () => {
		const names = lib.concepts.map((c) => c.name);
		for (const want of ["eigenvalue", "eigenvector", "covariance matrix", "gradient descent", "principal component analysis"]) {
			assert.ok(names.includes(want), `missing "${want}"; got: ${names.join(", ")}`);
		}
	});

	it("never says two concepts each need the other, and no formula letters are concepts", () => {
		const pre = new Set(lib.links.filter((l) => l.type === "prerequisite").map((l) => `${l.a}\u0000${l.b}`));
		const twoWay = [...pre].filter((k) => { const [a, b] = k.split("\u0000"); return pre.has(`${b}\u0000${a}`); });
		assert.deepEqual(twoWay.map((k) => k.replace("\u0000", " <-> ")), []);
		const names = lib.concepts.map((c) => c.name);
		for (const junk of ["ata", "atb", "xtx", "pi sigma"]) assert.equal(names.includes(junk), false, `"${junk}" is a formula, not a concept`);
	});

	it("keeps everyday words out unless the text marks them, and keeps subject words and their phrases", () => {
		const names = lib.concepts.map((c) => c.name);
		// Everyday English and Swedish at an everyday rate (weirdness 10-270 on these samples).
		for (const word of ["function", "product", "square", "entry", "score", "expected", "växer", "koppling"]) {
			assert.equal(names.includes(word), false, `"${word}" is everyday vocabulary here, not a concept`);
		}
		// Subject words stay, including everyday-looking ones the text defines or glosses.
		for (const word of ["matrix", "vector", "basis", "variance", "transformation", "regression", "feedback", "eigenvalue", "egenvärde"]) {
			assert.ok(names.includes(word), `missing "${word}"`);
		}
		// The precise phrases built on the everyday words stay.
		for (const phrase of ["dot product", "square matrix", "loss function", "gaussian noise", "transfer function"]) {
			assert.ok(names.includes(phrase), `missing "${phrase}"`);
		}
	});

	it("a phrase does not make its own words prerequisites of each other's neighbours (maximal mentions)", () => {
		const pre = lib.links.filter((l) => l.type === "prerequisite" && !/in the name/.test(l.how)).map((l) => `${l.a} -> ${l.b}`);
		// "covariance matrix" on every statistics page used to read as "covariance" and "matrix" used together.
		// ("matrix -> variance" is not listed: the notes do say "the diagonal holds the variances and the matrix is symmetric", a bare use of both, and that pair sits on the 0.5 RefD threshold.)
		for (const wrong of ["matrix -> covariance", "eigenvalue -> covariance"]) assert.equal(pre.includes(wrong), false, `${wrong} in ${pre.join("; ")}`);
		assert.ok(pre.includes("variance -> covariance"), `variance -> covariance missing: ${pre.join("; ")}`);
		assert.ok(pre.includes("eigenvalue -> covariance matrix"), "the real one stays (PCA diagonalises the covariance matrix)");
	});

	it("searches the library by meaning: inflections, phrases, and the idea's other name", async () => {
		const { searchLibrary } = await import("../src/server/library-search.ts");
		const r = searchLibrary("eigenvalues");
		assert.ok(r.concepts.some((c) => c.exact && c.name === "eigenvalue"), "the idea itself is named");
		assert.ok(r.twins.includes("egenvärde"), `twins ${r.twins}`);
		assert.ok(r.hits.length >= 6, `${r.hits.length} hits`);
		const swedish = r.hits.filter((h) => h.via === "egenvärde");
		assert.ok(swedish.length >= 1 && swedish.every((h) => h.folderTitle === "Reglerteknik"), "the Swedish lecture is found through egenvärde");
		const english = r.hits.filter((h) => !h.via);
		assert.ok(english.length >= 4 && new Set(english.map((h) => h.folderTitle)).size >= 3, "English pages in three courses");
		// The marks point at the words found.
		for (const h of r.hits.slice(0, 8)) for (const [a, b] of h.marks) assert.match(h.snippet.slice(a, b).toLowerCase(), /^(eigenvalue|egenvärde)/, `${h.snippet} [${a},${b}]`);
		// A phrase: the words together rank first.
		const g = searchLibrary("gradient descent");
		assert.match(g.hits[0]!.snippet.toLowerCase(), /gradient descent/);
		assert.equal(g.hits[0]!.folderTitle, "Machine Learning");
		// Swedish inflection: "egenvärdena" finds "egenvärden" and "egenvärde".
		assert.ok(searchLibrary("egenvärdena").hits.some((h) => !h.via && h.folderTitle === "Reglerteknik"));
		assert.deepEqual(searchLibrary("   ").hits, []);
		assert.deepEqual(searchLibrary("quaternion").hits, []);
	});

	it("sees eigenvalue in at least four documents", () => {
		const c = lib.concepts.find((x) => x.name === "eigenvalue")!;
		const inDocs = new Set(c.occurrences.map((o) => o.doc));
		assert.ok(inDocs.size >= 4, `eigenvalue occurs in ${inDocs.size} documents`);
	});

	it("links the Swedish egenvärde to eigenvalue", () => {
		const link = lib.links.find((l) => l.type === "same-as" && ((l.a === "egenvärde" && l.b === "eigenvalue") || (l.a === "eigenvalue" && l.b === "egenvärde")));
		assert.ok(link, `same-as links: ${JSON.stringify(lib.links.filter((l) => l.type === "same-as").map((l) => [l.a, l.b]))}`);
	});

	it("caches the library concepts until the library changes", () => {
		assert.equal(library.libraryConcepts(), lib);
	});

	it("measures extraction time", () => {
		console.log(`# extraction time (fresh, 6 documents): ${extractMs.toFixed(0)} ms`);
		assert.ok(extractMs < 60_000);
	});

	describe("notes and documents", () => {
		const text = "# Eigen basics\n\nAn eigenvalue scales an eigenvector.\n\n## Examples\n\nThe identity matrix has eigenvalue 1.\n\n## Warnings\n\nNot every matrix is diagonalizable.\n";
		let note: ReturnType<typeof library.saveNote>;

		it("saveNote refuses a new note with no title and no text", () => {
			const before = library.listDocs().length;
			assert.throws(() => library.saveNote({ folder: "Scratch", title: "  ", text: "\n " }), /empty/);
			assert.equal(library.listDocs().length, before);
		});

		it("saveNote cuts sections at the headings", () => {
			note = library.saveNote({ folder: "Scratch", title: "My eigen note", text });
			assert.equal(note.kind, "note");
			assert.equal(note.sections, 3);
			assert.deepEqual(library.docSections(note.id).map((s) => s.title), ["Eigen basics", "Examples", "Warnings"]);
			assert.equal(library.noteSource(note.id), text);
			assert.equal(library.getDoc(note.id)?.folder, "scratch");
		});

		it("saveNote with an id edits the same note", () => {
			const edited = library.saveNote({ id: note.id, folder: "scratch", title: "My eigen note", text: "# Only\n\nOne section." });
			assert.equal(edited.id, note.id);
			assert.equal(edited.sections, 1);
			assert.equal(edited.addedAt, note.addedAt);
			assert.throws(() => library.saveNote({ id: "abcdef123456", folder: "scratch", title: "x", text: "y" }), /No such note/);
			note = edited;
		});

		it("updateDoc moves it to another folder and renames it", () => {
			const moved = library.updateDoc(note.id, { folder: "Second Folder", title: "Renamed" });
			assert.equal(moved?.folder, "second-folder");
			assert.equal(library.getDoc(note.id)?.title, "Renamed");
			assert.equal(library.listDocs("second-folder").length, 1);
			assert.equal(library.updateDoc("nonexistent1", { title: "x" }), null);
		});

		it("reassignFolder moves every document of a folder", () => {
			assert.equal(library.reassignFolder("second-folder", "scratch"), 1);
			assert.equal(library.getDoc(note.id)?.folder, "scratch");
			assert.equal(library.reassignFolder("second-folder", "scratch"), 0);
		});

		it("deleteDoc removes the row and every file", () => {
			const files = [library.docTextPath(note.id), path.join(PATHS.data, "library", "text", `${note.id}.json`), path.join(PATHS.data, "library", "text", `${note.id}.note.md`)];
			for (const f of files) assert.ok(fs.existsSync(f), `${f} should exist first`);
			assert.equal(library.deleteDoc(note.id), true);
			assert.equal(library.getDoc(note.id), null);
			for (const f of files) assert.equal(fs.existsSync(f), false, `${f} should be gone`);
			assert.equal(library.deleteDoc(note.id), false);
		});

		it("deleteDoc of an uploaded file removes the original too", async () => {
			const d = await library.addDocument({ folder: "scratch", fileName: "tmp.md", bytes: new TextEncoder().encode("# T\n\ntext") });
			const original = library.docFile(d.id)!.file;
			assert.ok(fs.existsSync(original));
			library.deleteDoc(d.id);
			assert.equal(fs.existsSync(original), false);
		});
	});

	describe("refusals", () => {
		it("unzip throws on a malformed buffer", () => {
			assert.throws(() => library.unzip(Buffer.from("this is not a zip file at all, just text")), /not a zip/);
			assert.throws(() => library.unzip(Buffer.alloc(0)), /not a zip/);
			const good = Buffer.from(fs.readFileSync(path.join(FIXTURES, "Statistics - Week 2 notes.docx")));
			const broken = Buffer.from(good);
			broken.writeUInt32LE(0, broken.readUInt32LE(broken.length - 22 + 16)); // wreck the central directory signature
			assert.throws(() => library.unzip(broken), /broken zip/);
		});

		it("unzip reads a real docx", () => {
			const files = library.unzip(Buffer.from(fs.readFileSync(path.join(FIXTURES, "Statistics - Week 2 notes.docx"))));
			assert.ok(files.has("word/document.xml"));
		});

		it("extractText refuses a .doc with a clear message", async () => {
			await assert.rejects(library.extractText(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]), "old.doc"), /\.doc files are not supported.*PDF, PPTX or DOCX/);
		});

		it("extractText refuses a broken pptx/docx and binary junk", async () => {
			await assert.rejects(library.extractText(new Uint8Array([1, 2, 3, 4]), "x.pptx"), /PPTX file could not be opened/);
			await assert.rejects(library.extractText(new Uint8Array([0, 1, 2, 3]), "x.txt"), /binary/);
		});

		it("extractText refuses a program or archive even when its bytes look like text, and takes LaTeX and code", async () => {
			const text = new TextEncoder().encode("Eigenvalues of a square matrix.");
			await assert.rejects(library.extractText(text, "virus.exe"), /\.exe files cannot be added/);
			await assert.rejects(library.extractText(text, "notes.zip"), /\.zip files cannot be added/);
			assert.equal((await library.extractText(text, "lecture.tex")).kind, "txt");
			assert.equal((await library.extractText(text, "lab.py")).kind, "txt");
			assert.equal((await library.extractText(text, "README")).kind, "txt", "no ending is read as text");
		});

		it("addDocument has no size cap, only free disk: a file the disk cannot hold is refused plainly", async () => {
			await assert.rejects(library.addDocument({ folder: "scratch", fileName: "big.txt", bytes: { length: Number.MAX_SAFE_INTEGER / 4 } as unknown as Uint8Array }), /Not enough disk space: .*needs about .* free/);
		});
	});
});

// ─── Review (ts-fsrs) and the concept index ─────────────────────────────────

describe("review and concept state", () => {
	it("a Good grade schedules the next review in the future", async () => {
		const now = new Date();
		const r = await review.gradeConcept("review good", 3, now);
		assert.ok(new Date(r.due).getTime() > now.getTime(), `due ${r.due} vs now ${now.toISOString()}`);
		assert.equal(r.reps, 1);
		assert.equal(r.lastGrade, 3);
		// One Good is not solid (the student review: "one Good makes an idea solid"): FSRS expects about 2 days.
		assert.equal(review.reviewHeld("review good")?.held, "learning");
	});

	it("solid needs FSRS to expect three weeks: spaced Goods get there, a fresh Good does not", async () => {
		const day = 86_400_000;
		const t0 = new Date(Date.now() - 40 * day);
		let at = t0;
		const states: string[] = [];
		for (let i = 0; i < 4; i++) {
			const r = await review.gradeConcept("spaced goods", 3, at);
			states.push(review.reviewHeld("spaced goods")!.held);
			at = new Date(r.due);
		}
		assert.equal(states[0], "learning");
		assert.equal(states.at(-1), "solid", states.join(" > "));
		assert.ok(states.indexOf("solid") >= 2, `solid after ${states.indexOf("solid") + 1} recalls: ${states.join(" > ")}`);
	});

	it("'done today' is the grades since midnight, so a reload keeps it", async () => {
		const { reviewQueue } = await import("../src/server/library.ts");
		const before = reviewQueue().today;
		await review.gradeConcept("done today a", 3);
		await review.gradeConcept("done today b", 1);
		await review.gradeConcept("done yesterday", 3, new Date(Date.now() - 2 * 86_400_000));
		assert.equal(reviewQueue().today, before + 2);
		assert.equal(review.gradedToday(), before + 2);
	});

	it("an Again grade makes the concept shaky", async () => {
		await review.gradeConcept("review shaky", 1);
		assert.equal(review.reviewHeld("review shaky")?.held, "shaky");
		assert.equal(review.reviewOf("review shaky")?.lapses, 0, "a first Again on a new card is not yet a lapse");
	});

	it("Hard is learning, and so is a first Easy", async () => {
		await review.gradeConcept("review hard", 2);
		await review.gradeConcept("review easy", 4);
		assert.equal(review.reviewHeld("review hard")?.held, "learning");
		assert.equal(review.reviewHeld("review easy")?.held, "learning");
	});

	it("a graded concept with no course is no review item: background and loose names never enter the queue", async () => {
		const { reviewQueue } = await import("../src/server/library.ts");
		await review.gradeConcept("review no course", 1);
		const q = reviewQueue();
		assert.ok(![...q.due, ...q.coming, ...q.fading].some((d) => d.name === "review no course"));
	});

	it("days until an exam count calendar days, whatever the hour", async () => {
		const { daysUntil } = await import("../src/core/study-dates.ts");
		assert.equal(daysUntil("2026-11-15", new Date(2026, 10, 5, 8, 0)), 10);
		assert.equal(daysUntil("2026-11-15", new Date(2026, 10, 5, 23, 59)), 10, "late evening is still 10 days, not 9 or 11");
		assert.equal(daysUntil("2026-11-05", new Date(2026, 10, 5, 12, 0)), 0);
		assert.equal(daysUntil("2026-11-06", new Date(2026, 10, 5, 12, 0)), 1);
		assert.equal(daysUntil("2026-11-04", new Date(2026, 10, 5, 12, 0)), -1);
		assert.ok(Number.isNaN(daysUntil("soon")));
	});

	it("the concept index state follows the newest grade", async () => {
		const t0 = new Date(Date.now() - 3 * 86_400_000);
		await review.gradeConcept("state follows", 1, t0);
		assert.equal(concepts.conceptIndex([]).get("state follows")?.state, "shaky");
		await review.gradeConcept("state follows", 3, new Date(t0.getTime() + 86_400_000));
		assert.equal(concepts.conceptIndex([]).get("state follows")?.state, "learning");
		await review.gradeConcept("state follows", 1, new Date(t0.getTime() + 2 * 86_400_000));
		const c = concepts.conceptIndex([]).get("state follows")!;
		assert.equal(c.state, "shaky");
		assert.equal(c.review?.reps, 3);
		// FSRS counts a lapse only when a card in the Review state is forgotten; this one is still in learning steps.
		assert.equal(c.review?.lapses, 0);
	});
});

describe("typed concept links", () => {
	it("a prerequisite shows as 'needs' on the later concept and 'leads-to' on the earlier", () => {
		concepts.addLink("matrix", "eigenvalue", "an eigenvalue is defined on a matrix", "prerequisite", "you");
		const index = concepts.conceptIndex([]);
		const onEigen = index.get("eigenvalue")!.links.find((l) => l.other === "matrix" && l.type === "prerequisite");
		const onMatrix = index.get("matrix")!.links.find((l) => l.other === "eigenvalue" && l.type === "prerequisite");
		assert.equal(onEigen?.role, "needs");
		assert.equal(onMatrix?.role, "leads-to");
		assert.equal(onEigen?.source, "you");
		assert.equal(onEigen?.how, "an eigenvalue is defined on a matrix");
	});

	it("pathTo lists the prerequisite before the target", () => {
		concepts.addLink("vector", "matrix", "a matrix is made of vectors", "prerequisite", "you");
		const index = concepts.conceptIndex([]);
		const names = concepts.pathTo("eigenvalue", index).map((c) => c.name);
		assert.ok(names.indexOf("matrix") >= 0 && names.indexOf("matrix") < names.indexOf("eigenvalue"), names.join(" > "));
		assert.ok(names.indexOf("vector") < names.indexOf("matrix"), names.join(" > "));
		assert.equal(names[names.length - 1], "eigenvalue");
	});

	it("pathTo follows the same idea under another name: egenvärde needs what eigenvalue needs", () => {
		concepts.addLink("egenvärde", "eigenvalue", "the Swedish name", "same-as", "you");
		const index = concepts.conceptIndex([]);
		const names = concepts.pathTo("egenvärde", index).map((c) => c.name);
		assert.ok(names.includes("matrix") && names.includes("vector"), names.join(" > "));
		assert.equal(names[names.length - 1], "egenvärde");
		assert.equal(names.includes("eigenvalue"), false, `the twin is the same step: ${names.join(" > ")}`);
	});

	it("pathTo survives a cycle", () => {
		concepts.addLink("ring a", "ring b", "x", "prerequisite", "you");
		concepts.addLink("ring b", "ring c", "y", "prerequisite", "you");
		concepts.addLink("ring c", "ring a", "z", "prerequisite", "you");
		const names = concepts.pathTo("ring a", concepts.conceptIndex([])).map((c) => c.name);
		assert.deepEqual([...names].sort(), ["ring a", "ring b", "ring c"]);
	});

	// src/store/concepts.ts push(): the dedup key and the removed-set key are the unordered pair, but a
	// prerequisite is directional. Removing a wrongly directed link and writing the reverse hides the reverse.
	it("a prerequisite written the other way round after a removal shows", () => {
		concepts.addLink("flip a", "flip b", "wrong way", "prerequisite", "you");
		concepts.removeLink("flip a", "flip b", "prerequisite");
		concepts.addLink("flip b", "flip a", "right way", "prerequisite", "you");
		const l = concepts.conceptIndex([]).get("flip a")?.links.find((x) => x.other === "flip b" && x.type === "prerequisite");
		assert.equal(l?.role, "needs");
		assert.equal(l?.how, "right way");
	});

	// Same cause: with two opposite written prerequisites the older wins, not the newest decision.
	it("a later opposite prerequisite replaces the earlier one", () => {
		concepts.addLink("opp a", "opp b", "first", "prerequisite", "you");
		concepts.addLink("opp b", "opp a", "second", "prerequisite", "you");
		const l = concepts.conceptIndex([]).get("opp a")?.links.find((x) => x.other === "opp b" && x.type === "prerequisite");
		assert.equal(l?.how, "second");
	});

	it("removeLink hides it, and the path no longer goes through it", () => {
		concepts.removeLink("matrix", "eigenvalue", "prerequisite");
		const index = concepts.conceptIndex([]);
		assert.equal(index.get("eigenvalue")?.links.some((l) => l.other === "matrix" && l.type === "prerequisite"), false);
		assert.equal(index.get("matrix")?.links.some((l) => l.other === "eigenvalue" && l.type === "prerequisite") ?? false, false);
		assert.deepEqual(concepts.pathTo("eigenvalue", index).map((c) => c.name).filter((n) => n === "matrix"), []);
	});

	it("a link added after a removal brings it back", () => {
		concepts.addLink("matrix", "eigenvalue", "again", "prerequisite", "you");
		const l = concepts.conceptIndex([]).get("eigenvalue")!.links.find((x) => x.other === "matrix" && x.type === "prerequisite");
		// storedLinks keeps the newest decision per pair, but the removed set is built from all removed lines
		assert.ok(l, "re-added link should show");
	});

	it("an unknown link type is stored untyped", () => {
		concepts.addLink("x1", "y1", "free text", "bogus" as never, "you");
		const l = concepts.conceptIndex([]).get("x1")!.links[0]!;
		assert.equal(l.type, undefined);
		assert.equal(l.role, "related");
	});
});

describe("deepen reply parsing (server/library.ts)", { skip: process.env.LH_SKIP_SERVER_LIBRARY === "1" }, () => {
	it("parses a fenced reply and drops what is malformed", async () => {
		const { parseDeepenReply } = await import("../src/server/library.ts");
		const reply = 'Sure!\n```json\n{"concepts":[{"name":"eigenvalue","aliases":["egenvärde",3],"definition":"d"},{"name":" "},{"nope":1}],"links":[{"a":"matrix","b":"eigenvalue","type":"prerequisite","how":"h"},{"a":"x","b":"y","type":"bogus","how":"h"}]}\n```';
		const out = parseDeepenReply(reply);
		assert.deepEqual(out.concepts, [{ name: "eigenvalue", aliases: ["egenvärde"], definition: "d" }]);
		assert.deepEqual(out.links, [{ a: "matrix", b: "eigenvalue", type: "prerequisite", how: "h" }]);
		assert.throws(() => parseDeepenReply("no json here"), /No JSON object/);
		assert.throws(() => parseDeepenReply("{ not json }"), /does not parse/);
		assert.throws(() => parseDeepenReply('{"concepts":[]}'), /"concepts" and "links"/);
	});
});


describe("learning path and study next (server/library.ts)", { skip: process.env.LH_SKIP_SERVER_LIBRARY === "1" }, () => {
	it("a path lists what the concept needs first, each with a place to read it, ending at the concept", async () => {
		const { learningPath } = await import("../src/server/library.ts");
		concepts.addLink("covariance", "covariance matrix", "a covariance matrix collects covariances", "prerequisite", "you");
		const p = learningPath("covariance matrix");
		assert.ok(p, "a path");
		const names = p.steps.map((s) => s.name);
		assert.equal(names[names.length - 1], "covariance matrix");
		assert.ok(names.indexOf("covariance") >= 0 && names.indexOf("covariance") < names.length - 1, names.join(" > "));
		const cov = p.steps.find((s) => s.name === "covariance")!;
		assert.equal(cov.why?.for, "covariance matrix");
		assert.equal(cov.why?.source, "you");
		assert.ok(p.steps.every((s) => s.read === null || (s.read.doc && s.read.section)), "read points at a document section");
		assert.equal(learningPath("no such concept anywhere"), null);
	});

	it("a step held under its other name counts as held (egenvärde via eigenvalue)", async () => {
		const { learningPath } = await import("../src/server/library.ts");
		await review.gradeConcept("eigenvalue", 3);
		const p = learningPath("egenvärde")!;
		const step = p.steps.find((s) => s.name === "egenvärde")!;
		assert.equal(step.heldAs, "eigenvalue");
		assert.ok(p.held >= 1);
	});

	it("study next suggests ideas not held yet, with reasons, one slot per idea", async () => {
		const { studyNext } = await import("../src/server/library.ts");
		const next = studyNext(6);
		assert.ok(next.length > 0);
		const names = next.map((x) => x.name);
		assert.equal(names.includes("eigenvalue"), false, "eigenvalue is held");
		assert.equal(names.includes("egenvärde"), false, "held under its English name");
		for (const x of next) assert.ok(x.reasons.length > 0, x.name);
		assert.deepEqual([...next].sort((a, b) => b.score - a.score).map((x) => x.name), names, "best first");
	});
});

describe("why two concepts connect (server/library.ts)", { skip: process.env.LH_SKIP_SERVER_LIBRARY === "1" }, () => {
	it("finds a route across courses, each hop chained and explained", async () => {
		const { connectionRoute } = await import("../src/server/library.ts");
		const r = connectionRoute("principal component analysis", "egenvärde");
		assert.ok(r, "a route");
		assert.equal(r.hops[0]!.from, "principal component analysis");
		assert.equal(r.hops[r.hops.length - 1]!.to, "egenvärde");
		for (let i = 1; i < r.hops.length; i++) assert.equal(r.hops[i]!.from, r.hops[i - 1]!.to, "hops chain");
		for (const h of r.hops) assert.ok(h.how.length > 0 && h.source.length > 0);
		assert.ok(r.hops.some((h) => h.role === "same-as"), "crosses the language by the same-as link");
	});

	it("two names of one idea are 'the same idea'; unknown names give null", async () => {
		const { connectionRoute } = await import("../src/server/library.ts");
		assert.equal(connectionRoute("eigenvalue", "egenvärde")?.strength, "same idea");
		assert.equal(connectionRoute("eigenvalue", "no such thing"), null);
	});
});

describe("scanned PDFs: kept, then read", { skip: process.env.LH_SKIP_SERVER_LIBRARY === "1" }, () => {
	const scanned = path.join(import.meta.dirname, "fixtures", "scanned", "Signals - scanned handout.pdf");

	it("a PDF that is only images is accepted, with its pages kept as scanned sections", async () => {
		const doc = await library.addDocument({ folder: ensureFolder("Signals"), fileName: path.basename(scanned), bytes: fs.readFileSync(scanned) });
		assert.equal(doc.kind, "pdf");
		const secs = library.docSections(doc.id);
		assert.deepEqual(secs.map((s) => [s.page, s.scanned, s.text]), [[1, true, ""], [2, true, ""]]);
		assert.match(doc.notice ?? "", /scan/i);
	});

	it("parses '## Page N' blocks, only for the pages asked for", async () => {
		const { parseTranscription, transcribeQuestion } = await import("../src/server/library.ts");
		const out = parseTranscription("Here you go.\n## Page 1\n# Title\nText one.\n\n## Page 2\nText two.\n## Page 9\nnot asked", [1, 2]);
		assert.deepEqual([...out.entries()], [[1, "# Title\nText one."], [2, "Text two."]]);
		assert.match(transcribeQuestion([1, 2]), /Pages 1, 2/);
	});

	it("filling the pages clears the notice and their concepts join the library", async () => {
		const doc = library.listDocs().find((d) => d.title.startsWith("Signals"))!;
		const filled = library.fillScannedPages(doc.id, new Map([
			[1, "# The Fourier transform\n\nThe **Fourier transform** writes a signal as a sum of sinusoids. A system is stable when all poles of the transfer function lie in the left half plane."],
			[2, "# Convolution\n\nConvolution in time is multiplication in frequency. The impulse response is the inverse **Fourier transform** of the transfer function."],
		]));
		assert.ok(filled);
		assert.equal(filled.notice, undefined);
		assert.ok(filled.words > 30);
		assert.equal(library.docSections(doc.id).some((s) => s.scanned), false);
		const names = library.libraryConcepts().concepts.map((c) => c.name);
		assert.ok(names.includes("fourier transform"), names.join(", "));
	});
});

describe("rawLibraryConcepts disk cache", () => {
	it("writes the extraction to mind/ and a restart reads it back instead of recomputing", () => {
		const first = library.rawLibraryConcepts();
		const file = path.join(PATHS.data, "mind", "library-concepts.cache.json");
		assert.ok(fs.existsSync(file));
		const disk = JSON.parse(fs.readFileSync(file, "utf8")) as { value: unknown };
		assert.deepEqual(disk.value, JSON.parse(JSON.stringify(first)));
	});
});

describe("extraction cache version", () => {
	it("concept-extract.ts changed: bump EXTRACT_CACHE_VERSION in store/library.ts, then update this hash", () => {
		const src = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "core", "concept-extract.ts"), "utf8").replace(/\r\n/g, "\n");
		assert.equal(crypto.createHash("sha1").update(src).digest("hex"), "171412c5c1afe49b9c62eb611b1c674240e3b28a");
		assert.equal(library.EXTRACT_CACHE_VERSION, "2");
	});
});
