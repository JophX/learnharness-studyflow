/** B03: the learner store (one evidence stream for every retention method) and the teacher's `evidence` tool. Faux model only. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-evidence-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { evidenceTools } = await import("../src/agent/tools/evidence.ts");
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const learner = await import("../src/store/learner.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string) => ({ id, statement: `can do ${id}`, concepts: ["c"], requires: [], plannedMin: 15, examWeight: 0.25, depth: "working" });
const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
const slug = folders.writeCourseV2({ title: "Evidence Course", plan: {
	version: 2, course: "x", kind: "course", title: "Evidence Course", goal: { statement: "pass" },
	modules: [{ id: "m1", title: "M", why: "w", requires: [], skills: [skill("m1.k1"), skill("m1.k2")], brief, supports: [] }],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never });
const skillsFile = () => JSON.parse(fs.readFileSync(path.join(DATA, "learner", "skills.json"), "utf8"));

async function drive(calls: { name: string; args: object }[]): Promise<string[]> {
	const chatId = chatStore.createChat("lesson").id;
	chatStore.setFolder(chatId, slug);
	const faux = createFauxCore({});
	faux.setResponses([...calls.map((c, i) => fauxAssistantMessage([fauxToolCall(c.name, c.args as never, { id: `c${i}` })], { stopReason: "toolUse" })), fauxAssistantMessage([fauxText("done")])]);
	let last: { role: string; content?: unknown }[] = [];
	const streamFn: typeof faux.streamSimple = (model, context, options) => { last = context.messages as never; return faux.streamSimple(model, context, options); };
	await createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn }, tools: evidenceTools({ chatId, chatStore }) }).prompt("go");
	return last.filter((m) => m.role === "toolResult").map((m) => (m.content as { text?: string }[]).map((c) => c.text ?? "").join(""));
}

describe("the evidence tool", () => {
	it("records a judged answer in the skill record and says where the skill stands", async () => {
		const [r] = await drive([{ name: "evidence", args: { skill: "m1.k1", correct: true, item: "explain why the step diverges" } }]);
		// What the learner model now says (judged answers only): one right answer is familiar, never solid.
		assert.match(r!, /m1\.k1: familiar \(67% sure they hold it from judged answers/);
		const rec = skillsFile()[`${slug}:m1.k1`];
		assert.equal(rec.state, "learning");
		assert.equal(rec.evidence.length, 1);
		assert.deepEqual([rec.evidence[0].source, rec.evidence[0].correct, rec.evidence[0].hinted, rec.evidence[0].kind, rec.evidence[0].weight], ["teacher", true, false, "free", 1]);
		assert.ok(Math.abs(rec.p - 0.67159) < 1e-4);
	});
	it("a hinted right answer is a miss; unhinted answers on other items then master", async () => {
		const [a, b, c] = await drive([
			{ name: "evidence", args: { skill: "m1.k2", correct: true, hinted: true, item: "i1" } },
			{ name: "evidence", args: { skill: "m1.k2", correct: true, item: "i2" } },
			{ name: "evidence", args: { skill: "m1.k2", correct: true, item: "i3" } },
		]);
		assert.doesNotMatch(a!, /: solid/);
		assert.doesNotMatch(b!, /: solid/);
		assert.match(c!, /m1\.k2: solid/);
	});
	it("refuses a skill the course does not have, naming the real ones", async () => {
		const [r] = await drive([{ name: "evidence", args: { skill: "m9.k1", correct: true, item: "x" } }]);
		assert.match(r!, /no skill m9\.k1/i);
		assert.match(r!, /m1\.k1/);
	});
});

describe("one store for every retention method", () => {
	it("a card, a bridge and an old-exam item write the same stream, with their own method and weight", () => {
		learner.recordEvidence(slug, "m1.k1", { source: "card", item: "card-7", correct: false });
		learner.recordEvidence(slug, "m1.k1", { source: "bridge", item: "b1", correct: true, weight: 0.5 });
		learner.recordEvidence(slug, "m1.k1", { source: "exam", item: "2024-01-12:3b", correct: true, kind: "free" });
		const rec = learner.skillRecord(slug, "m1.k1")!;
		assert.deepEqual(rec.evidence.map((e) => e.source), ["teacher", "card", "bridge", "exam"]);
		assert.equal(rec.evidence[2]!.weight, 0.5);
		assert.ok(learner.skillStates(slug)["m1.k1"]);
	});
	it("starts from the belief of the probe when the course has one", () => {
		const folder = folders.ensureFolder("Probed");
		learner.saveAssessment({ folder, at: "2026-11-05T00:00:00Z", belief: { "p.k1": 0.5 }, asked: [], answers: [], selfReport: {}, calibration: {}, baseline: 0, done: true });
		const rec = learner.recordEvidence(folder, "p.k1", { source: "teacher", item: "a", correct: true });
		assert.ok(Math.abs(rec.p - 0.915) < 1e-4);
	});
	it("reads quiz verdicts from a transcript once, however often it is read", () => {
		const call = (id: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "quiz", arguments: { nodeId: "m1.k2" } }] });
		const res = (id: string, correct: boolean) => ({ role: "toolResult", toolCallId: id, toolName: "quiz", isError: false, details: { kind: "quiz", correct, dontKnow: false, answeredAt: "2026-11-05T11:00:00Z" } });
		const messages = [call("q1"), res("q1", true), call("q2"), res("q2", false)] as never;
		const before = learner.skillRecord(slug, "m1.k2")!.evidence.length;
		assert.equal(learner.syncQuizEvidence(slug, messages), 2);
		assert.equal(learner.syncQuizEvidence(slug, messages), 0);
		assert.equal(learner.skillRecord(slug, "m1.k2")!.evidence.length, before + 2);
	});
});

describe("misconceptions and gaps on the skill record", () => {
	it("carry their origin, from a lesson, a probe, a bridge or an exam result, and close when repaired", async () => {
		const [r] = await drive([{ name: "evidence", args: { skill: "m1.k1", correct: false, item: "det of a sum", misconception: "thinks det(A+B) = det A + det B" } }]);
		assert.match(r!, /open: 1/);
		learner.recordEvidence(slug, "m1.k2", { source: "exam", item: "2024-01-12:2a", correct: false, ref: "2024-01-12", issue: { kind: "gap", text: "no idea what a basis is" } });
		learner.recordEvidence(slug, "m1.k2", { source: "probe", item: "pr1", correct: false, issue: { kind: "misconception", text: "a basis must be orthogonal" } });
		const issues = learner.openIssues(slug);
		assert.deepEqual(issues.map((i) => [i.skill, i.kind, i.source]).sort(), [["m1.k1", "misconception", "teacher"], ["m1.k2", "gap", "exam"], ["m1.k2", "misconception", "probe"]]);
		assert.equal(issues.find((i) => i.source === "exam")!.ref, "2024-01-12");
		// A self-graded card is no judged answer (core/learner-basis.ts): it repairs nothing.
		learner.recordEvidence(slug, "m1.k2", { source: "card", item: "fresh-0", correct: true });
		assert.equal(learner.openIssues(slug).filter((i) => i.skill === "m1.k2").length, 2);
		learner.recordEvidence(slug, "m1.k2", { source: "quiz", item: "fresh-1", correct: true });
		learner.recordEvidence(slug, "m1.k2", { source: "quiz", item: "fresh-2", correct: true });
		assert.deepEqual(learner.openIssues(slug).map((i) => i.skill), ["m1.k1"]);
	});
});

describe("evidence in a concept lesson (no course plan)", () => {
	async function driveIn(folder: string | undefined, calls: { name: string; args: object }[]): Promise<string[]> {
		const chatId = chatStore.createChat("concept lesson").id;
		if (folder) chatStore.setFolder(chatId, folder);
		const faux = createFauxCore({});
		faux.setResponses([...calls.map((c, i) => fauxAssistantMessage([fauxToolCall(c.name, c.args as never, { id: `n${i}` })], { stopReason: "toolUse" })), fauxAssistantMessage([fauxText("done")])]);
		let last: { role: string; content?: unknown }[] = [];
		const streamFn: typeof faux.streamSimple = (model, context, options) => { last = context.messages as never; return faux.streamSimple(model, context, options); };
		await createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn }, tools: evidenceTools({ chatId, chatStore }) }).prompt("go");
		return last.filter((m) => m.role === "toolResult").map((m) => (m.content as { text?: string }[]).map((c) => c.text ?? "").join(""));
	}
	it("records on the concept unit in a plan-less course, at the level given, and the map's reader sees it", async () => {
		const folder = folders.ensureFolder("Prestanda Test");
		assert.equal(folders.getPlan(folder), null);
		const [r] = await driveIn(folder, [{ name: "evidence", args: { skill: "Spatial Locality", correct: true, item: "explain why rows beat columns", level: "explain" } }]);
		assert.match(r!, /spatial locality \(concept\): familiar/);
		const rec = learner.skillRecord("@concept", "spatial locality")!;
		assert.equal(rec.evidence.length, 1);
		assert.equal(rec.evidence[0]!.level, "explain");
		assert.ok(learner.unitCan("@concept", "spatial locality")! > 0.5);
		assert.equal(learner.skillRecord(folder, "Spatial Locality"), undefined);
	});
	it("a wrong answer lowers it and opens the misconception on the concept", async () => {
		const [r] = await driveIn(folders.ensureFolder("Prestanda Test"), [{ name: "evidence", args: { skill: "temporal locality", correct: false, item: "why reuse helps", misconception: "thinks it means nearby addresses", uses: ["spatial locality"] } }]);
		assert.match(r!, /temporal locality \(concept\).*open: 1/);
		assert.ok(learner.skillRecord("@concept", "spatial locality")!.evidence.length >= 2);
		assert.ok(learner.skillRecord("@link", "spatial locality|temporal locality"));
	});
	it("a loose session (no folder) records the concept too", async () => {
		const [r] = await driveIn(undefined, [{ name: "evidence", args: { skill: "tlb", correct: true, item: "what the TLB caches" } }]);
		assert.match(r!, /\(concept\)/);
		assert.ok(learner.skillRecord("@concept", "tlb"));
	});
	it("a course with a plan still credits its skill and the skill's concepts", async () => {
		const [r] = await driveIn(slug, [{ name: "evidence", args: { skill: "m1.k2", correct: true, item: "plan skill again" } }]);
		assert.match(r!, /^m1\.k2:/);
		assert.ok(learner.skillRecord(slug, "m1.k2"));
		assert.ok(learner.skillRecord("@concept", "c"));
	});
});
