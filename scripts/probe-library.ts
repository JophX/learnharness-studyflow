// Probe: import the sample library (tests/fixtures/study-library) into LH_DATA_DIR and print concepts and links.
// LH_DATA_DIR=<throwaway dir> node node_modules/tsx/dist/cli.mjs scripts/probe-library.ts [concept]
import * as fs from "node:fs";
import * as path from "node:path";
const dir = process.env.LH_DATA_DIR!;
const { addDocument, listDocs, libraryConcepts, docSections } = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const lib = path.join(import.meta.dirname, "..", "tests", "fixtures", "study-library");
const courseOf = (f: string) => f.startsWith("Linear") ? "Linear Algebra" : f.startsWith("ML") ? "Machine Learning" : f.startsWith("Regler") ? "Reglerteknik" : f.startsWith("Stat") ? "Statistics" : "Linear Algebra";
if (!listDocs().length) for (const f of fs.readdirSync(lib)) {
	const t0 = Date.now();
	const d = await addDocument({ folder: ensureFolder(courseOf(f)), fileName: f, bytes: fs.readFileSync(path.join(lib, f)) });
	console.log("added", d.title, d.kind, d.lang, d.sections, "sections", d.words, "words", Date.now() - t0, "ms", d.notice ?? "");
}
const t0 = Date.now();
const lc = libraryConcepts();
console.log("extract ms", Date.now() - t0, "concepts", lc.concepts.length, "links", lc.links.length);
const docs = new Map(listDocs().map((d) => [d.id, d.title]));
for (const d of listDocs()) {
	const names = lc.concepts.filter((c) => c.docs.some((x) => x.doc === d.id)).sort((a, b) => b.docs.find((x) => x.doc === d.id)!.score - a.docs.find((x) => x.doc === d.id)!.score).map((c) => c.name);
	console.log(`\n== ${d.title} (${names.length}): ${names.join(", ")}`);
}
const cross = lc.concepts.filter((c) => new Set(c.occurrences.map((o) => o.doc)).size >= 3).map((c) => `${c.name}[${new Set(c.occurrences.map((o) => o.doc)).size}]`);
console.log("\nIN 3+ DOCS:", cross.join(", "));
for (const type of ["same-as", "prerequisite", "contrast", "application", "related"]) {
	const ls = lc.links.filter((l) => l.type === type);
	console.log(`\n-- ${type} (${ls.length})`);
	for (const l of ls.slice(0, type === "related" ? 25 : 60)) console.log(`  ${l.a} -> ${l.b}  (${l.strength.toFixed(2)})`);
}
if (process.argv[2]) console.log(JSON.stringify(lc.concepts.find((c) => c.name === process.argv[2]), null, 1));
