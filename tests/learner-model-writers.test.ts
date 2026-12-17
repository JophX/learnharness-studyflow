/**
 * One learner model, the write side (docs/design/one-learner-model.md 4.1): every row has a basis, review cards are self-graded,
 * mind_note writes only what the learner's words carry, one answer is one row, labs go through observe(), and the self-report
 * reliability is computed from real claim and shown pairs only. The live 12 Nov CG cases are replayed.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-writers-"));
process.env.LH_DATA_DIR = DATA;
const { rowBasis, stampBasis, movesP } = await import("../src/core/learner-basis.ts");
const { mentions, noteRows, answeredQuestion } = await import("../src/core/note-rows.ts");
const { observe, observationLog, answerKey } = await import("../src/store/observe.ts");
const { skillRecord } = await import("../src/store/learner.ts");
const { traceSkill, BKT } = await import("../src/core/bkt.ts");
const { claimPairs } = await import("../src/core/self-report.ts");
const { mindTools } = await import("../src/agent/tools/mind.ts");
const { evidenceTools } = await import("../src/agent/tools/evidence.ts");
const { gradeConcept } = await import("../src/store/review.ts");
const { putMemory } = await import("../src/store/learner.ts");
const { newMemCard } = await import("../src/store/unit-memory.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const store = (messages: unknown[], extra: Record<string, unknown> = {}) => ({ getChat: () => ({ messages, ...extra }), setFolder() {}, patchChat() {}, listChats: () => [], renameChat: () => ({}) }) as never;
const asked = (q: string, a: string, t = 1) => [{ role: "assistant", content: [{ type: "text", text: q }], timestamp: t }, { role: "user", content: a, timestamp: t + 1 }];

describe("every row has a basis", () => {
	it("observe stamps it from the one table; a caller may only lower it", () => {
		const l = observe({ item: "q1", source: "quiz", correct: true, targets: [{ folder: "@concept", unit: "stamp a", role: "primary", weight: 1 }] });
		assert.equal(l.basis, "shown");
		assert.equal(skillRecord("@concept", "stamp a")!.evidence[0]!.basis, "shown");
		assert.equal(stampBasis("quiz", "outside"), "outside");
		assert.equal(stampBasis("self-report", "shown"), "said");
		assert.equal(stampBasis("card"), "self-graded");
	});
	it("an old row without a basis gets one from its source; an old note verdict (held:) is read as met", () => {
		assert.equal(rowBasis({ source: "teacher", item: "what is x" }), "shown");
		assert.equal(rowBasis({ source: "teacher", item: "held:camera:2026-11-12T13:46:01.523Z" }), "met");
		assert.equal(rowBasis({ source: "self-report" }), "said");
		assert.equal(rowBasis({ source: "made-up" }), "met");
	});
	it("only shown rows move p", () => {
		const row = (source: string, item: string) => ({ at: item, item, source, correct: true, hinted: false, kind: "free" as const, weight: 1 });
		assert.equal(traceSkill(BKT.prior, [row("card", "a"), row("card", "b"), row("self-report", "c"), row("studyflow", "d")]).p, BKT.prior);
		assert.ok(traceSkill(BKT.prior, [row("quiz", "a")]).p > 0.5);
		assert.equal(movesP({ source: "card" }), false);
	});
});

describe("review cards are self-graded", () => {
	it("Good on a card schedules its memory but never moves p", async () => {
		putMemory("@concept", "card idea", { card: newMemCard(new Date("2026-11-01T10:00:00Z")), log: [] }, new Date("2026-11-01T10:00:00Z"));
		await gradeConcept("card idea", 4, new Date("2026-11-02T10:00:00Z"));
		await gradeConcept("card idea", 4, new Date("2026-11-20T10:00:00Z"));
		const rec = skillRecord("@concept", "card idea")!;
		assert.ok(rec.evidence.every((e) => e.basis === "self-graded" && e.conditions?.includes("selfGraded")));
		assert.equal(rec.p, BKT.prior);
		assert.notEqual(rec.state, "mastered");
		assert.equal(rec.mem!.log.length, 2);
	});
});

describe("mind_note writes only what the learner's words carry", () => {
	const camera = { kind: "known", said: "I'm thinking the 3D object is like a set of points in 3D space, X, Y, Z, and where they're supposed to be relative to each other. You need to know the colors maybe as well.", means: "Names no camera or lights.", concepts: "3D scene elements, mesh geometry, materials, camera", topic: "Computer Graphics", solid: "mesh geometry", shaky: "camera, lights, materials" };
	it("mentions: their words, stems and initials", () => {
		assert.equal(mentions(camera.said, "camera"), false);
		assert.equal(mentions("you published things onto some topic and anyone is free to subscribe", "publish subscribe"), true);
		assert.equal(mentions("I work with RL", "reinforcement learning"), true);
		assert.equal(mentions("I train a bot", "training"), true);
	});
	it("the live CG note (12 Nov 13:46): no claim and no wrong answer on camera, lights or materials", async () => {
		const tools = mindTools({ chatId: "cg1", chatStore: store(asked("What does a scene need?", camera.said), { folder: "cg" }) });
		await tools.mind_note!.execute("n", camera as never);
		const rows = observationLog().filter((l) => l.ref === "cg1" || l.item.includes("camera") || l.item.includes("lights") || l.item.includes("material"));
		assert.deepEqual(rows, []);
	});
	it("in a course check the note writes no row at all: probe_next judges every answer", async () => {
		const tools = mindTools({ chatId: "cg2", chatStore: store(asked("What does the camera do?", "the camera position decides the size"), { folder: "cg", purpose: "course-probe" }) });
		const before = observationLog().length;
		await tools.mind_note!.execute("n", { kind: "known", said: "the camera position decides the size", means: "m", concepts: "camera", topic: "CG", shaky: "camera" } as never);
		assert.equal(observationLog().length, before);
	});
	it("with no question before it, what they mention is a claim, never a grade", () => {
		const v = new Map<string, "solid" | "shaky" | undefined>([["topics", "solid"], ["subscriber", "shaky"]]);
		const r = noteRows({ kind: "framing", said: "topics are channels, and I am unsure about a subscriber", concepts: ["topics", "subscriber"] }, v, false);
		assert.deepEqual(r.verdicts, []);
		assert.deepEqual(r.claims.map((c) => [c.name, c.level]), [["topics", "explain"], ["subscriber", "recall"]]);
	});
	it("answeredQuestion: a quiz answer, or a message after a turn that asked", () => {
		assert.equal(answeredQuestion(asked("What is it?", "x")), true);
		assert.equal(answeredQuestion(asked("Here is the idea.", "x")), false);
		assert.equal(answeredQuestion([{ role: "toolResult", toolName: "explain" }]), true);
	});
});

describe("one answer is one row", () => {
	it("evidence then mind_note on the same answer: the concept gets one row", async () => {
		const messages = asked("What does a subscriber need to change?", "nothing, we just add one more subscriber to the topic", 100);
		const chatStore = store(messages);
		await evidenceTools({ chatId: "ros1", chatStore }).evidence!.execute("e", { skill: "topics", correct: true, item: "add a subscriber" } as never);
		await mindTools({ chatId: "ros1", chatStore }).mind_note!.execute("n", { kind: "known", said: "nothing, we just add one more subscriber to the topic", means: "m", concepts: "topics", topic: "ROS", solid: "topics" } as never);
		const rows = skillRecord("@concept", "topics")!.evidence;
		assert.equal(rows.length, 1, JSON.stringify(rows));
		assert.equal(rows[0]!.item, "add a subscriber");
	});
	it("mind_note then evidence: still one row on the concept", async () => {
		const messages = asked("Why is a scaling matrix diagonal?", "a scaling matrix stretches each axis on its own", 200);
		const chatStore = store(messages);
		await mindTools({ chatId: "m1", chatStore }).mind_note!.execute("n", { kind: "known", said: "a scaling matrix stretches each axis on its own", means: "m", concepts: "scaling matrix", topic: "CG", solid: "scaling matrix" } as never);
		await evidenceTools({ chatId: "m1", chatStore }).evidence!.execute("e", { skill: "scaling matrix", correct: true, item: "why diagonal" } as never);
		assert.equal(skillRecord("@concept", "scaling matrix")!.evidence.length, 1);
		assert.equal(answerKey("m1", messages as never), "m1@201");
	});
});

describe("the self-report reliability counts real pairs only", () => {
	const row = (source: string, at: string, correct: boolean, extra: Record<string, unknown> = {}) => ({ source, at, item: `${source}:${at}`, correct, hinted: false, weight: source === "self-report" ? 0.39 : 0.5, ...(source === "self-report" ? { level: "explain" as const } : {}), ...extra });
	it("a verdict written in the same moment as the claim, a card, or an old held: row is no test of it", () => {
		const at = "2026-11-12T13:46:01.523Z";
		assert.deepEqual(claimPairs([row("self-report", at, true), row("teacher", at, false)]), []);
		assert.deepEqual(claimPairs([row("self-report", at, true), row("card", "2026-11-13T00:00:00Z", true)]), []);
		assert.deepEqual(claimPairs([row("self-report", at, true), row("teacher", "2026-11-12T13:54:13.810Z", false, { item: "held:pinhole camera:2026-11-12T13:54:13.810Z" })]), []);
		assert.deepEqual(claimPairs([row("self-report", at, true), row("probe", "2026-11-12T14:00:00Z", false)]), [{ claimed: 0.7, right: false }]);
	});
});

describe("labs write through the door", () => {
	it("recordGateEvidence leaves one ledger line on the step's skills", async () => {
		const src = fs.readFileSync("src/server/lab-events.ts", "utf8");
		assert.match(src, /observe\(\{ source: "lab"/);
		assert.doesNotMatch(src, /recordEvidence/);
	});
});
