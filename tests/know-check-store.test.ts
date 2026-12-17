/**
 * "What do you already know?" on disk: the marks become the prior and sit in the ledger as neutral claim rows, an
 * explanation is written through observe() at the level it showed, the prerequisites it implies are credited at reduced
 * weight, and a repeat run starts clean without losing the ledger. Numbers are hand-computed from core/know-check.ts:
 * markPrior explain 0.3645, use shaky 0.2865, ledger weights 0.39 and 0.195.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-kcstore-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { courseUnits, knowCheckStep, knowCheckView, saveMarks } = await import("../src/store/know-check.ts");
const { readAssessment } = await import("../src/store/learner.ts");
const { skillRecord, unitCan } = await import("../src/store/learner.ts");
const { observationLog, replayObservations } = await import("../src/store/observe.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
const FOLDER = "cpu";
function writeMap(folder: string, skills: { id: string; name: string; prerequisites: string[] }[], tagged: Record<string, number> = {}) {
	const dir = path.join(PATHS.data, "exams", folder);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder, draft: false, skills: skills.map((s) => ({ ...s, description: "", sources: [] })), updatedAt: "now" }));
	const items = Object.entries(tagged).map(([sk, points], n) => ({ id: `e:${n}`, n, points, stem: "q", text: `Task on ${sk}`, type: "compute", skills: [sk] }));
	if (items.length) fs.writeFileSync(path.join(dir, "bank.json"), JSON.stringify({ version: 1, folder, updatedAt: "now", exams: [{ docId: "d", file: "f", title: "T", date: "2025-01-10", items, check: { sum: 10, ok: true, status: "verified", problems: [], unverified: [] }, retried: false, parsedAt: "now" }] }));
}
writeMap(FOLDER, [
	{ id: "dependency", name: "data dependency", prerequisites: [] },
	{ id: "ooo", name: "out-of-order execution", prerequisites: ["dependency"] },
	{ id: "cache", name: "cache", prerequisites: [] },
], { ooo: 8, cache: 2 });

describe("the units of a course", () => {
	it("the skill map, heaviest exam weight first, a unit exams test is one worth a task", () => {
		const cu = courseUnits(FOLDER);
		assert.equal(cu.source, "skill-map");
		assert.deepEqual(cu.units.map((x) => x.id), ["ooo", "cache", "dependency"]);
		assert.deepEqual(cu.units.map((x) => x.applies), [true, true, false]);
	});
	it("a course without a skill map uses its concepts, as the course's own sessions name them", () => {
		const sessions = [{ id: "s1", title: "pipelines", folder: "arch", concepts: ["pipeline", "cache"] }];
		const cu = courseUnits("arch", sessions);
		assert.equal(cu.source, "concepts");
		assert.equal(cu.folder, "@concept");
		assert.deepEqual(cu.units.map((x) => x.id).sort(), ["cache", "pipeline"]);
	});
});

describe("step A: marks are a prior and a neutral claim row", () => {
	it("sets the belief, writes one claim row per mark, and moves nothing else", () => {
		const view = saveMarks(FOLDER, [], { ooo: { mark: "explain" }, cache: { mark: "use", shaky: true }, dependency: { mark: "new" } });
		const a = readAssessment(FOLDER)!;
		near(a.belief.ooo!, 0.3645);
		near(a.belief.cache!, 0.2865);
		near(a.belief.dependency!, 0.0915);
		assert.equal(a.done, false);
		const log = observationLog().filter((l) => l.source === "self-report");
		assert.equal(log.length, 3);
		const ooo = skillRecord(FOLDER, "ooo")!;
		assert.equal(ooo.state, "unknown");
		near(ooo.p, 0.3645);
		assert.equal(ooo.mem, undefined, "a claim is not a retrieval");
		near(unitCan(FOLDER, "ooo")!, 0.3645);
		const cache = skillRecord(FOLDER, "cache")!;
		near(cache.evidence[0]!.weight, 0.195);
		assert.equal(cache.evidence[0]!.issue?.text, "you said you are shaky on this");
		assert.equal(view.started, true);
		assert.equal(view.done, false);
		assert.match(view.summary.text, /^You hold none of the 3 concepts yet/);
		assert.ok(view.summary.shaky.some((x) => x.name === "cache" && /you said so/.test(x.why)));
	});
	it("replaying the ledger rebuilds the same records", () => {
		const before = JSON.parse(JSON.stringify(skillRecord(FOLDER, "ooo")));
		fs.rmSync(path.join(PATHS.data, "learner", "skills.json"), { force: true });
		assert.ok(replayObservations() > 0);
		const after = skillRecord(FOLDER, "ooo")!;
		near(after.p, before.p);
		assert.equal(after.state, before.state);
		assert.equal(after.evidence.length, before.evidence.length);
	});
	it("marking the same again writes nothing new", () => {
		const n = observationLog().length;
		saveMarks(FOLDER, [], { ooo: { mark: "explain" }, cache: { mark: "use", shaky: true }, dependency: { mark: "new" } });
		assert.equal(observationLog().length, n);
	});
	it("a concept-sourced course keeps the prior where the concept's record starts", () => {
		const sessions = [{ id: "s1", title: "pipelines", folder: "arch", concepts: ["pipeline", "cache"] }];
		saveMarks("arch", sessions, { pipeline: { mark: "heard" } });
		near(readAssessment("@concept")!.belief.pipeline!, 0.2085);
		const rec = skillRecord("@concept", "pipeline")!;
		near(rec.p, 0.2085);
		assert.equal(rec.evidence[0]!.source, "self-report");
	});
});

describe("step B: an explanation credits what it covered, and the prerequisites it rests on", () => {
	it("writes the units at the level shown, the prerequisite at half the weight, and asks no more about it", () => {
		const first = knowCheckStep(FOLDER, [], { pick: "ooo" });
		assert.equal(first.question.stop, false);
		if (first.question.stop) return;
		assert.deepEqual([first.question.unit, first.question.kind], ["ooo", "explain"], "the learner's pick is the question");
		const second = knowCheckStep(FOLDER, [], { credits: [{ unit: "ooo", level: "explain", ok: true }] });
		const rec = skillRecord(FOLDER, "ooo")!;
		const row = rec.evidence.at(-1)!;
		assert.deepEqual([row.source, row.level, row.correct, row.weight], ["probe", "explain", true, 0.8]);
		const dep = skillRecord(FOLDER, "dependency")!;
		const implied = dep.evidence.at(-1)!;
		assert.deepEqual([implied.level, implied.weight, implied.correct], ["recall", 0.4, true]);
		// The explanation lifted the belief past held for the prerequisite: it is not asked about.
		assert.ok(second.state.belief.dependency! >= 0.85);
		assert.ok(!second.question.stop && second.question.unit !== "dependency");
		assert.equal(readAssessment(FOLDER)!.pending?.unit, second.question.stop ? undefined : second.question.unit);
	});
	it("a question the app asked that gets no credit is recorded as a miss, in plain words", () => {
		const a = readAssessment(FOLDER)!;
		const pending = a.pending!;
		const out = knowCheckStep(FOLDER, [], { credits: [{ unit: pending.unit === "cache" ? "ooo" : "cache", level: "recall", ok: true }] });
		const miss = out.assessment.credits!.find((c) => c.unit === pending.unit && !c.ok);
		assert.ok(miss, "the unit asked and not shown is a miss");
		assert.equal(miss!.note, "not shown when asked");
	});
	it("the view tells the result and the repeat run starts clean, keeping the ledger", async () => {
		const view = knowCheckView(FOLDER);
		assert.ok(view.started);
		assert.ok(view.rows.find((r) => r.id === "ooo")!.explained);
		const n = observationLog().length;
		const known = unitCan(FOLDER, "ooo")!;
		const again = saveMarks(FOLDER, [], { ooo: { mark: "use" } });
		assert.equal(readAssessment(FOLDER)!.credits!.length, 0);
		assert.equal(again.done, false);
		assert.ok(observationLog().length > n, "the new mark is one more claim row");
		assert.ok(skillRecord(FOLDER, "ooo")!.evidence.some((e) => e.source === "probe"), "what the last run showed is still in the record");
		// ooo was shown by evidence: a new mark of 'use' (prior 0.423) does not pull it below what the model holds.
		// The mark moves it by this learner's own reliability (learned from claim/answer pairs; the published 0.39 until they exist).
		const { selfReliability } = await import("../src/store/self-report.ts");
		const { markPrior } = await import("../src/core/know-check.ts");
		near(readAssessment(FOLDER)!.belief.ooo!, Math.max(markPrior("use", false, undefined, selfReliability()), known), 1e-6); // from what the model holds, never below the new mark
	});
});

describe("step A by topic group, and course names", () => {
	it("groups follow the concept tree, a group mark is one claim row per unit, the course's own suffix is not shown", async () => {
		const { markGroup } = await import("../src/core/know-check.ts");
		fs.mkdirSync(path.join(PATHS.data, "mind"), { recursive: true });
		fs.writeFileSync(path.join(PATHS.data, "mind", "tree.json"), JSON.stringify({
			themes: [{ id: "theme:0", label: "t", summary: "" }],
			topics: [{ id: "topic:0.0", label: "Memory hierarchy", summary: "", theme: "theme:0" }, { id: "topic:0.1", label: "Branches", summary: "", theme: "theme:0" }],
			home: { "cache line": "topic:0.0", "tlb": "topic:0.0", "branch predictor": "topic:0.1", "btb": "topic:0.1", "vector (grp)": "topic:0.1" }, also: {},
		}));
		const sessions = [{ id: "g1", title: "g", folder: "grp", concepts: ["cache line", "tlb", "branch predictor", "btb", "vector (grp)"] }];
		const view = knowCheckView("grp", sessions);
		assert.equal(view.source, "concepts");
		assert.ok(view.units.some((x) => x.name === "vector" && x.id === "vector (grp)"), "suffix naming this very course is dropped from the shown name");
		assert.deepEqual(view.groups.map((g) => [g.label, g.unitIds.length]), [["Branches", 3], ["Memory hierarchy", 2]]);
		const before = observationLog().filter((l) => l.source === "self-report").length;
		const mem = view.groups.find((g) => g.label === "Memory hierarchy")!;
		const after2 = saveMarks("grp", sessions, markGroup({}, mem.unitIds, "explain"));
		assert.equal(observationLog().filter((l) => l.source === "self-report").length - before, 2, "one claim per unit in the group");
		assert.deepEqual(Object.keys(after2.marks).sort(), [...mem.unitIds].sort());
		assert.equal(skillRecord("@concept", "tlb")!.state, "unknown", "a group mark is a claim, never evidence");
	});
});

describe("no cap on a skill map", () => {
	it("every skill of a curated map is a unit, heaviest exam weight first", () => {
		writeMap("bigmap", Array.from({ length: 55 }, (_, i) => ({ id: `s${i}`, name: `skill ${i}`, prerequisites: [] })), { s54: 9, s3: 4 });
		const cu = courseUnits("bigmap");
		assert.equal(cu.source, "skill-map");
		assert.equal(cu.units.length, 55);
		assert.deepEqual(cu.units.slice(0, 2).map((x) => x.id), ["s54", "s3"]);
		assert.deepEqual(knowCheckView("bigmap", []).groups, [], "no plan modules: the list stays flat");
	});
});

describe("a pick the teacher passed over is released, not failed", () => {
	it("a pending pick not put to the learner writes no miss and does not count as asked; one that was asked still does", async () => {
		const { askedSinceProbe } = await import("../src/agent/tools/probe.ts");
		saveMarks(FOLDER, [], {});
		const first = knowCheckStep(FOLDER, [], { pick: "cache" });
		assert.ok(!first.question.stop && first.question.unit === "cache");
		const lines = observationLog().length;
		const passed = knowCheckStep(FOLDER, [], { credits: [{ unit: "ooo", level: "explain", ok: true }], pendingAsked: () => false });
		assert.ok(!passed.assessment.credits!.some((c) => c.unit === "cache"), "no credit row for the passed-over pick");
		assert.ok(!observationLog().slice(lines).some((l) => l.targets.some((t) => t.unit === "cache")), "nothing written to the ledger for it");
		assert.ok(!passed.assessment.asked.includes("cache"), "not counted as asked");
		const asked = knowCheckStep(FOLDER, [], { pick: "cache" });
		assert.ok(!asked.question.stop && asked.question.unit === "cache");
		const missed = knowCheckStep(FOLDER, [], { credits: [{ unit: "ooo", level: "recall", ok: true }], pendingAsked: (n) => n === "cache" });
		assert.ok(missed.assessment.credits!.some((c) => c.unit === "cache" && !c.ok && c.asked), "asked and not shown stays a miss");
		// The check on the transcript: a question tool call naming the unit since the last probe_next result.
		const call = (name: string, q: string) => ({ role: "assistant", content: [{ type: "toolCall", id: "x", name, arguments: { question: q } }] }) as never;
		const result = { role: "toolResult", toolName: "probe_next", content: [] } as never;
		assert.equal(askedSinceProbe([call("ask_user_question", "Explain the cache to me")], "cache"), true);
		assert.equal(askedSinceProbe([call("ask_user_question", "Explain the conditional branch")], "semantics"), false);
		assert.equal(askedSinceProbe([call("ask_user_question", "Explain the cache"), result], "cache"), false, "an earlier exchange does not count");
	});
});

describe("the check's own prior from what the model holds reads judged answers only (one learner model, open item)", () => {
	it("a mark's claim prior never raises what the check takes as already shown", async () => {
		writeMap("kc2", [{ id: "x", name: "the x idea", prerequisites: [] }]);
		saveMarks("kc2", [], { x: { mark: "explain" } });
		const { observe } = await import("../src/store/observe.ts");
		observe({ item: "kc2:q1", source: "probe", kind: "free", correct: true, targets: [{ folder: "kc2", unit: "x", role: "primary", weight: 1 }] });
		const mixed = unitCan("kc2", "x")!;
		const { shownOf } = await import("../src/core/learner-model.ts");
		const { memoryRecall } = await import("../src/store/unit-memory.ts");
		const rec = skillRecord("kc2", "x")!;
		const shown = shownOf(rec.evidence, memoryRecall(rec, new Date()), "")!.can;
		assert.ok(mixed > shown, `the stored p mixes the claim prior in (${mixed} > ${shown})`);
		saveMarks("kc2", [], {});
		const belief = readAssessment("kc2")!.belief.x!;
		assert.ok(belief < mixed - 1e-6, `the check's prior ${belief} does not take the mixed ${mixed}`);
	});
});
