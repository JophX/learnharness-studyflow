/** B6 (10 Nov review): a lab's purpose is judged from its spec before anything is built. One bounded call; a lab that only
 *  re-asks a stated rule, or whose controls change nothing the discovery depends on, is never built. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { judgeLabSpec, parseSpecVerdict, specBrief } from "../src/agent/subagents/lab-spec-judge.ts";
import type { LabSpec, Runbook } from "../src/core/contracts/runbook.ts";
import { buildLab } from "../src/server/lesson-plan/demo-adapter.ts";

const fauxEngine = (steps: FauxResponseStep[]): PiEngine => {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};
const spec = (): LabSpec => (JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")) as Runbook).labs[0]!.spec!;

describe("the spec judge", () => {
	it("reads a verdict, and nothing else", () => {
		assert.deepEqual(parseSpecVerdict('{"drop":true,"reason":"it re-asks two stated rules"}'), { drop: true, reason: "it re-asks two stated rules" });
		assert.equal(parseSpecVerdict("sure, keep it"), null);
		assert.equal(parseSpecVerdict('{"drop":"yes"}'), null);
	});
	it("the brief carries the discovery, the claim, the form and the controls, bounded", () => {
		const b = specBrief(spec());
		assert.match(b, /Discovery/);
		assert.match(b, /What words cannot give/);
		assert.match(b, /Controls:/);
		assert.ok(b.length <= 3500);
	});
	it("one call: a drop verdict comes back as a drop", async () => {
		const v = await judgeLabSpec(spec(), { engine: fauxEngine([fauxAssistantMessage('{"drop":true,"reason":"the sliders set constants"}')]) });
		assert.deepEqual(v, { drop: true, reason: "the sliders set constants" });
	});
	it("an answer that is not a verdict, or a failing call, is a keep (the critic still looks after the build)", async () => {
		const junk = await judgeLabSpec(spec(), { engine: fauxEngine([fauxAssistantMessage("hmm")]) });
		assert.equal(junk.drop, false);
		assert.match(junk.skipped!, /not a verdict/);
	});
	it("it asks once: a second scripted response is never used", async () => {
		const engine = fauxEngine([fauxAssistantMessage("hmm"), fauxAssistantMessage('{"drop":true,"reason":"x"}')]);
		const v = await judgeLabSpec(spec(), { engine });
		assert.equal(v.drop, false);
	});
});

describe("buildLab judges first", () => {
	it("a dropped spec is rejected with its reason and the builder never runs", async () => {
		let built = 0;
		const out = await buildLab(spec(), { judge: async () => ({ drop: true, reason: "it only re-asks the stated rule" }), builder: async () => { built++; return { title: "x", html: "", tested: true }; } });
		assert.equal(out.status, "rejected");
		assert.match((out as { reason: string }).reason, /does not earn its place.*nothing built.*re-asks the stated rule/);
		assert.equal(built, 0);
	});
	it("a kept spec goes on to the builder", async () => {
		let built = 0;
		const out = await buildLab(spec(), { judge: async () => ({ drop: false, reason: "" }), builder: async () => { built++; return { title: "x", html: "", tested: true, notes: "stop" }; } });
		assert.equal(built, 1);
		assert.equal(out.status, "rejected");
	});
});
