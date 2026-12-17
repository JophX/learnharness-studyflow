import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-extract-scale-"));
const { extractConcepts, cleanHeading, numberedHeadings } = await import("../src/core/concept-extract.ts");

type ExtractDoc = Parameters<typeof extractConcepts>[0][number];

// A filler vocabulary of made-up technical words: "block N" ideas, each defined and used in its own pages.
const word = (i: number) => "zorb" + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26) % 26) + "ex";
function longDoc(ideas: number): ExtractDoc {
	const sections = Array.from({ length: ideas }, (_, i) => {
		const w = word(i);
		return { id: `s${i}`, title: `${i + 1}.1 The ${w} unit`, page: i + 1, text: [
			`A ${w} unit is a mechanism that moves charge between two plates.`,
			`The ${w} unit decides how fast the ${w} unit can settle. Every ${w} unit has a limit.`,
			`We measure the ${w} unit with a probe and compare the ${w} unit against the model.`,
		].join(" ") };
	});
	return { id: "book", folder: "f", lang: "en", sections };
}

describe("no fixed cap on concepts per document", () => {
	it("a document with four times the content yields about four times the concepts", () => {
		const small = extractConcepts([longDoc(60)]).concepts.length;
		const big = extractConcepts([longDoc(240)]).concepts.length;
		assert.ok(small >= 30, `small ${small}`);
		assert.ok(big > 40 * 3, `big ${big} must exceed the old cap by far`);
		assert.ok(big >= small * 3, `big ${big} vs small ${small}`);
	});
});

describe("headings are real titles only", () => {
	it("strips page numbers and dot leaders, keeps the section number", () => {
		assert.equal(cleanHeading("3.2 Branch prediction (page 41)"), "3.2 Branch prediction");
		assert.equal(cleanHeading("3.2 Branch prediction ........ 41"), "3.2 Branch prediction");
		assert.equal(cleanHeading("**Out-of-order execution**"), "Out-of-order execution");
	});
	it("junk headings carry no signal", () => {
		assert.equal(cleanHeading("Page 8 (page 8)"), null);
		assert.equal(cleanHeading("Page 8"), null);
		assert.equal(cleanHeading("sleep for N seconds (page 20)"), null);
		assert.equal(cleanHeading("the value is then written back to the register and, (page 9)"), null);
		assert.equal(cleanHeading("Contents"), null);
	});
	it("reads numbered titles out of a table of contents", () => {
		const toc = ["Contents", "1 Introduction ........ 3", "2.1 Pipelining ........ 9", "2.2 Out-of-order execution ........ 14", "some prose line here"].join("\n");
		const found = numberedHeadings(toc);
		assert.ok(found.includes("2.1 Pipelining") || found.includes("Pipelining"), found.join("|"));
		assert.ok(found.some((h) => /out-of-order execution/i.test(h)), found.join("|"));
	});
	it("a course book gets the terms of its section titles, and junk page titles name nothing", () => {
		const para = (t: string) => `${t} is central here. We return to ${t} in the exercises, and ${t} shows up in every benchmark.`;
		const book: ExtractDoc = {
			id: "book", folder: "f", lang: "en",
			sections: [
				{ id: "s0", title: "Contents", text: ["1 Introduction ........ 3", "2.1 Pipeline ........ 9", "2.2 Out-of-order execution ........ 14", "2.3 Branch prediction ........ 20"].join("\n") },
				{ id: "s1", title: "2.1 Pipeline (page 9)", text: para("The pipeline") + " The pipeline overlaps instructions. Each pipeline stage works on one instruction." },
				{ id: "s2", title: "2.2 Out-of-order execution (page 14)", text: para("Out-of-order execution") + " The processor starts out-of-order execution when operands are ready." },
				{ id: "s3", title: "2.3 Branch prediction (page 20)", text: para("Branch prediction") + " A branch prediction miss flushes the pipeline." },
				{ id: "s4", title: "Page 21", text: "Sleep for N seconds before the next run. The timer precision depends on the clock." },
			],
		};
		const names = extractConcepts([book]).concepts.map((c) => c.name);
		for (const want of ["pipeline", "out of order execution", "branch prediction"]) assert.ok(names.includes(want), `${want} missing from ${names.join(", ")}`);
		assert.ok(!names.some((n) => /^page \d|page 21/.test(n)), names.join(", "));
	});
});

describe("evidence survives", () => {
	it("a name the learner has evidence on stays a concept even when the text alone would not keep it", () => {
		const d: ExtractDoc = { id: "d", folder: "f", lang: "en", sections: [{ id: "s1", title: "", text: "A quokka flange is mentioned once in this long text about something else entirely, like the weather." }] };
		assert.ok(!extractConcepts([d]).concepts.some((c) => c.name === "quokka flange"));
		assert.ok(extractConcepts([d], { keep: ["quokka flange"] }).concepts.some((c) => c.name === "quokka flange"));
	});
	it("a held name keeps its spelling when the text writes it mostly in another inflection", () => {
		const t = "The potential fields guide the robot. Potential fields are summed. Each of the potential fields is a gradient. One potential field is enough. Potential fields again, and potential fields once more.";
		const d: ExtractDoc = { id: "d", folder: "f", lang: "en", sections: [{ id: "s1", title: "", text: t }] };
		const names = extractConcepts([d], { keep: ["potential field"] }).concepts.map((c) => c.name);
		assert.ok(names.includes("potential field"), names.join(", "));
	});
});
