/**
 * Material lifecycle step 5, the graph half: idea-bearing roles go into the knowledge graph, by content, a capped number of files
 * per pass; course material is "met in material", never "said by the learner"; the receipt says how many ideas and how many files
 * are left. The extractor is a stand-in: no model call.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mgraph-"));
process.env.LH_DATA_DIR = DATA;
after(() => { fs.rmSync(DATA, { recursive: true, force: true }); });
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { GRAPH_ROLES, DOC_ROLES } = await import("../src/core/doc-role.ts");
const { graphPass, graphProgress } = await import("../src/server/material/graph-stage.ts");
const { courseReceipts } = await import("../src/server/material/receipt.ts");
const { noteArrival, updateArrival } = await import("../src/store/arrivals.ts");
const { learnerModel } = await import("../src/server/learner-model.ts");
const { LEDGER_FILES } = await import("../config.ts");

const bytes = (s: string) => new TextEncoder().encode(s);
const body = (t: string) => `# ${t}\n\n${`${t} is explained here in running prose with enough words to be read. `.repeat(10)}`;

async function add(folder: string, name: string, role: (typeof DOC_ROLES)[number]) {
	const doc = await library.addDocument({ folder, fileName: `${name}.md`, bytes: bytes(body(name)) });
	return library.updateDoc(doc.id, { role })!;
}

describe("which material goes to the graph", () => {
	it("the roles are one declared set: ideas in, code and admin out", () => {
		for (const r of ["lecture_notes", "exercise", "old_exam", "exam_solutions", "assignment_instructions", "own_work", "feedback"] as const) assert.ok(GRAPH_ROLES.includes(r), r);
		for (const r of ["course_code", "other", "course_pm", "web_page", "formula_sheet"] as const) assert.ok(!GRAPH_ROLES.includes(r), r);
	});

	it("only those roles are read, a file is never read twice, and the cap leaves the rest for the next pass", async () => {
		const folder = ensureFolder("Matrix Computations");
		await add(folder, "Householder", "lecture_notes");
		await add(folder, "Exam 2023", "old_exam");
		await add(folder, "Assignment 1", "own_work");
		await add(folder, "Feedback 1", "feedback");
		await add(folder, "Solver code", "course_code");
		await add(folder, "Syllabus", "other");
		const got: { filePath: string; origin?: string }[] = [];
		const importer = async (i: { filePath: string; text: string; origin?: "material" }) => { got.push({ filePath: i.filePath, ...(i.origin ? { origin: i.origin } : {}) }); return { nodes: 2 }; };

		assert.deepEqual(graphProgress(folder), { added: 0, left: 4 });
		const first = await graphPass(folder, importer, { cap: 3 });
		assert.equal(first.read, 3);
		assert.equal(first.left, 1, "one is left for the next pass");
		const second = await graphPass(folder, importer, { cap: 3 });
		assert.equal(second.read, 1);
		assert.equal(second.left, 0);
		const third = await graphPass(folder, importer, { cap: 3 });
		assert.equal(third.read, 0, "nothing is read again");
		assert.equal(got.length, 4);
		assert.ok(!got.some((g) => /Solver code|Syllabus/.test(g.filePath)), "code and admin never go");
		assert.deepEqual(graphProgress(folder), { added: 8, left: 0 });
		// Origin: their own work is their own text; everything else is course material.
		assert.equal(got.find((g) => /Assignment 1/.test(g.filePath))!.origin, undefined);
		for (const g of got.filter((x) => !/Assignment 1/.test(x.filePath))) assert.equal(g.origin, "material", g.filePath);
	});

	it("the same bytes added twice are one file; a failure stops the pass and is retried, a missing model is not held against the file", async () => {
		const folder = ensureFolder("Graphics");
		const a = await add(folder, "Rasterization", "lecture_notes");
		const copy = await library.addDocument({ folder, fileName: "copy-of-rasterization.md", bytes: bytes(body("Rasterization")) });
		library.updateDoc(copy.id, { role: "lecture_notes" });
		library.sweepFolder(folder); // a second copy of the same bytes is set aside
		void a;
		assert.equal(graphProgress(folder).left, 1);
		let calls = 0;
		const down = async () => { calls++; const e = new Error("no model"); e.name = "ModelsNotConfiguredError"; throw e; };
		const r = await graphPass(folder, down);
		assert.equal(r.read, 0);
		assert.match(r.error!, /no model/);
		await graphPass(folder, down); await graphPass(folder, down);
		assert.equal(graphProgress(folder).left, 1, "still to read: a missing model is never the file's fault");
		let bad = 0;
		const broken = async () => { bad++; throw new Error("garbled"); };
		await graphPass(folder, broken); await graphPass(folder, broken); await graphPass(folder, broken);
		assert.equal(bad, 2, "a file that fails twice is left alone");
		assert.equal(calls, 3);
	});
});

describe("how the learner model reads graph nodes", () => {
	it("course material is met, not said; their own notes are said", async () => {
		fs.mkdirSync(path.dirname(LEDGER_FILES.nodes), { recursive: true });
		const node = (id: string, name: string, chatId: string) => ({ id, name, statement: `${name} is a thing.`, aliases: [], createdAt: "2026-11-12T10:00:00.000Z", provenance: [{ chatId, messageId: "m1" }] });
		fs.writeFileSync(LEDGER_FILES.nodes, [node("n_qr", "Householder reflection", "mat_aaa"), node("n_my", "Pivoting", "src_bbb")].map((n) => JSON.stringify(n)).join("\n") + "\n");
		const g = learnerModel().graph();
		const qr = g.get("n_qr")!;
		assert.equal(qr.said.length, 0, "course material is never something the learner said");
		assert.ok(qr.met.length > 0 && /course material/.test(qr.met[0]!.where));
		assert.notEqual(qr.level, "solid");
		assert.notEqual(qr.level, "familiar");
		const mine = g.get("n_my")!;
		assert.ok(mine.said.length > 0, "their own notes stay said");
		assert.equal(mine.met.length, 0);
	});
});

describe("the receipt", () => {
	it("says how many ideas went to the graph and how many files are still to read", async () => {
		const folder = ensureFolder("Mobile Robotics");
		const d = await add(folder, "SLAM", "lecture_notes");
		await add(folder, "Kalman", "lecture_notes");
		const a = noteArrival(folder, "upload", { docs: [d.id] });
		updateArrival(a.id, { stage: "done" });
		await graphPass(folder, async () => ({ nodes: 5 }), { cap: 1 });
		const lines = courseReceipts(folder)[0]!.lines.join(" ");
		assert.match(lines, /Added 5 ideas to your knowledge graph \(1 file still to read\)\./);
		await graphPass(folder, async () => ({ nodes: 3 }), { cap: 1 });
		assert.match(courseReceipts(folder)[0]!.lines.join(" "), /Added 8 ideas to your knowledge graph\./);
		assert.doesNotMatch(courseReceipts(folder)[0]!.lines.join(" "), /still to read/);
	});
});
