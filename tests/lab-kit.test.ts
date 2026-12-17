/** G19: the lab kit is infrastructure (frame, events, truth probes, optional helpers), never a fixed format. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { KIT_MAX_BYTES, labDocument, labRateLimit, labSrcDoc, parseLabEvent, LAB_CSP } from "../src/core/lab-kit/kit.ts";
import { checkLab } from "../src/agent/subagents/lab-builder.ts";
import type { LabSpec } from "../src/core/contracts/runbook.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";

const kit = fs.readFileSync("src/core/lab-kit/kit.js", "utf8");

/** The kit running against a small DOM, with the parent's postMessage captured. */
function load() {
	const { window, document } = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const sent: Record<string, unknown>[] = [];
	(window as unknown as { parent: unknown }).parent = { postMessage: (m: Record<string, unknown>) => sent.push(m) };
	new Function("window", "document", kit)(window, document);
	const W = window as unknown as { Lab: Record<string, any>; lab?: Record<string, any> };
	return { W, document, sent, kinds: () => sent.map((m) => m.kind) };
}

describe("lab kit (G19)", () => {
	it("is small, offline and has no stored-format of its own", () => {
		assert.ok(Buffer.byteLength(kit) <= KIT_MAX_BYTES, `kit is ${Buffer.byteLength(kit)} bytes`);
		assert.doesNotMatch(kit, /fetch\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie|import\(/);
	});
	it("init draws no controls: the page decides what the lab looks like", () => {
		const { W, document, kinds } = load();
		W.Lab.init({ id: "x", params: { a: 1 }, simulate: (p: { a: number }) => [{ stage: "S", state: { v: p.a * 2 } }] });
		assert.equal(document.querySelectorAll("button, input").length, 0);
		assert.deepEqual(kinds(), ["ready"]);
	});
	it("the probes: window.lab.simulate merges defaults and returns frames; state() is the lab's own", () => {
		const { W } = load();
		W.Lab.init({ id: "x", params: { a: 1, b: 5 }, simulate: (p: { a: number; b: number }) => [{ stage: "S", state: { v: p.a + p.b } }], state: () => ({ mine: true }) });
		assert.deepEqual(W.lab!.simulate({ a: 10 }), [{ stage: "S", state: { v: 15 } }]);
		assert.deepEqual(W.lab!.state(), { mine: true });
	});
	it("emit tags events with the lab id; mark highlights only the named data-key elements", () => {
		const { W, document, sent } = load();
		W.Lab.init({ id: "pipe", simulate: () => [{ stage: "S", state: {} }] });
		W.Lab.emit("action", { what: "drag" });
		assert.deepEqual({ lab: sent[1]!.lab, v: sent[1]!.v, kind: sent[1]!.kind, what: sent[1]!.what }, { lab: "pipe", v: 1, kind: "action", what: "drag" });
		const root = document.getElementById("root")!;
		root.appendChild(W.Lab.h("div", { "data-key": "a", id: "a" }));
		root.appendChild(W.Lab.h("div", { "data-key": "b", id: "b" }));
		W.Lab.mark(root, ["a"]);
		assert.equal(document.getElementById("a")!.classList.contains("hl"), true);
		assert.equal(document.getElementById("b")!.classList.contains("hl"), false);
		W.Lab.mark(root, ["b"]);
		assert.equal(document.getElementById("a")!.classList.contains("hl"), false);
	});
	it("the optional stepper: a gate blocks Step until answered, and events come in order", () => {
		const { W, document, sent, kinds } = load();
		const frames = ["A", "B", "C", "D"].map((stage) => ({ stage, state: { stage } }));
		W.Lab.init({ id: "s", simulate: () => frames });
		const mount = document.getElementById("root")!;
		const seen: number[] = [];
		W.Lab.stepper(frames, mount, { gates: [{ id: "g1", atStage: "C", prompt: "how many?", answer: { kind: "number" } }], onFrame: (_f: unknown, i: number) => seen.push(i) });
		const btn = (t: string) => [...mount.querySelectorAll("button")].find((b) => b.textContent === t) as unknown as { click(): void } | undefined;
		btn("Step")!.click(); // A -> B
		assert.ok(btn("Check"), "Step turns into Check before the gated stage");
		btn("Check")!.click(); // blocked, stays on B
		assert.equal(seen[seen.length - 1], 1);
		(mount.querySelector("input[data-gate-input]") as unknown as { value: string }).value = "9";
		btn("Commit")!.click();
		assert.ok(btn("Step"), "answered: Step is back");
		btn("Step")!.click(); // B -> C
		btn("Step")!.click(); // C -> D
		assert.equal(seen[seen.length - 1], 3);
		assert.deepEqual(kinds(), ["ready", "step", "gate", "step", "step", "done"]);
		assert.equal(sent.find((m) => m.kind === "gate")!.value, "9");
	});
});

describe("the frame's door", () => {
	it("labDocument: the policy first, the kit before the fragment, a stray script end cannot end the kit", () => {
		const d = labDocument("A <b> lab", "<p id=x></p><script>Lab.init({id:'a'})</script>", kit + "\n//</script>");
		assert.ok(d.indexOf("Content-Security-Policy") < d.indexOf("<script>"));
		assert.ok(d.indexOf("Lab.version") < d.indexOf("Lab.init({id:'a'})"));
		assert.equal((d.match(/<\/script>/g) ?? []).length, 2);
		assert.match(d, /<title>A b lab<\/title>/);
		assert.match(LAB_CSP, /default-src 'none'/);
	});
	it("labSrcDoc adds the policy to a document that lacks it, and leaves a good one alone", () => {
		assert.match(labSrcDoc("<p>hi</p>"), /^<meta http-equiv="Content-Security-Policy"/);
		const good = labDocument("t", "", "");
		assert.equal(labSrcDoc(good), good);
	});
	it("parseLabEvent: known kinds from this lab, at most 2 KB; the rate limit is 20 a second", () => {
		const ok = { type: "lab-event", v: 1, lab: "a", t: 1, kind: "gate", gate: "g", value: "9", i: 2 };
		assert.ok(parseLabEvent(ok, "a"));
		assert.equal(parseLabEvent(ok, "other"), null);
		assert.equal(parseLabEvent({ ...ok, kind: "format-disk" }, "a"), null);
		assert.equal(parseLabEvent({ ...ok, value: "x".repeat(3000) }, "a"), null);
		assert.equal(parseLabEvent("hi", "a"), null);
		let t = 0;
		const allow = labRateLimit(20, () => t);
		assert.equal(Array.from({ length: 30 }, () => allow()).filter(Boolean).length, 20);
		t = 1001;
		assert.equal(allow(), true);
	});
});

describe("checkLab: the truth table holds for any form", () => {
	const spec = { truth: [{ params: { n: 3 }, at: "END", expect: { out: 6 } }, { params: { n: 5 }, at: "END", expect: { out: 10 } }] } as unknown as LabSpec;
	const headless = (sim: (n: number) => number): HeadlessApi => ({
		unavailableReason: () => null,
		runDemo: async (_h: string, o?: { probe?: string }) => {
			const window = { lab: { simulate: (p: { n: number }) => [{ stage: "END", state: { out: sim(p.n) } }] } };
			return { ok: true, consoleErrors: [], pageErrors: [], failedRequests: [], usability: [], probeResult: new Function("window", `return ${o!.probe}`)(window) };
		},
	} as unknown as HeadlessApi);
	it("passes a model that gives the hand-worked answers; names the case that differs", async () => {
		assert.equal((await checkLab("<p/>", spec, headless((n) => n * 2))).ok, true);
		const bad = await checkLab("<p/>", spec, headless(() => 6));
		assert.equal(bad.ok, false);
		assert.match(bad.text, /case 2 at END: out should be 10 but the simulation gives 6/);
	});
});
