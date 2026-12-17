/**
 * A course StudyFlow shows passed (in full, or its exam) makes every topic of it familiar, shown outside the app, for every course
 * (user feedback, 12 Nov, of Performance Programming: "I passed with like the minimum, bare minimum to pass. So all the topics there should
 * be marked familiar, but not like very well known."). Read by the model from the kept StudyFlow facts; nothing written. A passed
 * assignment alone does not: what it exercised is the material step's judgement.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-passed-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const write = (rel: string, v: unknown) => { const f = path.join(PATHS.data, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const course = (slug: string, title: string, name: string) => write(`courses/${slug}.json`, { title, name, studyflowCode: title, studyflowCourse: title });
const reading = (passed: string[], unpassed: string[], extra: Record<string, unknown> = {}) => ({ link: "linked", openWork: 0, reading: { sfPlan: "parts-with-progress", history: "first-time", sitting: "all-past", passed, unpassed, unpassedExams: [], partsTotal: passed.length + unpassed.length, ...extra } });

// PP: no skill map, its topics are the concepts filed under it. Its exam is passed, an assignment is not (as StudyFlow has it today).
course("pp", "PRESTANDA", "Performance Programming");
// MATRIS: a skill map; only assignments passed, the exam awaits its result.
course("mx", "MATRIS", "Matrix Computations");
write("exams/mx/skill-map.json", { version: 1, folder: "mx", draft: false, updatedAt: "now", skills: [{ id: "cond", name: "Condition number", description: "", prerequisites: [], sources: [] }] });
// A course passed in full, with a skill map.
course("ai", "AI", "Artificial Intelligence");
write("exams/ai/skill-map.json", { version: 1, folder: "ai", draft: false, updatedAt: "now", skills: [{ id: "search", name: "Heuristic search", description: "", prerequisites: [], sources: [] }] });
// The kept StudyFlow facts (a reading kept from before passedExams existed has no such field: PP's is one).
write("studyflow/course-facts.json", { url: "", courses: {
	PRESTANDA: { at: Date.now(), value: reading(["Written exam"], ["Assignment: String Hash Tables"]) },
	MATRIS: { at: Date.now(), value: reading(["Mandatory assignments 1", "Mandatory assignments 2"], ["Written exam"], { passedExams: [] }) },
	AI: { at: Date.now(), value: reading(["Assignment 1", "Exam"], [], { passedExams: ["Exam"] }) },
} });

const { learnerModel, knownView } = await import("../src/server/learner-model.ts");
const { topicsPassed } = await import("../src/core/passport-facts.ts");
const sessions = [{ id: "s1", title: "Hash tables", folder: "pp", concepts: ["open addressing", "cache line"] }];

describe("a passed course or exam makes every topic of it familiar", () => {
	it("a passed exam: every concept filed under the course is familiar, shown outside the app, never solid, p untouched", () => {
		const m = learnerModel({ sessions });
		const units = m.course("pp");
		assert.equal(units.length, 2);
		for (const k of units) {
			assert.equal(k.level, "familiar", `${k.name}: ${k.why}`);
			assert.match(k.why, /passed Written exam/);
			assert.match(k.why, /not well known/);
			assert.equal(k.shown, undefined, "no judged answer");
		}
	});

	it("Profile lists them as familiar, not as 'not shown yet'", () => {
		const pp = knownView(sessions).courses.find((c) => c.slug === "pp")!;
		assert.equal(pp.quiet, 0);
		assert.deepEqual(pp.ideas.map((i) => i.levelWords), ["familiar", "familiar"]);
		assert.match(pp.ideas[0]!.why, /StudyFlow shows you passed Written exam/);
	});

	it("a course passed in full: its skill-map units are familiar", () => {
		assert.equal(learnerModel().unit("ai", "search").level, "familiar");
	});

	it("passed assignments alone make nothing familiar wholesale (the exam awaits)", () => {
		const k = learnerModel().unit("mx", "cond");
		assert.equal(k.level, "unknown", k.why);
	});

	it("the material step says it on the receipt, and judges no passed part one by one when the exam is passed", async () => {
		const { connectMaterial } = await import("../src/server/material/connect.ts");
		const c = await connectMaterial("mx", { passed: { passed: ["Written exam", "Mandatory assignments 1"], unpassed: ["Assignment 4"], partsTotal: 3, passedExams: ["Written exam"] }, engine: undefined });
		assert.deepEqual(c.familiar.map((f) => [f.unit, f.why]), [["cond", "you passed Written exam in StudyFlow"]]);
		assert.equal(c.written, 0, "nothing written: the model reads the pass from StudyFlow itself");
		assert.equal(c.coursePassed, false);
	});

	it("the rule alone", () => {
		assert.deepEqual(topicsPassed({ passed: ["Written exam"], unpassed: ["Assignment"], partsTotal: 2 }), { how: "exam", what: "Written exam" });
		assert.deepEqual(topicsPassed({ passed: ["A1", "A2"], unpassed: [], partsTotal: 2 }), { how: "course", what: "the course" });
		assert.equal(topicsPassed({ passed: ["Mandatory assignments 1"], unpassed: ["Written exam"], partsTotal: 2, passedExams: [] }), null);
		assert.equal(topicsPassed(undefined), null);
	});
});
