/**
 * C01: the Reglerteknik course folder (the semester fixture's lecture material plus tests/fixtures/semester-extra) with old exams, a saved web page and a lab instruction, and its gold labels.
 * Checks the fixtures exist, the gold is consistent with them (exam points as printed in the PDFs), and that the exam PDFs are readable by the app's own extractor.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { extractText } from "../src/store/library.ts";

const BASE = path.join("tests", "fixtures", "semester", "Reglerteknik");
const DIR = path.join("tests", "fixtures", "semester-extra", "Reglerteknik");
const gold = JSON.parse(fs.readFileSync(path.join("tests", "fixtures", "semester-gold", "reglerteknik-gold.json"), "utf8"));

describe("the fixture folder", () => {
	it("holds every document the gold labels", () => {
		const onDisk = [...fs.readdirSync(BASE), ...fs.readdirSync(DIR)].sort();
		assert.deepEqual(Object.keys(gold.roles).sort(), onDisk);
	});
	it("mixes Swedish and English, with at least three old exams and one with solutions", () => {
		const exams = gold.exams;
		assert.ok(exams.length >= 3);
		assert.ok(exams.some((e: { solutions: string | null }) => e.solutions));
		assert.ok(exams.some((e: { language: string }) => e.language === "en") && exams.some((e: { language: string }) => e.language === "sv"));
		for (const e of exams) if (e.solutions) assert.equal(gold.roles[e.solutions], "exam_solutions");
	});
});

describe("the gold exams", () => {
	for (const exam of gold.exams) {
		it(`${exam.file}: points add up and match the PDF`, async () => {
			assert.equal(exam.items.reduce((n: number, i: { points: number }) => n + i.points, 0), exam.totalPoints);
			for (const i of exam.items) {
				assert.equal(i.parts.reduce((n: number, p: number) => n + p, 0), i.points, `question ${i.n} parts`);
				assert.ok(i.skills.length > 0);
			}
			const doc = await extractText(fs.readFileSync(path.join(DIR, exam.file)), exam.file);
			const text = doc.sections.map((s) => `${s.title}\n${s.text}`).join("\n");
			const printed = [...text.matchAll(/(\d)\.\s*\((\d+)\s*p\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
			assert.deepEqual(printed, exam.items.map((i: { n: number; points: number }) => [i.n, i.points]));
			const flat = text.replace(/\s+/g, " ");
			assert.match(flat, new RegExp(`Totalt ${exam.totalPoints} po|Total ${exam.totalPoints} points`));
			for (const [g, p] of Object.entries(exam.thresholds)) assert.match(flat, new RegExp(`(Betyg|Grade) ${g} (kräver|needs) ${p} (poäng|points)`, "i"));
		});
	}
});
