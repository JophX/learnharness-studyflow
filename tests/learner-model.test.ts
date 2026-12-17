/**
 * One learner model, the read side (docs/design/one-learner-model.md 4.2): a unit's level comes from shown evidence only, from any
 * course; claims, self-graded cards, StudyFlow passes and graph nodes keep their own parts; the prober's judgements are stored once.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-model-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { observe } = await import("../src/store/observe.ts");
const { recordEvidence, putMemory } = await import("../src/store/learner.ts");
const { learnerModel, keepRelated } = await import("../src/server/learner-model.ts");
const { judge } = await import("../src/core/learner-model.ts");
const { gradeConcept } = await import("../src/store/review.ts");
const { newMemCard } = await import("../src/store/unit-memory.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

function course(slug: string, title: string, units: { id: string; name: string }[]): void {
	fs.mkdirSync(path.join(PATHS.data, "courses"), { recursive: true });
	fs.writeFileSync(path.join(PATHS.data, "courses", `${slug}.json`), JSON.stringify({ title, name: title, studyflowCode: slug.toUpperCase(), studyflowCourse: slug.toUpperCase() }));
	const dir = path.join(PATHS.data, "exams", slug);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder: slug, draft: false, updatedAt: "now", skills: units.map((u) => ({ ...u, description: "", prerequisites: [], sources: [] })) }));
}
course("lin", "Linear Algebra", [{ id: "matrix-mult", name: "Matrix multiplication" }, { id: "eigen", name: "Eigenvalues" }]);
course("cg", "Computer Graphics", [{ id: "mat-mul", name: "Matrix multiplication" }, { id: "projection", name: "Perspective projection" }, { id: "eigen-cg", name: "Eigenvalues" }]);

const answer = (folder: string, unit: string, item: string, correct = true, kind: "free" | "choice" = "free") =>
	observe({ item, source: "quiz", kind, correct, targets: [{ folder, unit, role: "primary", weight: 1 }] });
const claim = (folder: string, unit: string, item: string) =>
	observe({ item, source: "self-report", kind: "free", correct: true, level: "apply", targets: [{ folder, unit, role: "primary", weight: 0.39 }] });

describe("the level is computed from shown evidence only", () => {
	it("shown in another course reaches this course's unit of the same name: solid, never asked", () => {
		answer("lin", "matrix-mult", "q1");
		answer("lin", "matrix-mult", "q2");
		const k = learnerModel().unit("cg", "mat-mul");
		assert.equal(k.level, "solid");
		assert.equal(k.ask, "never");
		assert.match(k.why, /Linear Algebra/);
	});
	it("claims alone are a claim: never solid, never 'never ask', even with a strong claim in two courses", () => {
		claim("lin", "eigen", "c1");
		claim("cg", "eigen-cg", "c2");
		const k = learnerModel().unit("cg", "eigen-cg");
		assert.equal(k.level, "claim");
		assert.equal(k.ask, "if-needed");
		assert.ok(!k.shown);
		assert.equal(k.said.length, 2);
	});
	it("a claim plus one right multiple-choice answer is familiar, not solid (gap 5: the old p mixed the claim in)", () => {
		answer("cg", "eigen-cg", "mc1", true, "choice");
		const k = learnerModel().unit("cg", "eigen-cg");
		assert.equal(k.level, "familiar");
		assert.equal(k.ask, "light");
	});
	it("a claim contradicted by judged answers is unknown and asked", () => {
		claim("cg", "projection", "c3");
		answer("cg", "projection", "p1", false);
		answer("cg", "projection", "p2", false);
		const k = learnerModel().unit("cg", "projection");
		assert.equal(k.level, "unknown");
		assert.equal(k.ask, "yes");
		assert.match(k.why, /though they said/);
	});
	it("self-graded review cards give familiar at most", async () => {
		putMemory("@concept", "dot product", { card: newMemCard(new Date("2026-10-01T10:00:00Z")), log: [] }, new Date("2026-10-01T10:00:00Z"));
		for (const d of ["2026-10-02", "2026-10-06", "2026-10-20", "2026-11-10"]) await gradeConcept("dot product", 4, new Date(`${d}T10:00:00Z`));
		const k = learnerModel().about(["dot product"])[0]!;
		assert.equal(k.level, "familiar");
		assert.match(k.why, /graded themselves/);
	});
	it("the rule alone: a StudyFlow pass is familiar; met is unknown", () => {
		const base = { id: "x", name: "x", outside: [], said: [], met: [], issues: [] };
		assert.equal(judge({ ...base, outside: [{ what: "passed A1", from: "StudyFlow", passed: true }] }).level, "familiar");
		assert.equal(judge({ ...base, met: [{ where: "their knowledge graph" }] }).level, "unknown");
	});
});

describe("old rows keep working", () => {
	it("a claim an old mind_note wrote for a concept the learner never mentioned is read as nothing; a legit one stays", () => {
		fs.mkdirSync(path.join(PATHS.data, "mind"), { recursive: true });
		const at = "2026-11-12T13:46:01.523Z";
		fs.writeFileSync(path.join(PATHS.data, "mind", "notes.jsonl"), JSON.stringify({ kind: "known", said: "the 3D object is a set of points, and we need the colors", means: "m", concepts: "camera, colors", topic: "CG", at }) + "\n");
		recordEvidence("@concept", "camera", { source: "self-report", item: "claim:@concept:camera", correct: true, at: "2026-11-12T13:46:01.530Z", weight: 0.39 });
		recordEvidence("@concept", "color", { source: "self-report", item: "claim:@concept:color", correct: true, at: "2026-11-12T13:46:01.531Z", weight: 0.39 });
		recordEvidence("@concept", "camera", { source: "teacher", item: `held:camera:${at}`, correct: false, at, weight: 0.5 });
		const m = learnerModel();
		const cam = m.about(["camera"])[0]!;
		assert.equal(cam.level, "unknown");
		assert.equal(cam.said.length, 0);
		assert.ok(!cam.shown, "an old note verdict is met, not a judged answer");
		assert.equal(cam.met.length, 1);
		assert.equal(m.about(["color"])[0]!.level, "claim");
	});
});

describe("the prober's judgements are stored once and read everywhere", () => {
	it("keepRelated stores a link; the unit then carries what covers it, in every reader", () => {
		answer("lin", "eigen", "e1");
		answer("lin", "eigen", "e2");
		const before = learnerModel().ladder("cg");
		const item = before.items.find((i) => i.key === "unit:lin:eigen")!;
		assert.ok(item, JSON.stringify(before.items.map((i) => i.key)));
		assert.equal(keepRelated("cg", before.items, [{ unit: "projection", item: item.id }]), 1);
		assert.equal(keepRelated("cg", before.items, [{ unit: "projection", item: item.id }]), 0, "once");
		const after = learnerModel();
		assert.equal(after.unit("cg", "projection").level, "solid");
		assert.ok(after.ladder("cg").items.find((i) => i.key === "unit:lin:eigen")!.unitIds.includes("projection"));
	});
	it("the ladder block keeps claims apart and lists this course's units with their level and why", () => {
		const b = learnerModel().ladder("cg").block;
		assert.match(b, /Level 1: SOLID/);
		assert.match(b, /This course's units as the app knows them/);
		assert.match(b, /Matrix multiplication: SOLID/);
	});
});

describe("the write door for what is shown outside the app (step 8)", () => {
	it("recordShownOutside writes each row once, as outside: familiar, never solid, p untouched", async () => {
		const { recordShownOutside } = await import("../src/server/learner-model.ts");
		const row = { folder: "lin", unit: "outside-only", kind: "passed-part" as const, ref: "Assignment 1", outcome: "passed" as const };
		assert.equal(recordShownOutside([row]), 1);
		assert.equal(recordShownOutside([row]), 0, "the same row is not written twice");
		const m = learnerModel();
		const k = m.unit("lin", "outside-only");
		assert.ok(k.outside.some((o) => o.passed));
		assert.notEqual(k.level, "solid");
		assert.equal(m.record("lin", "outside-only")!.evidence.length, 0, "an outside row is no judged answer");
	});
});

describe("rows the old resolver merged by shared words are read under their own concept (gap 12, read-time only)", () => {
	it("a claim on 'scaling matrix' written onto 'matrix' is read as said about scaling matrix, not about matrix", async () => {
		observe({ item: "claim:@concept:scaling matrix", source: "self-report", kind: "free", correct: true, level: "explain", targets: [{ folder: "@concept", unit: "matrix", role: "primary", weight: 0.39 }] });
		const m = learnerModel();
		assert.equal(m.unit("@concept", "matrix").said.length, 0, "matrix was never claimed");
		const k = m.unit("@concept", "scaling matrix");
		assert.equal(k.level, "claim");
		const { skillStates } = await import("../src/store/learner.ts");
		assert.ok(skillStates("@concept").matrix!.evidence.some((e) => e.item === "claim:@concept:scaling matrix"), "the stored record is left as it was (nothing written)");
	});
});

describe("Profile's plain why (step 10)", () => {
	it("says each part in the learner's words", async () => {
		const { plainWhy, ASK_FOR_LEARNER, LEVEL_FOR_LEARNER } = await import("../src/core/learner-model.ts");
		const base = { outside: [], said: [], met: [], issues: [] };
		const shown = { p: 0.95, can: 0.95, right: 2, answers: 2, mastered: true, lastAt: "2026-11-12T10:00:00.000Z", from: "Linear Algebra (LIN)", course: "lin" };
		assert.match(plainWhy({ ...base, level: "solid", shown }), /^you answered 2 of 2 right in Linear Algebra \(LIN\) on 12 Nov$/);
		assert.match(plainWhy({ ...base, level: "solid", shown }, undefined, "lin"), /^you answered 2 of 2 right on 12 Nov$/);
		assert.equal(plainWhy({ ...base, level: "familiar", outside: [{ what: "outside:cg:passed-part:Assignment%201:u1", from: "x", passed: true }] }), "you passed Assignment 1 in StudyFlow");
		assert.equal(plainWhy({ ...base, level: "familiar", outside: [{ what: "outside:cg:graded-work:d1:u1", from: "x", passed: true }] }, (id) => (id === "d1" ? "Lab 2" : undefined)), "your graded work (Lab 2) shows it");
		assert.match(plainWhy({ ...base, level: "claim", said: [{ level: 0.7, at: "2026-11-12T10:00:00.000Z", from: "x" }] }), /^you said so, not shown yet on 12 Nov$/);
		assert.equal(plainWhy({ ...base, level: "unknown", met: [{ where: "x" }] }), "it came up in a session; never checked");
		assert.equal(plainWhy({ ...base, level: "unknown" }), "nothing on record yet");
		assert.equal(LEVEL_FOR_LEARNER.claim, "only said");
		assert.equal(ASK_FOR_LEARNER.never, "It won't ask you about this.");
	});
});
