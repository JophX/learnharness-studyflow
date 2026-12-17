/** B04: a lesson starts with a map of its module's skills, and a quiz tagged with a skill id feeds the skill record. Faux data only. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lessonmap-"));
process.env.LH_DATA_DIR = DATA;
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const learner = await import("../src/store/learner.ts");
const { startLessonMap, syncLessonEvidence } = await import("../src/server/lesson-map.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, requires: string[] = []) => ({ id, statement: `can do ${id}`, concepts: ["c"], requires, plannedMin: 15, examWeight: 0.2, depth: "working" });
const brief = { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] };
const mod = (id: string, skills: ReturnType<typeof skill>[], requires: string[] = []) => ({ id, title: `Module ${id}`, why: "w", requires, skills, brief, supports: [] });
const slug = folders.writeCourseV2({ title: "Map Course", plan: {
	version: 2, course: "x", kind: "course", title: "Map Course", goal: { statement: "pass" },
	modules: [
		mod("m3", [skill("m3.k1")]),
		mod("m4", [skill("m4.k1", ["m3.k1"]), skill("m4.k2", ["m4.k1"]), skill("m4.k3", ["m4.k1", "m4.k2"])], ["m3"]),
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
} as never });
const lessonChat = (lesson: string) => {
	const id = chatStore.createChat("lesson").id;
	chatStore.setFolder(id, slug);
	chatStore.patchChat(id, { lesson } as never);
	return id;
};

describe("a lesson starts with a map of its skills", () => {
	it("the module's skills are the nodes, their prerequisites inside the module the edges", () => {
		const id = lessonChat("m4");
		assert.equal(startLessonMap(chatStore, id), true);
		const tree = chatStore.getChat(id)!.tree!;
		assert.deepEqual(tree.nodes.map((n) => n.id), ["m4.k1", "m4.k2", "m4.k3"]);
		assert.equal(tree.nodes[0]!.title, "can do m4.k1");
		assert.deepEqual(tree.edges.map((e) => [e.from, e.to]), [["m4.k1", "m4.k2"], ["m4.k1", "m4.k3"], ["m4.k2", "m4.k3"]]);
	});
	it("does nothing twice, and leaves a map the teacher already built", () => {
		const id = lessonChat("m4");
		assert.equal(startLessonMap(chatStore, id), true);
		assert.equal(startLessonMap(chatStore, id), false);
		const own = lessonChat("m4");
		chatStore.saveTree(own, { nodes: [{ id: "mine", title: "Mine" }], edges: [], version: 1 });
		assert.equal(startLessonMap(chatStore, own), false);
		assert.deepEqual(chatStore.getChat(own)!.tree!.nodes.map((n) => n.id), ["mine"]);
	});
	it("a chat with no course, no lesson or an unknown lesson gets no map", () => {
		const bare = chatStore.createChat("lesson").id;
		assert.equal(startLessonMap(chatStore, bare), false);
		assert.equal(startLessonMap(chatStore, lessonChat("m99")), false);
	});
});

describe("a check tagged with a skill feeds that skill", () => {
	it("a quiz about m4.k3 adds evidence to m4.k3, once", () => {
		const id = lessonChat("m4");
		const call = { role: "assistant", content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "q", nodeId: "m4.k3" } }] };
		const result = { role: "toolResult", toolCallId: "q1", toolName: "quiz", isError: false, details: { kind: "quiz", correct: true, dontKnow: false, answeredAt: "2026-11-05T11:00:00Z" } };
		chatStore.saveMessages(id, [call, result] as never);
		assert.equal(syncLessonEvidence(chatStore, id), 1);
		assert.equal(syncLessonEvidence(chatStore, id), 0);
		const rec = learner.skillRecord(slug, "m4.k3")!;
		assert.deepEqual([rec.evidence.length, rec.evidence[0]!.source, rec.evidence[0]!.correct], [1, "quiz", true]);
	});
});
