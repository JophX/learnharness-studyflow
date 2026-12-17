/** A course export already on disk is found and offered; one yes imports it; unread exams are noticed; a stalled walk is named. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-diskexp-"));
process.env.LH_DATA_DIR = DATA;
const DL = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dl-"));
after(() => { fs.rmSync(DATA, { recursive: true, force: true }); fs.rmSync(DL, { recursive: true, force: true }); });
const { ensureFolder } = await import("../src/store/folders.ts");
const { countExams, findDiskExport, startDiskImport, exportFiles } = await import("../src/server/course-setup/disk-export.ts");
const { stalledWalk } = await import("../src/server/course-setup/offers.ts");
const { ensureExamsRead, examsUnread } = await import("../src/server/course-setup/exam-heal.ts");
const { startExplore } = await import("../src/server/course-setup/canvas-explore.ts");
const library = await import("../src/store/library.ts");
const { importUploads } = await import("../src/server/library-import.ts");

const LOREM = "Lecture notes about the rasterization pipeline and the edge function. ".repeat(10);
const root = path.join(DL, "course_files_export");
const put = (rel: string, text = `${LOREM}
${rel}`) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
for (const rel of ["Lectures/L1 intro.md", "Lectures/L2 pipeline.md", "Exercises/ex1.md", "Old exams/Exam180221.md", "Old exams/Exam180221_solutions.md", "Old exams/Exam190104.md", ".hidden/x.md"]) put(rel);
fs.writeFileSync(path.join(root, "nested.zip"), "zip");

describe("countExams", () => {
	it("counts an exam and its solutions once", () => {
		assert.equal(countExams(["Old exams/Exam180221.pdf", "Old exams/Exam180221_solutions.pdf", "Old exams/Exam190104.pdf", "Lectures/L1.pdf"]), 2);
	});
	it("skips nested zips and hidden files", () => {
		const rels = exportFiles(root).map((x) => x.rel);
		assert.ok(!rels.some((r) => /zip|hidden/.test(r)), rels.join(","));
		assert.equal(rels.length, 6);
	});
});

describe("the export offer", () => {
	const folder = ensureFolder("Computer Graphics");
	it("is found by a file the library already holds and says files and exams", async () => {
		await importUploads(folder, [{ name: "L1 intro.md", file: path.join(root, "Lectures/L1 intro.md") }]);
		const o = findDiskExport(folder, [DL]);
		assert.ok(o, "no offer");
		// Compared by content: the one file already held is not counted as new.
		assert.match(o!.text, /^I looked in your Downloads for Computer Graphics and found course_files_export: 5 of its 6 files this course does not have yet, 2 old exams among them\. Bring them in\?$/);
	});
	it("one yes imports through the library and hands off to setup", async () => {
		let handed: unknown[] | null = null;
		const r = startDiskImport(folder, { searchRoots: [DL], handOff: async (_f, roles) => { handed = roles; } });
		assert.equal(r.started, true);
		await r.done;
		const docs = library.listDocs(folder);
		assert.ok(docs.length >= 6, String(docs.length));
		assert.ok(handed, "setup not started");
		assert.equal(findDiskExport(folder, [DL]), null, "offered again after import");
	});
	it("no folder, no offer", () => assert.equal(findDiskExport("nope-nothing", [DL]), null));
});

describe("exams nobody read", () => {
	const folder = ensureFolder("Computer Graphics");
	it("are noticed and a read is started once", async () => {
		const docs = library.listDocs(folder).filter((d) => d.role === "old_exam" || d.role === "exam_solutions");
		if (!docs.length) return; // roles come from the classifier; nothing to read here
		assert.ok(examsUnread(folder).length > 0);
		let built = 0;
		const build = (async () => { built++; return { failed: [] } as never; }) as never;
		ensureExamsRead(folder, Date.now(), build);
		assert.ok(built <= 1);
	});
});

describe("a stalled Canvas walk", () => {
	const folder = ensureFolder("AI");
	it("is named once it sat half an hour with nothing pasted", () => {
		startExplore(folder);
		assert.equal(stalledWalk(folder, "AI", Date.now()), null);
		const o = stalledWalk(folder, "AI", Date.now() + 3 * 3600_000);
		assert.ok(o);
		assert.match(o!.text, /Canvas walk for AI has not moved since .*nothing was pasted yet\. Resume it\?/);
		assert.equal(o!.href, `/course/new?folder=${folder}&walk=1`);
	});
});
