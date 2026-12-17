/** The lab library, lab_open, the page route and the builder's tools (docs/LESSON_ARCHITECTURE.md 5.4-5.6). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import type { LabSpec } from "../src/core/contracts/runbook.ts";
import { getLabHtml, listLabs, putLab, readKitJs, readLabMeta } from "../src/store/lab-library.ts";
import { labOpenTools } from "../src/agent/tools/lab-open.ts";
import { createLabBuilderTools } from "../src/agent/subagents/lab-builder.ts";
import { GET } from "../app/api/labs/library/[id]/route.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";

const spec = (id: string): LabSpec => ({ ...(JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8")).labs[0].spec as LabSpec), id });
const meta = { id: "", fingerprint: "f", truthPassed: true, builtAt: "now", truth: [] };
const run = async (t: any, args: unknown) => t.execute("c1", args);

describe("lab spec nudges", () => {
	it("the fixture spec has at most 3 optional nudges and no tryThis", () => {
		const s = spec("n") as any;
		assert.ok(Array.isArray(s.nudges) && s.nudges.length <= 3);
		assert.equal(s.tryThis, undefined);
	});
});

describe("lab library", () => {
	it("stores a lab, bumps the version on rebuild, lists it, refuses an unsafe id", () => {
		const a = putLab(spec("lib-a"), "<p>one</p>", { ...meta, id: "lib-a" });
		assert.equal(a.version, 1);
		assert.equal(putLab(spec("lib-a"), "<p>two</p>", { ...meta, id: "lib-a" }).version, 2);
		assert.equal(getLabHtml("lib-a"), "<p>two</p>");
		assert.ok(listLabs().some((l) => l.id === "lib-a" && l.version === 2));
		assert.throws(() => putLab(spec("../x"), "x", meta));
		assert.equal(getLabHtml("../x"), null);
		assert.equal(readLabMeta("nope"), null);
		assert.ok(readKitJs().includes("Lab"));
	});
	it("the route serves the page with the sandbox policy, 404 otherwise", async () => {
		putLab(spec("lib-r"), "<p>hi</p>", { ...meta, id: "lib-r" });
		const ok = await GET(new Request("http://x"), { params: Promise.resolve({ id: "lib-r" }) });
		assert.equal(ok.status, 200);
		assert.match(ok.headers.get("Content-Security-Policy")!, /default-src 'none'/);
		assert.equal((await GET(new Request("http://x"), { params: Promise.resolve({ id: "ghost" }) })).status, 404);
	});
	it("lab_open returns details for a passed lab and a fallback hint for an unknown one", async () => {
		putLab(spec("lib-o"), "<p/>", { ...meta, id: "lib-o" });
		const t = labOpenTools().lab_open!;
		const good: any = await run(t, { labId: "lib-o", scenario: "s1" });
		assert.equal(good.details.labId, "lib-o");
		assert.equal(good.details.scenario, "s1");
		const bad: any = await run(t, { labId: "ghost" });
		assert.match(JSON.stringify(bad), /fallback/);
	});
});

describe("lab builder tools", () => {
	const headless = (ok: boolean): HeadlessApi => ({
		unavailableReason: () => null,
		runDemo: async (_h: string, o?: { probe?: string }) => ({ ok: true, consoleErrors: [], pageErrors: [], failedRequests: [], usability: [], probeResult: new Function("window", `return ${o!.probe}`)({ lab: { simulate: () => [{ stage: "RASTER", state: { pixels: ok ? 2500 : 1 } }] } }) }),
	} as unknown as HeadlessApi);
	it("run_lab before write_lab is an error; a written fragment is tested inside the kit document", async () => {
		const st: any = {};
		const tools = createLabBuilderTools(st, headless(true), undefined, "T", "/*kit*/");
		assert.match(JSON.stringify(await run(tools.run_lab, {})), /write_lab/);
		await run(tools.write_lab, { html: "<p id=a></p>" });
		await run(tools.run_lab, {});
		assert.equal(st.testedFragment, "<p id=a></p>");
		assert.equal(st.lastOk, true);
	});
	it("a model that fails the truth table leaves lastOk false", async () => {
		const st: any = {};
		const tools = createLabBuilderTools(st, headless(false), spec("t"), "T", "/*kit*/");
		await run(tools.write_lab, { html: "<p/>" });
		const out = await run(tools.run_lab, {});
		assert.equal(st.lastOk, false);
		assert.match(JSON.stringify(out), /should be/);
	});
});
