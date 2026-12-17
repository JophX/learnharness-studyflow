/** getLessonTree: the one exported shape the UI reads (statuses, parents, help from step records, unprepared outline steps). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import type { StepRecord } from "../src/core/step-record.ts";
import { getLessonTree, lessonTreeOf } from "../src/server/lesson-tree.ts";
import { initialRunbookState } from "../src/server/runbook-context.ts";
import { writeRunbook } from "../src/store/runbooks.ts";
import { appendStepRecord } from "../src/store/step-records.ts";

const rb = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const rec = (node: string, help: StepRecord["help"]): StepRecord => ({ at: "2026-11-10T10:00:00Z", chat: "c1", node, title: node, concepts: [], uses: [], kind: "decide", help, stalls: 0, minutes: 5 });

describe("lesson tree", () => {
	it("marks done, now, next and later, and carries the help each closed step took", () => {
		const r = rb();
		const st = { ...initialRunbookState(r), done: ["s1"], at: "s2" };
		const t = lessonTreeOf("c1", { title: "T" }, r, st, [rec("s1", "hint")]);
		assert.deepEqual(t.nodes.map((n) => n.status), ["done", "now", "next"]);
		assert.equal(t.nodes[0]!.help, "hint");
		assert.equal(t.at, "s2");
		assert.equal(t.progress.done, 1);
		assert.equal(t.progress.total, 3);
		assert.equal(t.aloneShare, 0);
		assert.ok(t.hard.length >= 1);
	});
	it("shows steps stage 1 only named, not yet prepared", () => {
		const r = rb();
		const t = lessonTreeOf("c1", { title: "T" }, { ...r, stage: "opening", outline: [{ id: "s9", title: "Later one", for: "h1", minutes: 6 }] }, initialRunbookState(r));
		const last = t.nodes[t.nodes.length - 1]!;
		assert.equal(last.id, "s9");
		assert.equal(last.prepared, false);
		assert.equal(last.status, "later");
		assert.equal(t.stage, "opening");
	});
	it("getLessonTree reads the chat and its plan, and is undefined with none", () => {
		writeRunbook(rb());
		const record: any = { id: "c1", title: "T", createdAt: "2026-11-10T09:00:00Z", folder: "cg", lesson: "t-gl-pipeline", messages: [], runbook: initialRunbookState(rb()) };
		appendStepRecord(rec("s1", "alone"), "k1");
		const tree = getLessonTree("c1", { getChat: () => record });
		assert.equal(tree?.key, "cg/t-gl-pipeline");
		assert.equal(tree?.nodes[0]?.help, "alone");
		assert.equal(getLessonTree("nope", { getChat: () => null }), undefined);
	});
	it("a chat with no runbook but a plan_init map is drawn from that map, in dependency order, position from the quiz calls", () => {
		const quiz = (nodeId: string) => ({ role: "assistant", content: [{ type: "toolCall", id: nodeId, name: "quiz", arguments: { nodeId } }] });
		const record: any = {
			id: "c2", title: "Chain rule", createdAt: "2026-11-10T09:00:00Z", messages: [quiz("a"), quiz("b")],
			tree: { version: 1, nodes: [{ id: "c", title: "C" }, { id: "b", title: "B" }, { id: "a", title: "A" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] },
		};
		const t = getLessonTree("c2", { getChat: () => record });
		assert.deepEqual(t?.nodes.map((n) => n.id), ["a", "b", "c"]);
		assert.deepEqual(t?.nodes.map((n) => n.status), ["done", "now", "next"]);
		assert.equal(t?.at, "b");
		const stepped = getLessonTree("c2", { getChat: () => ({ ...record, messages: [], tree: { ...record.tree, steps: [{ title: "Start", nodes: ["a", "b"], minutes: 10 }, { title: "Finish", nodes: ["c"] }] } }) });
		assert.deepEqual(stepped?.nodes.map((n) => [n.title, n.status]), [["Start", "next"], ["Finish", "later"]]);
		assert.equal(getLessonTree("c3", { getChat: () => ({ ...record, tree: undefined }) }), undefined);
	});
});
