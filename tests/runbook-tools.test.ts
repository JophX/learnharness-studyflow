/** P2 wiring: runbook_patch writes state only, plan_init is refused with a runbook, the doctrine loads only for a runbook chat, the map is built from steps. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import type { Runbook, RunbookState } from "../src/core/contracts/runbook.ts";
import { applyRunbookPatch } from "../src/core/runbook-state.ts";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { runbookDoctrine } from "../src/agent/prompt-segments.ts";
import { planTools } from "../src/agent/tools/plan.ts";
import { runbookTools } from "../src/agent/tools/runbook.ts";
import { startLessonMapFromRunbook } from "../src/server/lesson-map.ts";
import { initialRunbookState } from "../src/server/runbook-context.ts";
import { writeRunbook } from "../src/store/runbooks.ts";

const rb = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const text = (r: { content: unknown }) => (r.content as { text: string }[]).map((c) => c.text).join("\n");

function store(record: Record<string, unknown>) {
	const rec: any = { id: "c1", folder: "cg", lesson: "t-gl-pipeline", messages: [], ...record };
	return { rec, getChat: () => rec, patchChat: (_id: string, p: object) => { Object.assign(rec, p); }, saveTree: (_id: string, t: unknown) => { rec.tree = t; } } as any;
}

describe("runbook state", () => {
	it("done advances at; back reopens; detour needs a note; unknown step refused", () => {
		const r = rb(); const s0 = initialRunbookState(r);
		const d = applyRunbookPatch(r, s0, { action: "done", step: "s1" });
		assert.ok(d.ok && d.state.at === "s2" && d.state.done.includes("s1"));
		const b = applyRunbookPatch(r, (d as any).state, { action: "back", step: "s1" });
		assert.ok(b.ok && b.state.at === "s1" && b.state.done.length === 0);
		assert.equal(applyRunbookPatch(r, s0, { action: "detour", step: "s1" }).ok, false);
		assert.equal(applyRunbookPatch(r, s0, { action: "done", step: "zz" }).ok, false);
	});
});

describe("runbook tools and wiring", () => {
	it("runbook_patch writes state only", async () => {
		writeRunbook(rb());
		const st = store({ runbook: initialRunbookState(rb()) });
		const t = runbookTools({ chatId: "c1", chatStore: st }).runbook_patch!;
		const res = await t.execute("c", { action: "done", step: "s1" } as never, undefined as never, undefined as never);
		assert.match(text(res), /"ok":true/);
		assert.equal((st.rec.runbook as RunbookState).at, "s2");
		assert.deepEqual(Object.keys(st.rec).filter((k) => !["id", "folder", "lesson", "messages", "runbook", "concepts"].includes(k)), [], "closing a step tags the session's concepts and writes nothing else to the chat");
	});
	it("plan_init is refused when the chat has a runbook", async () => {
		const st = store({ runbook: initialRunbookState(rb()) });
		const t = planTools({ chatId: "c1", chatStore: st }, "quiz").plan_init!;
		const res = await t.execute("c", { mermaid: "graph TD\n a[A] --> b[B]" } as never, undefined as never, undefined as never);
		assert.match(text(res), /built from its plan/);
		assert.equal(st.rec.tree, undefined);
	});
	it("the map is built from steps with step ids as node ids", () => {
		writeRunbook(rb());
		const st = store({});
		assert.equal(startLessonMapFromRunbook(st, "c1"), true);
		assert.deepEqual(st.rec.tree.nodes.map((n: { id: string }) => n.id), ["s1", "s2", "s3"]);
		assert.equal(st.rec.runbook.at, "s1");
		assert.equal(startLessonMapFromRunbook(st, "c1"), false);
	});
	it("the runbook doctrine is conditional, not in the static teacher prompt", () => {
		assert.match(runbookDoctrine({}) ?? "", /When the lesson has a plan/);
		assert.doesNotMatch(composeInstructions("teacher"), /When the lesson has a plan/);
	});
});
