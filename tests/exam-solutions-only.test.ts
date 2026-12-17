/** A folder holding only exams WITH solutions (Computer Graphics trial, 7 Nov): the solutions files are the exams, the bank is not empty. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { ParsedQuestion } from "../src/core/exam-bank.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exsol-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { buildExamBank, examDocs } = await import("../src/server/course-setup/exams.ts");
const { runSetup } = await import("../src/server/course-setup/index.ts");
const { watching } = await import("../components/course-setup.tsx");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const EXTRA = path.join("tests", "fixtures", "semester-extra", "Reglerteknik");
const gold = (JSON.parse(fs.readFileSync("tests/fixtures/semester-gold/reglerteknik-gold.json", "utf8")) as { exams: { date: string; language: string; items: { n: number; points: number; parts: number[] }[] }[] }).exams.find((e) => e.date === "2024-01-12")!;
const questions: ParsedQuestion[] = gold.items.map((i) => ({ n: i.n, points: i.points, stem: `Q${i.n}`, type: "compute", parts: i.parts.map((p, k) => ({ part: "abcdefgh"[k]!, points: p, text: `P${i.n}`, type: "explain" })) }) as ParsedQuestion);

describe("exams that come with their solutions", () => {
	const folder = ensureFolder("Computer Graphics");
	it("a solutions-only folder feeds the bank, with the answers attached", async () => {
		const d = await library.addDocument({ folder, fileName: "Tenta 2024-01-12 Lösningar.pdf", bytes: fs.readFileSync(path.join(EXTRA, "Tenta 2024-01-12 Lösningar.pdf")) });
		assert.equal(d.role, "exam_solutions");
		assert.equal(examDocs(folder).length, 1);
		const faux = createFauxCore({});
		faux.setResponses([() => fauxAssistantMessage([fauxToolCall("submit_exam", { language: gold.language, questions } as never, { id: "e0" })], { stopReason: "toolUse" })]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const bank = await buildExamBank(folder, engine);
		assert.equal(bank.exams.length, 1);
		assert.ok(bank.exams[0]!.items.length > 0);
		assert.ok(bank.exams[0]!.items.some((i) => i.solution), "answers become worked solutions");
	});
	it("the setup stage does not say there are no old exams", async () => {
		const st = await runSetup(folder, { studyflow: {} as never, engines: {} } as never, { skipProbe: true }).catch(() => null);
		assert.notEqual(st?.stages.exams.note ?? "", "No old exams.");
		assert.notEqual(st?.stages.exams.status, "skipped");
	});
});

describe("the setup page keeps watching", () => {
	it("while a stage runs or the probe is awaited, and stops when nothing moves", () => {
		const mk = (over: object, status = "pending") => ({ stages: { exams: { status } }, ...over }) as never;
		assert.equal(watching(mk({}, "running")), true);
		assert.equal(watching(mk({ awaiting: "probe" })), true);
		assert.equal(watching(mk({}, "done")), false);
		assert.equal(watching(null), false);
	});
});
