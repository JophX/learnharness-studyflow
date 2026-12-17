/** Real uploads: many files, a picked folder (relative paths) and a .zip course export go into the folder library. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-import-"));
process.env.LH_DATA_DIR = DATA;
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { importUploads } = await import("../src/server/library-import.ts");
const { sessionBrief } = await import("../src/core/session-brief.ts");
const { catchUpStartText } = await import("../src/core/catch-up.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

/** A stored-entry zip, enough for the library's own reader. */
function zip(entries: Record<string, string>, deflate = false): Uint8Array {
	const locals: Buffer[] = [], central: Buffer[] = [];
	let offset = 0;
	for (const [name, text] of Object.entries(entries)) {
		const n = Buffer.from(name), raw = Buffer.from(text), d = deflate ? zlib.deflateRawSync(raw) : raw;
		const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(deflate ? 8 : 0, 8); l.writeUInt16LE(n.length, 26);
		const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(deflate ? 8 : 0, 10); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
		locals.push(l, n, d); central.push(c, n);
		offset += 30 + n.length + d.length;
	}
	const cd = Buffer.concat(central);
	const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
const text = (s: string) => new TextEncoder().encode(s);
const LOREM = "# Rasterization\n\nA triangle is turned into pixels by testing each pixel against its three edges.\n";

describe("uploads into the folder library", () => {
	it("a zip is extracted: junk skipped, folder names kept in the titles, the export's wrapper folder dropped", async () => {
		const folder = ensureFolder("Computer Graphics");
		const bytes = zip({
			"course-export/handouts/intro slides.md": LOREM,
			"course-export/exercises/ex1.txt": "Exercise one: draw a triangle with the edge function.\n",
			"course-export/old exams/2024 exam.md": LOREM + "\n1. (10 p) Rasterize the triangle.\n",
			"__MACOSX/course-export/handouts/._intro slides.md": "junk",
			"course-export/.DS_Store": "junk",
			"course-export/Thumbs.db": "junk",
			"course-export/handouts/": "",
			"course-export/images/logo.png": "png",
		});
		const out = await importUploads(folder, [{ name: "course-export.zip", bytes }]);
		const titles = library.listDocs(folder).map((d) => d.title).sort();
		assert.deepEqual(titles, ["exercises/ex1", "handouts/intro slides", "old exams/2024 exam"]);
		assert.equal(out.added.length, 3);
		assert.ok(out.skipped >= 1, "the logo is counted, not silently lost");
		assert.ok(out.lines.some((l) => /3 documents/.test(l)), out.lines.join(" | "));
	});

	it("a picked folder's relative paths give the same context; a plain file keeps its name", async () => {
		const folder = ensureFolder("Mobile Robotics");
		const out = await importUploads(folder, [
			{ name: "labs/lab 1.md", bytes: text(LOREM) },
			{ name: "notes.txt", bytes: text("Kinematics notes about wheels and slip.\n") },
		]);
		assert.equal(out.added.length, 2);
		assert.deepEqual(library.listDocs(folder).map((d) => d.title).sort(), ["labs/lab 1", "notes"]);
	});

	it("the same bytes under another name are held once, and the import says so", async () => {
		const folder = ensureFolder("Same Bytes");
		const first = await importUploads(folder, [{ name: "lecture 1.md", bytes: text(LOREM) }]);
		assert.equal(first.added.length, 1);
		const again = await importUploads(folder, [{ name: "export/renamed copy.md", bytes: text(LOREM) }, { name: "export/new.md", bytes: text(LOREM + "More about edges.\n") }]);
		assert.equal(again.added.length, 1);
		assert.deepEqual(again.same, ["renamed copy.md"]);
		assert.ok(again.lines.some((l) => /1 file was already here/.test(l)), again.lines.join(" | "));
		assert.equal(library.listDocs(folder).length, 2);
		assert.ok(library.listDocs(folder).every((d) => d.hash && d.crc), "every document carries its content key");
	});

	it("uploading the same zip twice adds nothing the second time", async () => {
		const folder = ensureFolder("Twice");
		const bytes = zip({ "a/one.md": LOREM });
		await importUploads(folder, [{ name: "x.zip", bytes }]);
		const again = await importUploads(folder, [{ name: "x.zip", bytes }]);
		assert.equal(again.added.length, 0);
		assert.equal(library.listDocs(folder).length, 1);
	});

	it("a broken zip and a file the library cannot read say what to do next", async () => {
		const folder = ensureFolder("Broken");
		const out = await importUploads(folder, [{ name: "bad.zip", bytes: text("not a zip at all") }]);
		assert.match(out.lines.join(" "), /bad\.zip.*could not be opened.*(again|unzip)/i);
		const scan = await importUploads(folder, [{ name: "x.docx", bytes: new Uint8Array([1, 2, 3]) }]);
		assert.match(scan.lines.join(" "), /re-export|save as PDF/i);
	});
});

describe("a big export", () => {
	it("is read one entry at a time: peak memory stays far below the unzipped size", async () => {
		const folder = ensureFolder("Big Export");
		const entries: Record<string, string> = {};
		const body = (i: number) => `# Chapter ${i}

` + `Rendering pipeline stage ${i} transforms vertices. `.repeat(80_000);
		for (let i = 0; i < 40; i++) entries[`export/slides/part ${i}.txt`] = body(i);
		const bytes = zip(entries, true);
		const unzipped = Object.values(entries).reduce((n, t) => n + t.length, 0);
		for (const k of Object.keys(entries)) delete entries[k];
		let peak = 0;
		const tick = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
		const before = process.memoryUsage().rss;
		const out = await importUploads(folder, [{ name: "export.zip", bytes }]);
		clearInterval(tick);
		assert.equal(out.added.length, 40);
		const growth = Math.max(peak, process.memoryUsage().rss) - before;
		console.info(`unzipped ${(unzipped / 1e6).toFixed(0)} MB, zip ${(bytes.length / 1e6).toFixed(1)} MB, peak RSS growth ${(growth / 1e6).toFixed(0)} MB`);
		assert.ok(growth < unzipped, `peak growth ${growth} should stay below the ${unzipped} unzipped bytes`);
	});

	it("there is no zip size cap; a cut-off or broken zip is refused with a plain message and nothing is added", async () => {
		const folder = ensureFolder("Huge");
		const out = await importUploads(folder, [{ name: "canvas.zip", bytes: new Uint8Array(3 * 1024 * 1024) }]);
		assert.equal(out.added.length, 0);
		assert.match(out.lines.join(" "), /zip could not be opened.*broken or incomplete/);
		assert.doesNotMatch(out.lines.join(" "), /\b150 MB\b|60 MB/);
	});
});

describe("an empty or thin folder offers course setup", () => {
	it("the brief says where the whole course goes in, next to this item's slides", () => {
		const out = sessionBrief({ setup: { folder: "cg", docs: 0 } }, new Date(2026, 10, 5));
		assert.match(out, /\/course\/new\?folder=cg/);
		assert.match(out, /from all its material, once/);
		assert.equal(sessionBrief({ setup: { folder: "cg", docs: 9 } }, new Date(2026, 10, 5)), "");
	});
	it("the catch-up ask with no material carries the same line", () => {
		const item = { id: "l5", kind: "lecture" as const, title: "Lecture 5", date: "2026-11-05" };
		const t = catchUpStartText({ item, minutes: 30 }, false, { folder: "cg", docs: 0 });
		assert.match(t, /\/course\/new\?folder=cg/);
		assert.doesNotMatch(catchUpStartText({ item, minutes: 30 }, true, { folder: "cg", docs: 0 }), /course\/new/);
	});
});
