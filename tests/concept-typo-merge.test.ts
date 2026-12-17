import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { curate, curationFrom } from "../src/core/concept-curation.ts";
import type { IndexedConcept, LibraryConcepts } from "../src/core/concept-extract.ts";

const concept = (name: string, mentions: number, doc = "d1"): IndexedConcept => ({ name, keys: [name], aliases: [], docs: [{ doc, score: 1 }], occurrences: [{ doc, section: "s", count: mentions, defines: false, snippet: name }] });
const lib = (...cs: IndexedConcept[]): LibraryConcepts => ({ concepts: cs, links: [] });
const course = (doc: string) => (doc === "d3" ? "c2" : "c1");
const names = (l: LibraryConcepts) => l.concepts.map((c) => c.name);

describe("typo merge at read time", () => {
	it("folds a rare slip into the well-attested spelling and keeps it as an alias", () => {
		const out = curate(lib(concept("sensor fission", 2), concept("sensor fusion", 13)), course, curationFrom([]));
		assert.deepEqual(names(out), ["sensor fusion"]);
		assert.ok(out.concepts[0]!.aliases.includes("sensor fission"));
	});
	it("leaves two well-attested names a word apart alone", () => {
		const out = curate(lib(concept("global occupancy grid", 4), concept("local occupancy grid", 5)), course, curationFrom([]));
		assert.equal(out.concepts.length, 2);
	});
	it("leaves digit differences, other courses and short names alone", () => {
		assert.equal(curate(lib(concept("layer 1 normal", 1), concept("layer 2 normal", 30)), course, curationFrom([])).concepts.length, 2);
		assert.equal(curate(lib(concept("sensor fission", 1), concept("sensor fusion", 30, "d3")), course, curationFrom([])).concepts.length, 2);
		assert.equal(curate(lib(concept("graph", 1), concept("grape", 30)), course, curationFrom([])).concepts.length, 2);
	});
	it("a pair judged different stays two", () => {
		const cur = curationFrom([{ kind: "dup", name: "sensor fission", other: "sensor fusion", same: false }]);
		assert.equal(curate(lib(concept("sensor fission", 2), concept("sensor fusion", 13)), course, cur).concepts.length, 2);
	});
});
