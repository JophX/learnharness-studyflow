/**
 * C06: the exam bank. Old exams become items (number, sub-part, points, text, type, solution reference); the points
 * are checked by code against what the exam states; the result is data/exams/<folder>/bank.json. The faux model's
 * parse is built from the gold item list of the Reglerteknik fixture (tests/fixtures/semester-gold).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { checkExam, examDate, headingPoints, parseThresholds, reliableHeadings, solutionsByQuestion, splitExams, statedTotal, type ParsedQuestion } from "../src/core/exam-bank.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-exams-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { buildExamBank, parseExamDoc, readBank, examText } = await import("../src/server/course-setup/exams.ts");

type GoldExam = { file: string; date: string; language: string; totalPoints: number; solutions: string | null; thresholds: Record<string, number>; items: { n: number; points: number; parts: number[] }[] };
const gold = (JSON.parse(fs.readFileSync("tests/fixtures/semester-gold/reglerteknik-gold.json", "utf8")) as { exams: GoldExam[] }).exams;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const LETTERS = "abcdefgh";
const questionsOf = (e: GoldExam): ParsedQuestion[] =>
	e.items.map((i) => ({
		n: i.n, points: i.points, stem: `Fråga ${i.n}`, type: "compute",
		parts: i.parts.map((p, k) => ({ part: LETTERS[k]!, points: p, text: `Del ${i.n}${LETTERS[k]}`, type: "explain" })),
	}));

describe("what the exam states, read by code", () => {
	it("the total, the grade limits, the date and the question headings", () => {
		assert.equal(statedTotal("Hjälpmedel: miniräknare. Totalt 100 poäng. Betyg 3 kräver 50 poäng"), 100);
		assert.equal(statedTotal("Allowed aids: none. Total 120 points. Justify."), 120);
		assert.equal(statedTotal("Tentamen ger 80 poäng"), 80);
		assert.equal(statedTotal("inget"), null);
		assert.deepEqual(parseThresholds("Betyg 3 kräver 50 poäng, betyg 4 kräver 70 poäng och betyg 5 kräver 85 poäng."), { 3: 50, 4: 70, 5: 85 });
		assert.deepEqual(parseThresholds("Grade 3 needs 50 points, grade 4 needs 70 points and grade 5 needs 85 points."), { 3: 50, 4: 70, 5: 85 });
		assert.equal(examDate("Tenta 2024-01-12 Lösningar.pdf"), "2024-01-12");
		assert.equal(examDate("Exam", "Tentamen 2023-01-14"), "2023-01-14");
		assert.equal(examDate("Tentamen"), null);
		assert.deepEqual(headingPoints("Intro\n\n1. (10 p)\n\nBegrepp.\n\n2. (15 p)\n- (a) x (5 p)\n3. (12 points)"), [{ n: 1, points: 10 }, { n: 2, points: 15 }, { n: 3, points: 12 }]);
	});
	it("solutions are split by question number", () => {
		const s = solutionsByQuestion("Lösningsförslag\n\n1. (10 p)\n\nSvar ett.\n\n2. (15 p)\n\nSvar två.\n\nSida 2");
		assert.deepEqual([...s.keys()], [1, 2]);
		assert.match(s.get(2)!, /Svar två/);
		assert.doesNotMatch(s.get(1)!, /Svar två/);
	});
});

describe("the points check", () => {
	const good = questionsOf(gold[1]!);
	it("passes a parse that adds up, to the stated total, to each question and to the headings", () => {
		assert.deepEqual(checkExam(good, { stated: 100, headings: good.map((q) => ({ n: q.n, points: q.points })) }), []);
	});
	it("names the difference to the total, the question whose parts do not add up, and the heading it disagrees with", () => {
		const bad = structuredClone(good);
		bad[2]!.points = 10;
		const problems = checkExam(bad, { stated: 100, headings: good.map((q) => ({ n: q.n, points: q.points })) }).join("\n");
		assert.match(problems, /95/);
		assert.match(problems, /100/);
		assert.match(problems, /5 points short/);
		assert.match(problems, /question 3.*parts add up to 15.*10/s);
		assert.match(problems, /heading.*question 3.*15/s);
	});
	it("a missing question shows against the headings even when the total is not stated", () => {
		const missing = good.filter((q) => q.n !== 4);
		assert.match(checkExam(missing, { headings: good.map((q) => ({ n: q.n, points: q.points })) }).join("\n"), /question 4/);
	});
});

describe("the exam bank of the Reglerteknik folder", () => {
	const folder = ensureFolder("Reglerteknik");
	const EXTRA = path.join("tests", "fixtures", "semester-extra", "Reglerteknik");
	const ids: Record<string, string> = {};
	const dateOf = (messages: unknown) => ["2023-01-14", "2024-01-12", "2025-01-11"].find((d) => JSON.stringify(messages).includes(d))!;
	const submit = (a: object, i = 0) => fauxAssistantMessage([fauxToolCall("submit_exam", a as never, { id: `e${i}` })], { stopReason: "toolUse" });
	const engineOf = (responses: ((ctx: { messages: unknown[] }) => ReturnType<typeof submit>)[]) => {
		const faux = createFauxCore({});
		const requests: { date: string; text: string }[] = [];
		faux.setResponses(responses.map((r) => (ctx: { messages: unknown[] }) => { requests.push({ date: dateOf(ctx.messages), text: JSON.stringify(ctx.messages) }); return r(ctx); }));
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		return { engine, requests };
	};
	const honest = (ctx: { messages: unknown[] }) => {
		const e = gold.find((g) => g.date === dateOf(ctx.messages))!;
		return submit({ language: e.language, questions: questionsOf(e) });
	};

	it("is set up with the exams, and the solutions file is not an exam", async () => {
		for (const name of ["Tentamen 2023-01-14.pdf", "Tenta 2024-01-12.pdf", "Tenta 2024-01-12 Lösningar.pdf", "Exam 2025-01-11 (English).pdf"]) {
			const d = await library.addDocument({ folder, fileName: name, bytes: fs.readFileSync(path.join(EXTRA, name)) });
			ids[name] = d.id;
		}
		assert.match(examText(ids["Tenta 2024-01-12.pdf"]!), /Totalt 100 poäng/);
	});

	it("a faux model's parse of the three exams matches the gold item list, years and thresholds included", async () => {
		const { engine, requests } = engineOf([honest, honest, honest]);
		const bank = await buildExamBank(folder, engine);
		assert.equal(requests.length, 3);
		assert.deepEqual(bank.exams.map((e) => e.date), gold.map((g) => g.date), "oldest first");
		assert.deepEqual(bank.exams.map((e) => e.year), [2023, 2024, 2025]);
		for (const g of gold) {
			const e = bank.exams.find((x) => x.date === g.date)!;
			assert.deepEqual(e.items.map((i) => `${i.n}${i.part ?? ""}:${i.points}`), g.items.flatMap((i) => i.parts.map((p, k) => `${i.n}${LETTERS[k]}:${p}`)), g.date);
			assert.equal(e.check.ok, true, g.date);
			assert.equal(e.check.sum, g.totalPoints);
			assert.equal(e.totalStated, g.totalPoints);
			assert.deepEqual(e.thresholds, g.thresholds);
			assert.equal(e.language, g.language);
			assert.equal(e.items[0]!.id, `${g.date}:1a`);
			assert.equal(e.items[0]!.stem, "Fråga 1");
			assert.equal(e.items[0]!.type, "explain");
		}
	});

	it("the solution file's answers are tied to the questions of its exam, and only that exam", () => {
		const bank = readBank(folder)!;
		const e2024 = bank.exams.find((e) => e.date === "2024-01-12")!;
		assert.equal(e2024.solutionDocId, ids["Tenta 2024-01-12 Lösningar.pdf"]);
		assert.match(e2024.items.find((i) => i.n === 2 && i.part === "a")!.solution!.text, /Polen är s = -2/);
		assert.match(e2024.items.find((i) => i.n === 4 && i.part === "b")!.solution!.text, /Routh/);
		for (const e of bank.exams.filter((x) => x.date !== "2024-01-12")) assert.ok(e.items.every((i) => !i.solution), e.date);
	});

	it("is saved as data/exams/<folder>/bank.json, and a second build reads it without asking the model", async () => {
		assert.ok(fs.existsSync(path.join(DATA, "exams", folder, "bank.json")));
		const { engine, requests } = engineOf([honest]);
		const again = await buildExamBank(folder, engine);
		assert.equal(requests.length, 0);
		assert.equal(again.exams.length, 3);
		const forced = await buildExamBank(folder, engine, { force: true, only: [ids["Tentamen 2023-01-14.pdf"]!] });
		assert.equal(requests.length, 1, "force reparses just the one asked for");
		assert.equal(forced.exams.length, 3);
	});

	it("a parse whose points do not add up is sent back once with the difference, and the corrected parse is kept", async () => {
		const g = gold[1]!;
		const wrong = questionsOf(g);
		wrong[2]!.points = 10;
		wrong[2]!.parts[0]!.points = 0;
		const wrongTwice = () => submit({ language: "sv", questions: wrong }, 1);
		const { engine, requests } = engineOf([wrongTwice, honest]);
		const entry = await parseExamDoc(ids["Tenta 2024-01-12.pdf"]!, engine);
		assert.equal(requests.length, 2);
		assert.match(requests[1]!.text, /95/);
		assert.match(requests[1]!.text, /5 points short/);
		assert.match(requests[1]!.text, /question 3/);
		assert.equal(entry.check.ok, true);
		assert.equal(entry.check.sum, 100);
		assert.equal(entry.retried, true);
	});

	it("a parse still wrong after that one try is kept and flagged with its problems, never silently accepted", async () => {
		const wrong = questionsOf(gold[1]!);
		wrong[2]!.parts[0]!.points = 0;
		wrong[2]!.points = 10;
		const bad = () => submit({ language: "sv", questions: wrong }, 1);
		const { engine, requests } = engineOf([bad, bad, honest]);
		const entry = await parseExamDoc(ids["Tenta 2024-01-12.pdf"]!, engine);
		assert.equal(requests.length, 2, "one send back, not more");
		assert.equal(entry.check.ok, false);
		assert.ok(entry.check.problems.length >= 1);
		assert.equal(entry.check.sum, 95);
	});
});

describe("other forms real exams take", () => {
	it("reads the common heading forms, and not a part line with points", () => {
		const text = "Uppgift 1 (10p)\nx\nProblem 2 (10 p)\n3. [12 p]\nQuestion 4 (15 points)\nFråga 5: 8 poäng\n6. a) 4p\n(b) text (5 p)";
		assert.deepEqual(headingPoints(text), [{ n: 1, points: 10 }, { n: 2, points: 10 }, { n: 3, points: 12 }, { n: 4, points: 15 }, { n: 5, points: 8 }]);
	});
	it("headings are trusted only when they are question 1 to k in a row", () => {
		assert.equal(reliableHeadings([{ n: 1, points: 5 }, { n: 2, points: 5 }]), true);
		assert.equal(reliableHeadings([{ n: 1, points: 5 }, { n: 3, points: 5 }]), false, "a missing number means the reading is incomplete");
		assert.equal(reliableHeadings([{ n: 1, points: 5 }]), false);
		assert.equal(reliableHeadings([]), false);
	});
	it("reads the total in the common forms, and gives up when the exam says two different things", () => {
		assert.equal(statedTotal("Maximalt 40 poäng."), 40);
		assert.equal(statedTotal("Total marks: 30."), 30);
		assert.equal(statedTotal("Maximum 60 points"), 60);
		assert.equal(statedTotal("Max 50 p"), 50);
		assert.equal(statedTotal("Skrivningen omfattar 60 poäng totalt."), 60);
		assert.equal(statedTotal("Totalt 20 poäng. Maximalt 40 poäng."), null);
		assert.equal(statedTotal("Betyg 3 kräver 50 poäng."), null);
	});
	it("reads a written-out date", () => {
		assert.equal(examDate("Tentamen 14 januari 2023"), "2023-01-14");
		assert.equal(examDate("Exam, 3 June 2022"), "2022-06-03");
		assert.equal(examDate("Tentamen 2023-01-14", "14 januari 2020"), "2023-01-14");
	});
	it("splits several exams in one document by their dates, and leaves one exam whole (a footer repeats the date)", () => {
		const two = "Tentamen i X, 2019-01-12\n\n1. (10 p)\n\nTentamen X 2019-01-12 1 / 1\n\nOmtentamen i X, 2019-04-13\n\n1. (15 p)";
		const parts = splitExams(two);
		assert.equal(parts.length, 2);
		assert.match(parts[0]!, /10 p/);
		assert.doesNotMatch(parts[0]!, /15 p/);
		assert.match(parts[1]!, /Omtentamen/);
		assert.equal(splitExams("Tentamen i X, 2019-01-12\n1. (10 p)\nTentamen X 2019-01-12 1 / 2").length, 1);
	});
	it("a correct parse is never called wrong because the headings or the total could not be read", () => {
		const q: ParsedQuestion[] = [{ n: 1, points: 10, stem: "a", type: "explain", parts: [{ part: "a", points: 4, text: "x" }, { part: "b", points: 6, text: "y" }] }];
		assert.deepEqual(checkExam(q, { stated: null, headings: [] }), []);
		assert.deepEqual(checkExam([...q, { n: 7, points: 5, stem: "bonus", type: "other", parts: [] }], { headings: [{ n: 1, points: 10 }, { n: 2, points: 5 }].slice(0, 1) }), [], "a question with no heading is not an error");
		assert.notDeepEqual(checkExam([{ ...q[0]!, points: 9 }], {}), [], "what code can read is still checked: parts against their question");
	});

	const folder = ensureFolder("Varianter");
	const DIR = path.join("tests", "fixtures", "exam-variants");
	const ids: Record<string, string> = {};
	const call = (a: object) => fauxAssistantMessage([fauxToolCall("submit_exam", a as never, { id: "v" })], { stopReason: "toolUse" });
	const q = (n: number, points: number, parts: number[] = []): ParsedQuestion => ({ n, points, stem: `Q${n}`, type: "compute", parts: parts.map((p, k) => ({ part: LETTERS[k]!, points: p, text: `P${n}${LETTERS[k]}` })) });
	const answers: Record<string, ParsedQuestion[]> = {
		"2022-06-03": [q(1, 10, [5, 5]), q(2, 10), q(3, 20, [12, 8])],
		"2021-05-20": [q(1, 10), q(2, 10, [5, 5]), q(3, 10)],
		"2020-01-10": [q(1, 10, [4, 6]), q(2, 10, [5, 5])],
		"2019-01-12": [q(1, 10), q(2, 10)],
		"2019-04-13": [q(1, 15), q(2, 15)],
	};
	const engine = () => {
		const faux = createFauxCore({});
		const requests: string[] = [];
		const answer = (ctx: { messages: unknown[] }) => {
			const text = JSON.stringify(ctx.messages);
			requests.push(text);
			const date = Object.keys(answers).find((d) => text.includes(d))!;
			return call({ language: "sv", questions: answers[date] });
		};
		faux.setResponses(Array.from({ length: 8 }, () => answer));
		return { engine: { model: faux.getModel(), streamFn: faux.streamSimple } as PiEngine, requests };
	};

	it("the variant fixtures become exams with their status: verified, or unverified and not wrong", async () => {
		for (const name of fs.readdirSync(DIR)) ids[name] = (await library.addDocument({ folder, fileName: name, bytes: fs.readFileSync(path.join(DIR, name)) })).id;
		const { engine: e, requests } = engine();
		const bank = await buildExamBank(folder, e);
		assert.equal(requests.length, 5, "the file with two exams is read as two");
		assert.deepEqual(bank.exams.map((x) => x.date), ["2019-01-12", "2019-04-13", "2020-01-10", "2021-05-20", "2022-06-03"]);
		const by = Object.fromEntries(bank.exams.map((x) => [x.date, x]));
		assert.equal(by["2022-06-03"]!.check.status, "verified");
		assert.equal(by["2022-06-03"]!.check.stated, 40);
		assert.deepEqual(by["2022-06-03"]!.thresholds, { 3: 20, 4: 28, 5: 34 });
		assert.equal(by["2021-05-20"]!.check.status, "verified");
		assert.equal(by["2019-01-12"]!.check.status, "verified");
		assert.equal(by["2019-04-13"]!.check.sum, 30);
		assert.equal(by["2019-04-13"]!.check.stated, 30);
		assert.equal(by["2019-01-12"]!.docId, by["2019-04-13"]!.docId);
		const unread = by["2020-01-10"]!;
		assert.equal(unread.check.ok, true, "nothing wrong was found");
		assert.equal(unread.check.status, "unverified");
		assert.equal(unread.check.unverified.length, 2, "no total, no headings with points");
		assert.equal(unread.items.length, 4);
	});
	it("an exam with only some of its headings readable is checked on the total alone", async () => {
		const { engine: e } = engine();
		const bank = await buildExamBank(folder, e, { force: true, only: [ids["Tentamen 2022-06-03 (Uppgift).txt"]!] });
		assert.ok(bank.exams.length === 5);
	});
});
