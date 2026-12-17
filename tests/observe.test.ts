/** U02a: one door for every method. An observation has several targets; the ledger replays into the same skills.json. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-observe-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { evidenceTools } = await import("../src/agent/tools/evidence.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { lessonReportTools } = await import("../src/agent/tools/lesson-report.ts");
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const learner = await import("../src/store/learner.ts");
const { observe, observationLog, replayObservations } = await import("../src/store/observe.ts");
const { recordBridgeOutcome } = await import("../src/store/bridges.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, concepts: string[], requires: string[] = []) => ({ id, statement: `can do ${id}`, concepts, requires, plannedMin: 15, examWeight: 0.25, depth: "working" });
const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
const slug = folders.writeCourseV2({ title: "Observe Course", plan: {
	version: 2, course: "x", kind: "course", title: "Observe Course", goal: { statement: "pass" },
	modules: [{ id: "m1", title: "M", why: "w", requires: [], skills: [skill("m1.k1", ["row reduction"]), skill("m1.k2", ["pivot"], ["m1.k1"])], brief, supports: [] }],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never });
const skillsPath = path.join(DATA, "learner", "skills.json");
const skillsFile = () => JSON.parse(fs.readFileSync(skillsPath, "utf8"));
const weights = (folder: string, unit: string) => learner.skillRecord(folder, unit)!.evidence.map((e) => e.weight);

async function drive(calls: { name: string; args: object }[], make: (chatId: string) => Record<string, never>): Promise<string[]> {
	const chatId = chatStore.createChat("lesson").id;
	chatStore.setFolder(chatId, slug);
	const faux = createFauxCore({});
	faux.setResponses([...calls.map((c, i) => fauxAssistantMessage([fauxToolCall(c.name, c.args as never, { id: `c${i}` })], { stopReason: "toolUse" })), fauxAssistantMessage([fauxText("done")])]);
	let last: { role: string; content?: unknown }[] = [];
	const streamFn: typeof faux.streamSimple = (model, context, options) => { last = context.messages as never; return faux.streamSimple(model, context, options); };
	await createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn }, tools: make(chatId) as never }).prompt("go");
	return last.filter((m) => m.role === "toolResult").map((m) => (m.content as { text?: string }[]).map((c) => c.text ?? "").join(""));
}

describe("observe", () => {
	it("writes one row per target, the skill's concepts at 0.3, and one ledger line", () => {
		const before = observationLog().length;
		observe({ item: "q-uses", source: "teacher", correct: true, targets: [
			{ folder: slug, unit: "m1.k1", role: "primary", weight: 1 },
			{ folder: "@concept", unit: "eigenvalue", role: "required", weight: 0.5 },
			{ folder: "@link", unit: "eigenvalue|row reduction", role: "link", weight: 1 },
		] });
		assert.deepEqual(weights(slug, "m1.k1"), [1]);
		assert.deepEqual(weights("@concept", "eigenvalue"), [0.5]);
		assert.deepEqual(weights("@link", "eigenvalue|row reduction"), [1]);
		assert.deepEqual(weights("@concept", "row reduction"), [0.3]);
		const log = observationLog();
		assert.equal(log.length, before + 1);
		assert.equal(log.at(-1)!.item, "q-uses");
		assert.equal(log.at(-1)!.targets.length, 4);
	});
	it("carries predicted (Can just before the answer, here p x R with R near 1) into the row and the ledger, and level, conditions, minutes", () => {
		const p = learner.skillRecord(slug, "m1.k1")!.p;
		observe({ item: "q2", source: "exam", correct: false, level: "apply", conditions: ["exam", "timed"], minutes: 4, targets: [{ folder: slug, unit: "m1.k1", role: "primary", weight: 1 }] });
		const e = learner.skillRecord(slug, "m1.k1")!.evidence.at(-1)!;
		assert.ok(Math.abs(e.predicted! - p) < 1e-3);
		assert.deepEqual([e.level, e.conditions, e.minutes], ["apply", ["exam", "timed"], 4]);
		assert.ok(Math.abs(observationLog().at(-1)!.targets[0]!.predicted! - p) < 1e-3);
	});
	it("resolves a skill-map id to the plan skills before writing, so the ledger holds real units", () => {
		observe({ item: "q3", source: "exam", correct: true, targets: [{ folder: slug, unit: "m1.k2", role: "primary", weight: 1 }] });
		assert.equal(observationLog().at(-1)!.targets[0]!.unit, "m1.k2");
	});
	it("replaying observations.jsonl into an empty store rebuilds skills.json exactly", () => {
		observe({ item: "q4", source: "teacher", correct: false, issue: { kind: "misconception", text: "thinks rows commute" }, targets: [{ folder: slug, unit: "m1.k2", role: "primary", weight: 1 }] });
		const had = JSON.stringify(skillsFile());
		fs.rmSync(skillsPath);
		const n = replayObservations();
		assert.ok(n >= 4);
		assert.equal(JSON.stringify(skillsFile()), had);
		assert.equal(observationLog().length, n, "replaying does not append to the ledger");
	});
});

describe("the evidence tool with uses", () => {
	it("an answer that used an old idea writes the skill (1), the old unit (0.5), the link (1) and the concept (0.3)", async () => {
		const [r] = await drive([{ name: "evidence", args: { skill: "m1.k2", correct: true, item: "pivot-with-old", uses: ["Determinant"] } }], (chatId) => evidenceTools({ chatId, chatStore }) as never);
		assert.match(r!, /m1\.k2/);
		const rec = learner.skillRecord(slug, "m1.k2")!;
		assert.equal(rec.evidence.at(-1)!.weight, 1);
		assert.deepEqual(weights("@concept", "determinant"), [0.5]);
		assert.deepEqual(weights("@link", "determinant|pivot"), [1]);
		assert.ok(weights("@concept", "pivot").includes(0.3));
		assert.equal(observationLog().at(-1)!.item, "pivot-with-old");
	});
	it("uses may name another skill of this course", async () => {
		await drive([{ name: "evidence", args: { skill: "m1.k2", correct: true, item: "uses-skill", uses: ["m1.k1"] } }], (chatId) => evidenceTools({ chatId, chatStore }) as never);
		assert.equal(learner.skillRecord(slug, "m1.k1")!.evidence.at(-1)!.item, "uses-skill");
		assert.equal(learner.skillRecord(slug, "m1.k1")!.evidence.at(-1)!.weight, 0.5);
	});
});

describe("bridges", () => {
	it("a failed bridge opens a gap on the old unit and leaves mind/notes.jsonl untouched", async () => {
		await recordBridgeOutcome({ concept: "Chain Rule", via: "backpropagation", outcome: "failed", evidence: "cannot see the derivative", chatId: "c1" });
		const rec = learner.skillRecord("@concept", "chain rule")!;
		assert.equal(rec.evidence.at(-1)!.correct, false);
		assert.equal(rec.evidence.at(-1)!.issue!.kind, "gap");
		assert.equal(rec.evidence.at(-1)!.source, "bridge");
		assert.deepEqual(weights("@link", "backpropagation|chain rule"), [1]);
		assert.equal(fs.existsSync(path.join(DATA, "mind", "notes.jsonl")), false);
	});
	it("a success is a right row at 0.5 on the old unit and 1 on the link; a mention writes nothing", async () => {
		await recordBridgeOutcome({ concept: "Pole", via: "eigenvalue", outcome: "success" });
		assert.deepEqual(weights("@concept", "pole"), [0.5]);
		assert.deepEqual(weights("@link", "eigenvalue|pole"), [1]);
		const n = observationLog().length;
		await recordBridgeOutcome({ concept: "Pole", via: "eigenvalue", outcome: "mention" });
		assert.equal(observationLog().length, n);
	});
});

describe("quiz sync and lesson reports", () => {
	it("graded quiz answers go through observe", () => {
		const n = observationLog().length;
		const messages = [
			{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "quiz", arguments: { nodeId: "m1.k1" } }] },
			{ role: "toolResult", toolName: "quiz", toolCallId: "t1", details: { kind: "quiz", correct: true, answeredAt: "2026-11-01T10:00:00Z" } },
		];
		assert.equal(learner.syncQuizEvidence(slug, messages), 1);
		assert.equal(observationLog().length, n + 1);
		assert.equal(observationLog().at(-1)!.source, "quiz");
		assert.equal(learner.syncQuizEvidence(slug, messages), 0);
	});
	it("lesson_report refuses a skill id the plan does not have, and still takes free narrative with no plan", async () => {
		const report = { skills: [{ skill: "m9.k9", evidence: "e", held: "solid" }], misconceptions: [], pace: "steady", words: [] };
		const chatId = chatStore.createChat("lesson").id;
		chatStore.setFolder(chatId, slug);
		const tools = lessonReportTools({ chatId, chatStore });
		const res = (await tools.lesson_report!.execute("r1", report as never)) as { isError?: boolean; content: { text?: string }[] };
		assert.equal(res.isError, true);
		assert.match(res.content.map((c) => c.text).join(""), /m1\.k1/);
		const ok = (await tools.lesson_report!.execute("r2", { ...report, skills: [{ skill: "m1.k1", evidence: "e", held: "solid" }] } as never)) as { isError?: boolean };
		assert.notEqual(ok.isError, true);
	});
});
