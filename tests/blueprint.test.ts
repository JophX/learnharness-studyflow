/**
 * C07: the draft skill map, the exam items tagged with skills, and the blueprint aggregated by code (DESIGN 5.2): each
 * skill's share of the exam points across the years, the recurring templates, the grade ladder from the thresholds.
 * The numbers are the gold-tagged Reglerteknik items (tests/fixtures/semester-gold) computed by hand: an item's points
 * are split equally between its skills.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { computeBlueprint, type BlueprintExam } from "../src/core/blueprint.ts";
import type { ExamBank } from "../src/core/exam-bank.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-blueprint-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { writeBank } = await import("../src/server/course-setup/exams.ts");
const { buildBlueprint, draftSkillMap, readSkillMap, tagExamBank } = await import("../src/server/course-setup/skill-map.ts");

type GoldExam = { date: string; totalPoints: number; thresholds: Record<string, number>; items: { n: number; points: number; skills: string[] }[] };
const gold = (JSON.parse(fs.readFileSync("tests/fixtures/semester-gold/reglerteknik-gold.json", "utf8")) as { exams: GoldExam[] }).exams;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const goldExams = (): BlueprintExam[] => gold.map((e) => ({ id: e.date, total: e.totalPoints, items: e.items.map((i) => ({ points: i.points, skills: i.skills })) }));
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} ${a} is not ${b}`);

describe("the blueprint on gold-tagged items, by hand", () => {
	const bp = computeBlueprint(goldExams(), gold[0]!.thresholds);
	const skill = (name: string) => bp.skills.find((s) => s.skill === name)!;
	it("counts exams and points, and an item's points split equally between its skills", () => {
		assert.equal(bp.exams, 3);
		assert.equal(bp.totalPoints, 300);
		assert.equal(bp.untaggedShare, 0);
		near(bp.skills.reduce((a, s) => a + s.points, 0), 300, "all points are placed");
		near(bp.skills.reduce((a, s) => a + s.share, 0), 1, "shares sum to one");
		// least squares: 20 points, 2 skills, every year = 10 + 10 + 10
		assert.equal(skill("least squares").points, 30);
		near(skill("least squares").share, 0.1);
		near(skill("least squares").avgPoints, 10);
		assert.equal(skill("least squares").exams, 3);
		// Routh-Hurwitz: 20/2 in 2023, 20/3 in 2024, 20/2 in 2025
		near(skill("Routh-Hurwitz").points, 10 + 20 / 3 + 10);
		// stability: 5 + 10 | 3.75 + 20/3 | 6 + 10
		near(skill("stability").points, 15 + 3.75 + 20 / 3 + 16);
		near(skill("stability").share, (15 + 3.75 + 20 / 3 + 16) / 300);
		assert.equal(skill("block diagram").points, 5);
		assert.equal(skill("PID control").exams, 2);
	});
	it("orders skills by their points, ties by name", () => {
		assert.deepEqual(bp.skills.slice(0, 5).map((s) => s.skill), ["stability", "least squares", "system identification", "PID control", "Routh-Hurwitz"]);
	});
	it("recurring templates are the skills on at least 60% of the exams, at least two", () => {
		const rec = bp.recurring.map((s) => s.skill);
		for (const s of ["stability", "least squares", "system identification", "Routh-Hurwitz", "PID control", "poles", "overshoot", "transfer function", "step response", "time constant", "feedback", "second-order system", "damping ratio", "P controller", "steady-state error", "integral action"]) assert.ok(rec.includes(s), s);
		for (const s of ["block diagram", "dominant pole", "integrator windup", "Ziegler-Nichols", "open-loop control", "closed-loop control"]) assert.ok(!rec.includes(s), s);
	});
	it("the grade ladder adds the heaviest skills until a grade's points are covered", () => {
		assert.deepEqual(bp.ladder.map((t) => t.grade), ["3", "4", "5"]);
		assert.deepEqual(bp.ladder[0]!.skills, ["stability", "least squares", "system identification", "PID control", "Routh-Hurwitz"]);
		near(bp.ladder[0]!.cumulative, (41.416666666 + 30 + 30 + 26.666666666 + 26.666666666) / 3);
		assert.deepEqual(bp.ladder[1]!.skills, ["poles", "overshoot", "integral action", "P controller", "steady-state error"]);
		assert.deepEqual(bp.ladder[2]!.skills, ["transfer function", "step response", "time constant", "feedback"]);
		assert.ok(bp.ladder.every((t) => t.reachable));
		assert.ok(bp.ladder.every((t, i) => t.cumulative >= t.points && (i === 0 || t.cumulative > bp.ladder[i - 1]!.cumulative)));
		near(bp.ladder[2]!.points, 85);
	});
});

describe("small cases", () => {
	it("untagged items are counted apart, not given to a skill", () => {
		const bp = computeBlueprint([{ id: "a", items: [{ points: 6, skills: ["x"] }, { points: 4, skills: [] }] }]);
		assert.equal(bp.totalPoints, 10);
		near(bp.untaggedShare, 0.4);
		near(bp.skills[0]!.share, 0.6);
		assert.deepEqual(bp.recurring, [], "one exam makes no recurrence");
		assert.deepEqual(bp.ladder, []);
	});
	it("a grade that the tagged points cannot cover is marked not reachable", () => {
		const bp = computeBlueprint([{ id: "a", items: [{ points: 6, skills: ["x"] }, { points: 4, skills: [] }] }], { "3": 8 });
		assert.equal(bp.ladder[0]!.reachable, false);
		assert.deepEqual(bp.ladder[0]!.skills, ["x"]);
	});
	it("the same skill twice on one item counts once", () => {
		const bp = computeBlueprint([{ id: "a", items: [{ points: 10, skills: ["x", "x", "y"] }] }]);
		assert.equal(bp.skills.find((s) => s.skill === "x")!.points, 5);
	});
});

describe("skill map, tags and blueprint from a folder", () => {
	const folder = ensureFolder("Reglerteknik");
	const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
	const names = [...new Set(gold.flatMap((e) => e.items.flatMap((i) => i.skills)))];
	let lectureId = "";
	const dateOf = (messages: unknown) => ["2023-01-14", "2024-01-12", "2025-01-11"].find((d) => JSON.stringify(messages).includes(d))!;
	const call = (name: string, args: object, i = 0) => fauxAssistantMessage([fauxToolCall(name, args as never, { id: `c${i}` })], { stopReason: "toolUse" });
	const engineOf = (...responses: ((ctx: { messages: unknown[] }) => ReturnType<typeof call>)[]) => {
		const faux = createFauxCore({});
		const requests: string[] = [];
		faux.setResponses(responses.map((r) => (ctx: { messages: unknown[] }) => { requests.push(JSON.stringify(ctx.messages)); return r(ctx); }));
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		return { engine, requests };
	};
	const mapAnswer = (extra: object = {}) => ({
		skills: names.map((n, k) => ({ id: slug(n), name: n, description: `${n}.`, prerequisites: k > 0 && n === "overshoot" ? [slug("second-order system")] : [], sources: [lectureId] })),
		...extra,
	});

	it("is set up with a lecture note and the bank the exams were parsed into", async () => {
		for (const name of ["RT1101 F3 - Stabilitet och poler.pdf", "RT1101 Övning 1 - Stabilitet och stegsvar.pdf"]) {
			const d = await library.addDocument({ folder, fileName: name, bytes: fs.readFileSync(path.join("tests", "fixtures", "semester", "Reglerteknik", name)) });
			if (name.includes("F3")) lectureId = d.id;
		}
		const bank: ExamBank = {
			version: 1, folder, updatedAt: "now",
			exams: gold.map((e) => ({
				docId: "x" + e.date, file: e.date, title: e.date, date: e.date, year: Number(e.date.slice(0, 4)), thresholds: e.thresholds, totalStated: e.totalPoints, retried: false, parsedAt: "now",
				check: { sum: e.totalPoints, ok: true, status: "verified" as const, problems: [], unverified: [] },
				items: e.items.map((i) => ({ id: `${e.date}:${i.n}`, n: i.n, points: i.points, stem: `Q${i.n}`, text: `Q${i.n}`, type: "compute" as const })),
			})),
		};
		writeBank(bank);
	});

	it("a draft skill map from the lecture material, kept with its sources", async () => {
		const { engine, requests } = engineOf(() => call("submit_skill_map", mapAnswer()));
		const map = await draftSkillMap(folder, engine);
		assert.equal(requests.length, 1);
		assert.match(requests[0]!, /Stabilitet/);
		assert.doesNotMatch(requests[0]!, /Tentamen i Reglerteknik/, "exams are not lecture material");
		assert.equal(map.skills.length, names.length);
		assert.deepEqual(readSkillMap(folder)!.skills.map((s) => s.id), names.map(slug));
		assert.equal(map.skills[0]!.sources[0]!.docId, lectureId);
	});

	it("a prerequisite or source that does not exist is sent back once, and dropped if it stays", async () => {
		const bad = () => call("submit_skill_map", { skills: [{ id: "a", name: "A", description: "", prerequisites: ["zzz"], sources: ["nodoc"] }, { id: "b", name: "B", description: "", prerequisites: ["a"], sources: [lectureId] }] });
		const { engine, requests } = engineOf(bad, bad);
		const map = await draftSkillMap(folder, engine, { save: false });
		assert.equal(requests.length, 2);
		assert.match(requests[1]!, /zzz/);
		assert.deepEqual(map.skills.map((s) => [s.id, s.prerequisites, s.sources.length]), [["a", [], 0], ["b", ["a"], 1]]);
	});

	it("exam items are tagged with skills of the map, one call per exam; an unknown skill id is sent back once", async () => {
		const tagsOf = (date: string, bad = false) => ({
			items: gold.find((g) => g.date === date)!.items.map((i) => ({ id: `${date}:${i.n}`, skills: bad && i.n === 1 ? ["nonsense"] : i.skills.map(slug) })),
		});
		const answer = (ctx: { messages: unknown[] }) => call("submit_exam_tags", tagsOf(dateOf(ctx.messages)));
		const firstBad = (ctx: { messages: unknown[] }) => call("submit_exam_tags", tagsOf(dateOf(ctx.messages), true));
		const { engine, requests } = engineOf(firstBad, answer, answer, answer);
		const bank = await tagExamBank(folder, engine);
		assert.equal(requests.length, 4, "three exams, one send back");
		assert.match(requests[1]!, /nonsense/);
		for (const e of bank.exams) for (const i of e.items) assert.deepEqual(i.skills, gold.find((g) => g.date === e.date)!.items.find((x) => x.n === i.n)!.skills.map(slug), i.id);
		const again = await tagExamBank(folder, engineOf().engine);
		assert.equal(again.exams.length, 3, "tagged exams are not asked again");
	});

	it("the blueprint is built from the saved bank and map, with skill names, and saved as blueprint.json", () => {
		const bp = buildBlueprint(folder);
		const direct = computeBlueprint(goldExams(), gold[2]!.thresholds);
		assert.deepEqual(bp.skills.map((s) => [s.skill, s.points]), direct.skills.map((s) => [s.skill, s.points]));
		assert.deepEqual(bp.ladder.map((t) => t.skills), direct.ladder.map((t) => t.skills));
		assert.ok(fs.existsSync(path.join(DATA, "exams", folder, "blueprint.json")));
		assert.equal(bp.exams, 3);
	});
});
