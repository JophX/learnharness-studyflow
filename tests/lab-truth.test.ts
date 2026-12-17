/** The lab truth table (docs/LESSON_ARCHITECTURE.md 5.3) and the demo-job adapter: a lab whose simulation disagrees with the hand-worked cases is rejected. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { PATHS } from "../config.ts";
import type { LabSpec, Runbook } from "../src/core/contracts/runbook.ts";
import { checkTruth, labBrief, sameValue, specFingerprint, truthProbe } from "../src/core/lab-truth.ts";
import { buildLab, buildLabsOf, labDir, labSpecToDemoInput, readLabMeta } from "../src/server/lesson-plan/demo-adapter.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";

const rb = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const spec = (): LabSpec => rb().labs[0]!.spec!;

/** A "page": the html is JS that defines window.lab; the probe runs in this process, like the headless page would. */
const fakeHeadless = (): HeadlessApi => ({
	unavailableReason: () => null,
	runDemo: async (html: string, o?: { probe?: string }) => {
		const window: Record<string, unknown> = {};
		new Function("window", html)(window);
		return { ok: true, consoleErrors: [], pageErrors: [], failedRequests: [], probeResult: o?.probe ? new Function("window", `return ${o.probe}`)(window) : undefined };
	},
} as unknown as HeadlessApi);

const lab = (pixelsOf: string) => `window.lab = { simulate(p) { const s = (p && p.scale) ?? 1; const n = ${pixelsOf}; return [ { stage: "VERTEX", state: { pixels: 0 }, say: "in", changed: [] }, { stage: "RASTER", state: { pixels: n }, say: "covered", changed: ["pixels"] } ]; }, state() { return {}; } };`;
const builder = (html: string) => async () => ({ title: "t", html, tested: true as const });

describe("truth check", () => {
	it("the probe asks for the last frame at the stage; numbers compare within tolerance, other values exactly", () => {
		assert.match(truthProbe(spec().truth[0]!), /window\.lab\.simulate\(\{"scale":1\}\)/);
		assert.equal(sameValue(2500, 2500.0000001), true);
		assert.equal(sameValue([1, 2], [1, 3]), false);
		assert.equal(sameValue({ a: 1 }, { a: 1 }), true);
		assert.equal(sameValue("9", 9), false);
	});
	it("names what differs", () => {
		const r = checkTruth(spec().truth, [{ pixels: 2500 }, { pixels: 600 }]);
		assert.deepEqual(r.map((x) => x.ok), [true, false]);
		assert.match(r[1]!.problem!, /pixels should be 625 but the simulation gives 600/);
		assert.match(checkTruth(spec().truth, [null, { __error: "boom" }]).map((x) => x.problem).join(" "), /no state[\s\S]*boom/);
	});
	it("the builder's brief carries the contract and the table, and the fingerprint follows the spec", () => {
		const b = labBrief(spec());
		assert.match(b, /Lab\.init\(\{ id, params, simulate/);
		assert.match(b, /pixels = 625/);
		assert.equal(labSpecToDemoInput(spec(), ["my game"]).title, spec().title);
		assert.match(labSpecToDemoInput(spec(), ["my game"]).brief, /my game/);
		const changed = spec(); changed.truth[0]!.expect = { pixels: 1 };
		assert.notEqual(specFingerprint(changed), specFingerprint(spec()));
	});
});

describe("buildLab", () => {
	it("rejects a simulation that disagrees with the hand-worked table, and stores nothing", async () => {
		const s = { ...spec(), id: "lab-wrong" };
		const out = await buildLab(s, { headless: fakeHeadless(), builder: builder(lab("Math.round(2500 * s * s) + 1")) });
		assert.equal(out.status, "rejected");
		assert.match(out.status === "rejected" ? out.reason : "", /does not match the hand-worked truth table/);
		assert.equal(fs.existsSync(labDir("lab-wrong")), false);
	});
	it("accepts one that matches, stores html, spec and meta, and reuses it for the same spec", async () => {
		const s = { ...spec(), id: "lab-right" };
		const out = await buildLab(s, { headless: fakeHeadless(), builder: builder(lab("Math.round(2500 * s * s)")) });
		assert.equal(out.status, "built");
		assert.ok(fs.existsSync(path.join(PATHS.data, "labs", "library", "lab-right", "lab.html")));
		assert.equal(readLabMeta("lab-right")!.truthPassed, true);
		let called = 0;
		const again = await buildLab(s, { headless: fakeHeadless(), builder: async () => { called++; return { title: "", html: "", tested: true as const }; } });
		assert.equal(again.status, "reused");
		assert.equal(called, 0, "the same spec is never built twice");
	});
	it("a builder that delivers nothing, or crashes, is a rejection, not a throw", async () => {
		const s = { ...spec(), id: "lab-none" };
		assert.equal((await buildLab(s, { headless: fakeHeadless(), builder: async () => ({ title: "", html: "", tested: true as const, notes: "FAILED: no browser" }) })).status, "rejected");
		assert.equal((await buildLab(s, { headless: fakeHeadless(), builder: async () => { throw new Error("down"); } })).status, "rejected");
	});
	it("a spec with a bad id or a hole is refused before any builder runs", async () => {
		let called = 0;
		const builderSpy = async () => { called++; return { title: "", html: "x", tested: true as const }; };
		assert.equal((await buildLab({ ...spec(), id: "../escape" }, { builder: builderSpy })).status, "rejected");
		const hole = spec(); (hole as unknown as { truth: unknown }).truth = [{ params: {}, at: "RASTER", expect: {} }];
		assert.equal((await buildLab({ ...hole, id: "lab-hole" }, { builder: builderSpy })).status, "rejected");
		assert.equal(called, 0);
	});
	it("builds the labs of a runbook that carry a spec", async () => {
		const r = rb(); r.labs[0]!.spec = { ...spec(), id: "lab-rb" }; r.labs[0]!.id = "lab-rb";
		const out = await buildLabsOf(r, { headless: fakeHeadless(), builder: builder(lab("Math.round(2500 * s * s)")) });
		assert.deepEqual(out.map((o) => o.status), ["built"]);
	});
});
