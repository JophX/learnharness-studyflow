/**
 * Material lifecycle steps 3 to 7 (docs/design/material-lifecycle.md): what arrives is sorted (own work included), the course is
 * understood by itself in the background without writing a plan, what the material says about the learner goes into the learner
 * model through the trust ladder's door (ledger rows, basis outside), each arrival has a plain receipt, and the Downloads look
 * compares by content and offers only what is not held. Faux models only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pipeline-"));
process.env.LH_DATA_DIR = DATA;
const DL = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dl2-"));
after(() => { fs.rmSync(DATA, { recursive: true, force: true }); fs.rmSync(DL, { recursive: true, force: true }); });
const library = await import("../src/store/library.ts");
const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");
const { importUploads } = await import("../src/server/library-import.ts");
const pipeline = await import("../src/server/material/pipeline.ts");
const { readArrivals } = await import("../src/store/arrivals.ts");
const { courseReceipts } = await import("../src/server/material/receipt.ts");
const { materialReceipt } = await import("../src/core/material-receipt.ts");
const { observationLog } = await import("../src/store/observe.ts");
const { learnerModel } = await import("../src/server/learner-model.ts");
const { readSetup } = await import("../src/server/course-setup/index.ts");
const { downloadsLook } = await import("../src/server/course-setup/disk-export.ts");
const exams = await import("../src/server/course-setup/exams.ts");

const text = (s: string) => new TextEncoder().encode(s);
const NOTES = "# Householder QR\n\nA Householder reflection maps a vector onto a multiple of e1. Applying one per column gives A = QR. ".repeat(8);
const REPORT = "# Assignment 2 report\n\nI implemented Householder QR in MATLAB and tested it on random matrices. Grade: Passed.\n" + "My results show backward stability. ".repeat(30);

function faux(...replies: ((ctx: { messages: unknown[] }) => unknown)[]): { engine: PiEngine; seen: string[] } {
	const core = createFauxCore({});
	const seen: string[] = [];
	// A submit ends the agent at once: no closing turn per call.
	core.setResponses([...replies.map((r) => (ctx: { messages: unknown[] }) => { seen.push(JSON.stringify(ctx.messages)); return r(ctx); }), () => fauxAssistantMessage("done")] as never);
	return { engine: { model: core.getModel(), streamFn: core.streamSimple }, seen };
}
const call = (tool: string, args: Record<string, unknown>) => () => fauxAssistantMessage([fauxToolCall(tool, args as never, { id: `${tool}-${Math.random()}` })], { stopReason: "toolUse" });

describe("an upload, start to receipt", () => {
	it("is sorted, understood, connected to the learner, and says so", async () => {
		const folder = ensureFolder("Matrix Computations");
		updateFolderMeta(folder, { studyflowCode: "MATRIS" }); // a StudyFlow course, as MATRIS is
		const port = { async dryRun() { throw new Error("no StudyFlow write expected"); }, async apply() { throw new Error("no StudyFlow write expected"); } };
		let ensured = 0;
		// The order of model calls: the sort, then the connections (the course map is a stand-in stage below).
		let notesId = "", reportId = "";
		const { engine, seen } = faux(
			() => call("submit_roles", { roles: [{ id: notesId, role: "lecture_notes", reason: '"Householder reflection" taught in prose' }, { id: reportId, role: "own_work", reason: '"I implemented Householder QR"', grade: { outcome: "passed", quote: "Grade: Passed." } }] })(),
			() => call("submit_connections", { work: [{ doc: reportId, units: ["qr", "nope"] }], parts: [{ part: "Mandatory assignments 2", units: ["qr"] }], links: [] })(),
		);
		pipeline.setMaterialDeps({
			engine, delayMs: 5, room: async () => true,
			passed: async () => ({ passed: ["Mandatory assignments 2"], unpassed: ["Written exam"], partsTotal: 2 }),
			setup: () => ({
				studyflow: port as never, ensureCourse: async () => { ensured++; return { created: false }; },
				stages: {
					skills: async ({ folder: f }) => {
						const file = path.join(path.dirname(exams.bankPath(f)), "skill-map.json");
						fs.mkdirSync(path.dirname(file), { recursive: true });
						fs.writeFileSync(file, JSON.stringify({ version: 1, folder: f, draft: true, updatedAt: "now", skills: [{ id: "qr", name: "Householder QR factorization", description: "reflections column by column", prerequisites: [], sources: [] }, { id: "lu", name: "LU factorization", description: "", prerequisites: [], sources: [] }] }));
					},
				},
			}),
		});
		const out = await importUploads(folder, [
			{ name: "export/notes/householder.md", bytes: text(NOTES) },
			{ name: "export/work/report.md", bytes: text(REPORT) },
			{ name: "export/work/foo.txt", bytes: text("") },
		]);
		notesId = out.added.find((d) => d.title.endsWith("householder"))!.id;
		reportId = out.added.find((d) => d.title.endsWith("report"))!.id;
		await new Promise((r) => setTimeout(r, 50));
		await pipeline.materialIdle();

		const [a] = readArrivals(folder);
		assert.equal(a!.stage, "done", a!.error);
		assert.equal(library.getDoc(reportId)!.role, "own_work");
		assert.deepEqual(library.getDoc(reportId)!.graded, { outcome: "passed", quote: "Grade: Passed." });
		assert.ok(seen[0]!.includes("export") || seen[0]!.includes("work/report"), "the model sees where a file sat");
		// Understood without a plan and without StudyFlow: the setup waits for Create the plan.
		const st = readSetup(folder)!;
		assert.equal(st.awaiting, "probe");
		assert.equal(st.plan, undefined);
		assert.equal(ensured, 0, "material arriving never writes to StudyFlow");
		// The learner model: ledger rows through observe(), basis outside; unknown unit ids dropped.
		const rows = observationLog().filter((l) => l.item.startsWith("outside:"));
		assert.deepEqual(rows.map((r) => [r.source, r.targets[0]!.unit]).sort(), [["material", "qr"], ["studyflow", "qr"]]);
		assert.equal(pipeline.materialRunning(folder), false);
		// The one learner model reads it: QR is familiar (shown outside the app), never solid, and LU stays unknown.
		const qr = learnerModel().unit(folder, "qr");
		assert.equal(qr.level, "familiar", qr.why);
		assert.match(qr.why, /outside the app/);
		assert.equal(learnerModel().unit(folder, "lu").level, "unknown");
		// A second pass writes nothing twice.
		const before = observationLog().length;
		pipeline.retryArrival(folder); // nothing failed: no new run
		await pipeline.materialIdle();
		assert.equal(observationLog().length, before);

		const [r] = courseReceipts(folder);
		const all = r!.lines.join(" ");
		assert.match(all, /Read 2 files that you added: 1 lecture notes file and 1 piece of your own work\./);
		assert.match(all, /Skipped 1 file/);
		assert.match(all, /Added 2 ideas to the course map/);
		assert.match(all, /1 idea now counts as familiar/);
		assert.match(all, /Householder QR factorization/);
		assert.equal(r!.skipped[0]!.title, "work/foo");
		assert.equal(r!.next.kind, "create-plan");
		assert.doesNotMatch(all, /own_work|setAside|arrival|ladder|stage/i, "no system words");
		pipeline.setMaterialDeps(null);
	});
});

describe("a stage of reading the course fails (12 Nov, MATRIS: the exam tags)", () => {
	it("what the material says about the learner is still connected; the arrival says why it stopped", async () => {
		const folder = ensureFolder("Numerical Linear Algebra");
		updateFolderMeta(folder, { studyflowCode: "NLA" });
		let reportId = "";
		const { engine } = faux(
			() => call("submit_roles", { roles: [{ id: reportId, role: "own_work", reason: '"I implemented Householder QR"', grade: { outcome: "passed", quote: "Grade: Passed." } }] })(),
			() => call("submit_connections", { work: [{ doc: reportId, units: ["qr2"] }], parts: [], links: [] })(),
		);
		pipeline.setMaterialDeps({
			engine, delayMs: 5, room: async () => true, passed: async () => undefined,
			setup: () => ({
				studyflow: {} as never,
				stages: {
					skills: async ({ folder: f }) => {
						const file = path.join(path.dirname(exams.bankPath(f)), "skill-map.json");
						fs.mkdirSync(path.dirname(file), { recursive: true });
						fs.writeFileSync(file, JSON.stringify({ version: 1, folder: f, draft: true, updatedAt: "now", skills: [{ id: "qr2", name: "QR by reflections", description: "", prerequisites: [], sources: [] }] }));
					},
					tags: async () => { throw new Error("The model did not submit the exam's tags."); },
				},
			}),
		});
		const out = await importUploads(folder, [{ name: "work/report.md", bytes: text(REPORT) }, { name: "notes/qr.md", bytes: text(NOTES) }]);
		reportId = out.added.find((d) => d.title.endsWith("report"))!.id;
		await new Promise((r) => setTimeout(r, 50));
		await pipeline.materialIdle();
		const [a] = readArrivals(folder);
		assert.equal(a!.stage, "failed");
		assert.ok(a!.error, "the reason it stopped is kept");
		const k = learnerModel().unit(folder, "qr2");
		assert.equal(k.level, "familiar", `connecting ran although a stage failed: ${k.why}`);
		const [r] = courseReceipts(folder);
		assert.match(r!.lines.join(" "), /1 idea now counts as familiar/);
		assert.equal(r!.next.kind, "failed");
		pipeline.setMaterialDeps(null);
	});
});

describe("the receipt in words", () => {
	const base = { id: "a", at: "2026-11-12T13:40:00Z", door: "earlier", same: [], refused: [], course: { passed: false, plan: false } };
	it("while it works it says what it is doing; when it fails it says why", () => {
		assert.match(materialReceipt({ ...base, stage: "sorting", note: "Sorting the files: 40 of 270", docs: [{ id: "1", title: "x" }] }).next.text, /Working on it in the background: sorting the files: 40 of 270/);
		assert.equal(materialReceipt({ ...base, stage: "failed", error: "No model is set up", docs: [] }).next.kind, "failed");
	});
	it("a passed course has nothing more to do; a course with a plan is told its plan is older", () => {
		const done = { ...base, stage: "done" as const, docs: [], result: { familiar: [], linked: [], ideasBefore: 0, ideasAfter: 0 } };
		assert.equal(materialReceipt({ ...done, course: { passed: true, plan: false } }).next.kind, "nothing");
		assert.equal(materialReceipt({ ...done, course: { passed: false, plan: true } }).next.kind, "refresh-plan");
	});
});

/** A zip with real crc32 fields, as an export has. */
function zip(entries: Record<string, string>): Buffer {
	const locals: Buffer[] = [], central: Buffer[] = [];
	let offset = 0;
	for (const [name, body] of Object.entries(entries)) {
		const n = Buffer.from(name), raw = Buffer.from(body), crc = zlib.crc32(raw) >>> 0;
		const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt32LE(crc, 14); l.writeUInt32LE(raw.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
		const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(crc, 16); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
		locals.push(l, n, raw); central.push(c, n);
		offset += 30 + n.length + raw.length;
	}
	const cd = Buffer.concat(central);
	const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, cd, end]);
}

describe("the Downloads look compares by content", () => {
	it("a zip the course already holds is not offered again; it says once that it looked; a new file in it is offered alone", async () => {
		const folder = ensureFolder("Numerics");
		const files = { "numerics-master/lec1.md": `# Lecture 1\n\n${NOTES}`, "numerics-master/ex1.md": "# Exercise 1\n\nSolve Ax = b by Gaussian elimination.", "numerics-master/empty.txt": "" };
		fs.writeFileSync(path.join(DL, "numerics-master.zip"), zip(files));
		await importUploads(folder, [{ name: "numerics-master.zip", bytes: new Uint8Array(zip(files)) }]);
		const look = downloadsLook(folder, [DL]);
		assert.equal(look.offer, undefined, "everything in it is held");
		assert.match(look.looked ?? "", /^I looked in your Downloads for Numerics: numerics-master\.zip holds nothing this course does not already have\.$/);
		fs.writeFileSync(path.join(DL, "numerics-master.zip"), zip({ ...files, "numerics-master/lec2.md": "# Lecture 2\n\nPivoting keeps the factors bounded." }));
		const again = downloadsLook(folder, [DL]);
		assert.equal(again.offer?.fresh, 1);
		assert.match(again.offer!.text, /found numerics-master\.zip: 1 of its 3 files this course does not have yet\. Bring it in\?/);
	});
});
