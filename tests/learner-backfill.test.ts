/**
 * The one-shot back-fill of 12 Nov (src/server/learner-backfill.ts): connect MATRIS and Performance Programming, and keep what the
 * learner said of MATRIS. Through the app's own paths, idempotent. Faux model only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backfill-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const write = (rel: string, v: unknown) => { const f = path.join(PATHS.data, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
write("courses/matris.json", { title: "MATRIS", studyflowCode: "MATRIS", studyflowCourse: "MATRIS" });
write("exams/matris/skill-map.json", { version: 1, folder: "matris", draft: false, updatedAt: "now", skills: [
	{ id: "lu", name: "LU factorization" }, { id: "condition-number", name: "The conditioning of a problem" }, { id: "cancellation", name: "Subtractive cancellation" },
].map((s) => ({ ...s, description: "", prerequisites: [], sources: [] })) });
write("courses/prestanda.json", { title: "PRESTANDA", name: "Performance Programming", studyflowCode: "PRESTANDA", studyflowCourse: "PRESTANDA" });
const sessions = [{ id: "s1", title: "Hash tables", folder: "prestanda", concepts: ["open addressing", "cache line"] }];
const reading = (passed: string[], unpassed: string[]) => ({ link: "linked", openWork: 0, reading: { sfPlan: "parts-with-progress", history: "first-time", sitting: "all-past", passed, unpassed, unpassedExams: [], partsTotal: passed.length + unpassed.length } });
write("studyflow/course-facts.json", { url: "", courses: {
	MATRIS: { at: Date.now(), value: reading(["Mandatory assignments 1"], ["Written exam"]) },
	PRESTANDA: { at: Date.now(), value: reading(["Written exam"], ["Assignment: String Hash Tables"]) },
} });

const { backfill1112, backfillState, MATRIS_SAID } = await import("../src/server/learner-backfill.ts");
const { observationLog } = await import("../src/store/observe.ts");
const { learnerModel, remembered } = await import("../src/server/learner-model.ts");

let calls = 0;
const core = createFauxCore({});
core.setResponses([() => { calls++; return fauxAssistantMessage([fauxToolCall("submit_connections", { work: [], parts: [{ part: "Mandatory assignments 1", units: ["lu"] }], links: [] } as never, { id: "c1" })], { stopReason: "toolUse" }); }, () => fauxAssistantMessage("done")] as never);
const engine = { model: core.getModel(), streamFn: core.streamSimple };
const passed = async (slug: string) => (slug === "matris" ? { passed: ["Mandatory assignments 1"], unpassed: ["Written exam"], partsTotal: 2 } : { passed: ["Written exam"], unpassed: ["Assignment: String Hash Tables"], partsTotal: 2 });

describe("the back-fill of 12 Nov", () => {
	it("connects MATRIS, keeps their words about it as said, and PP's topics read familiar from the passed exam", async () => {
		const r = await backfill1112({ engine, passed, room: async () => true, sessions });
		assert.equal(calls, 1, "one model call: MATRIS's passed part (PP's exam covers its topics with none)");
		const m = learnerModel({ sessions });
		const lu = m.unit("matris", "lu");
		assert.equal(lu.level, "familiar", lu.why);
		assert.ok(lu.outside.some((o) => o.what.includes("passed-part") && o.what.includes("Mandatory")), "from the passed part");
		// Their words: said on every MATRIS unit; the error analysis units hold the lower claim, newest.
		const cond = m.unit("matris", "condition-number");
		assert.equal(cond.level, "claim", cond.why);
		assert.equal(cond.said[0]!.level < (lu.said[0]?.level ?? 1), true, "error analysis is the fuzzy part");
		assert.ok(remembered().notes.some((n) => n.said === MATRIS_SAID), "their words are kept as a note");
		const { knownView } = await import("../src/server/learner-model.ts");
		const ideas = knownView(sessions).courses.find((c) => c.slug === "matris")!.ideas;
		assert.match(ideas.find((i) => i.id === "condition-number")!.why, /^you said you are unsure of it, not shown yet/);
		assert.ok(observationLog().every((l) => l.source === "self-report" || l.source === "studyflow" || l.source === "material"), "no judged row");
		assert.deepEqual(r.profile.prestanda, { solid: 0, familiar: 2, claim: 0, unknown: 0, quiet: 0 });
		assert.equal(r.profile.matris!.quiet, 0);
	});

	it("runs once: a second call writes nothing and calls no model", async () => {
		const before = observationLog().length;
		const notes = remembered().notes.length;
		const r = await backfill1112({ engine, passed, room: async () => true, sessions });
		assert.equal(observationLog().length, before);
		assert.equal(remembered().notes.length, notes);
		assert.equal(calls, 1);
		assert.match(JSON.stringify(r.steps), /already/);
		assert.ok(backfillState(sessions).done["connect:matris"]);
	});
});
