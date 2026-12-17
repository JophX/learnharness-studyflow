/**
 * Material lifecycle step 1 (docs/design/material-lifecycle.md): what arrives is compared by content, and what is not material
 * (empty, a placeholder, a log, a second copy, the LaTeX source of a kept PDF) is set aside: kept, listed, never deleted, and left
 * out of what the sort and the skill map read. A folder stored before contents were compared gets the same pass from its files.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-arrive-"));
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { noiseOf } = await import("../src/core/material-noise.ts");
const { guessRole } = await import("../src/core/doc-role.ts");
const { needsSort } = await import("../src/server/doc-roles.ts");

const text = (s: string) => new TextEncoder().encode(s);
const PROSE = "The LU factorization writes a matrix as a lower times an upper triangular matrix. ".repeat(20);

describe("noise is judged from the text", () => {
	it("empty, placeholder, LaTeX log, MATLAB pathdef and generated files are set aside; material is not", () => {
		assert.match(noiseOf({ kind: "txt", words: 0, head: "" })!, /empty/);
		assert.match(noiseOf({ kind: "txt", words: 1, head: "foo" })!, /placeholder/);
		assert.match(noiseOf({ kind: "txt", words: 900, head: "This is pdfTeX, Version 3.141592653 (TeX Live 2023)" })!, /LaTeX/);
		assert.match(noiseOf({ kind: "txt", words: 5000, head: "function p = pathdef\n%PATHDEF Search path defaults." })!, /MATLAB/);
		assert.equal(noiseOf({ kind: "txt", words: 300, head: PROSE }), null);
		assert.equal(noiseOf({ kind: "pdf", words: 0, head: "", scanned: true }), null, "a scan is not empty: it can be transcribed");
		assert.equal(noiseOf({ kind: "note", words: 0, head: "" }), null);
	});
	it("a code file's name gives no role (f1.m is a function, not lecture 1), and an assignment name is only provisional", () => {
		const f1 = guessRole({ title: "sup/f1", fileName: "f1.m", kind: "txt", sections: [{ title: "f1", text: "function y = f1(x)\ny = x.^2 - 2;" }] });
		assert.equal(f1.role, null);
		assert.equal(f1.unsure, true);
		const hw = guessRole({ title: "no1/assignment1 report", fileName: "assignment1 report.pdf", kind: "pdf", sections: [{ title: "x", text: PROSE }] });
		assert.equal(hw.role, "assignment_instructions");
		assert.equal(hw.unsure, true, "the model must look: it may be their own hand-in");
	});
});

describe("every door compares by content", () => {
	it("the same bytes under another name come back as the document already held", async () => {
		const folder = ensureFolder("Matrix Computations");
		const a = await library.addDocumentOnce({ folder, fileName: "notes.md", bytes: text(PROSE) });
		const b = await library.addDocumentOnce({ folder, fileName: "copy of notes.md", bytes: text(PROSE) });
		assert.equal(a.duplicate, false);
		assert.equal(b.duplicate, true);
		assert.equal(b.doc.id, a.doc.id);
		assert.equal(library.listDocs(folder).length, 1);
		// In another course the same file is new: what is held is held per course.
		const other = await library.addDocumentOnce({ folder: ensureFolder("Other"), fileName: "notes.md", bytes: text(PROSE) });
		assert.equal(other.duplicate, false);
	});
	it("an empty file is kept but set aside, and the study readers do not see it", async () => {
		const folder = ensureFolder("Stubs");
		const { doc } = await library.addDocumentOnce({ folder, fileName: "foo.txt", bytes: text("") });
		assert.match(doc.setAside ?? "", /empty/);
		assert.equal(library.listDocs(folder).length, 1, "kept, never deleted");
		assert.equal(library.studyDocs(folder).length, 0);
		assert.equal(needsSort(doc), false, "never sent to the model");
		library.updateDoc(doc.id, { keep: true });
		assert.equal(library.studyDocs(folder).length, 1, "the learner can bring it back");
		assert.equal(library.sweepFolder(folder).setAside, 0, "and it is never set aside again");
	});
});

describe("a folder stored before contents were compared (the MATRIS upload)", () => {
	it("gets its keys from the stored files, and its noise, copies and LaTeX sources set aside", async () => {
		const folder = ensureFolder("Legacy");
		const put = async (fileName: string, title: string, body: string) => (await library.addDocumentOnce({ folder, fileName, bytes: text(body), title })).doc;
		const notes = await put("ccLU.m", "new/gauss/ccLU", "function [L,U] = ccLU(A)\n% LU factorization without pivoting\nn = size(A,1);");
		await put("ccLU2.m", "no1/solutions/ccLU", "function [L,U] = ccLU(A)\n% LU factorization without pivoting\nn = size(A,1); ");
		const stub = await put("foo.txt", "no1/work/foo", "x");
		const log = await put("planning.log", "planning/planning", `This is pdfTeX, Version 3.14\n${PROSE}`);
		const tex = await put("planning.tex", "planning/planning", `\\documentclass{article}\n${PROSE}`);
		const pdfLike = await put("planning.md", "planning/planning-pdf", PROSE);
		// Make the index look as it did before 12 Nov: no keys, nothing set aside, and the second copy with different bytes is not a copy.
		const file = path.join(DATA, "library", "index.json");
		const index = JSON.parse(fs.readFileSync(file, "utf8")) as { docs: Record<string, unknown>[] };
		for (const d of index.docs) if (d.folder === folder) { delete d.hash; delete d.crc; delete d.setAside; }
		// A PDF whose title matches the .tex (the converter keeps the place and name).
		const pdfRow = index.docs.find((d) => d.id === pdfLike.id)!;
		Object.assign(pdfRow, { kind: "pdf", title: "planning/planning" });
		fs.writeFileSync(file, JSON.stringify(index));
		const out = library.sweepFolder(folder);
		assert.equal(out.keyed, 6);
		const now = (id: string) => library.getDoc(id)!;
		assert.match(now(stub.id).setAside ?? "", /placeholder/);
		assert.match(now(log.id).setAside ?? "", /LaTeX/);
		assert.match(now(tex.id).setAside ?? "", /LaTeX source/);
		assert.equal(now(notes.id).setAside, undefined);
		assert.equal(now(notes.id).roleUnsure, true, "a code file's name role is looked at again");
		assert.equal(library.sweepFolder(folder).keyed, 0, "once");
		assert.equal(library.listDocs(folder).length, 6, "nothing is deleted");
	});
	it("two stored copies of the same bytes: the first stays, the later one is set aside", async () => {
		const folder = ensureFolder("Copies");
		const first = (await library.addDocumentOnce({ folder, fileName: "a.md", bytes: text(PROSE) })).doc;
		const file = path.join(DATA, "library", "index.json");
		const index = JSON.parse(fs.readFileSync(file, "utf8")) as { docs: Record<string, unknown>[] };
		// A second row with the same file content, as an import by name used to make.
		const twin = { ...index.docs.find((d) => d.id === first.id)!, id: "aaaaaabbbbbb", title: "b", addedAt: "2099-01-01T00:00:00Z" };
		fs.copyFileSync(path.join(DATA, "library", "files", `${first.id}.md`), path.join(DATA, "library", "files", "aaaaaabbbbbb.md"));
		index.docs.push(twin);
		for (const d of index.docs) if (d.folder === folder) delete d.hash;
		fs.writeFileSync(file, JSON.stringify(index));
		library.sweepFolder(folder);
		assert.equal(library.getDoc(first.id)!.setAside, undefined);
		assert.match(library.getDoc("aaaaaabbbbbb")!.setAside ?? "", /same file as "a"/);
	});
});
