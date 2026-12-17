/** The visual critic of the lab build: pass, fix then pass, fix then reject, never more than one revise round. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { HeadlessApi } from "../src/agent/subagents/headless.ts";
import { runLabBuilder } from "../src/agent/subagents/lab-builder.ts";
import { getHeadless, LAB_FRAME_WIDTH, clampLabFrameHeight } from "../src/agent/subagents/headless.ts";
import { parseVerdict, runLabCritic, type LabCriticVerdict } from "../src/agent/subagents/lab-critic.ts";

const fauxEngine = (steps: FauxResponseStep[]): PiEngine => {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};
const call = (name: string, input: unknown) => () => fauxAssistantMessage([fauxToolCall(name, input as ToolCall["arguments"], { id: `${name}-${Math.random()}` })], { stopReason: "toolUse" });
/** One builder round: write the page, run it, say the notes. */
const round = (tag: string): FauxResponseStep[] => [call("write_lab", { html: `<p>${tag}</p>` }), call("run_lab", {}), fauxAssistantMessage(`notes ${tag}`)];
const png = Buffer.from("89504e470d0a1a0a", "hex");
const headless = (shots?: { n: number }): HeadlessApi => ({
	unavailableReason: () => null,
	runDemo: async () => ({ ok: true, consoleErrors: [], pageErrors: [], failedRequests: [], usability: [], probeResult: true }),
	captureLab: async () => { if (shots) shots.n++; return { startDark: png, afterDark: png, startLight: png, interaction: "builder-script" as const, pageErrors: [] }; },
} as unknown as HeadlessApi);
const critic = (answers: LabCriticVerdict[]) => {
	const seen: string[] = [];
	return { seen, fn: async (c: { doc: string }) => { seen.push(c.doc); return answers[seen.length - 1]!; } };
};
const run = (engine: PiEngine, c: ReturnType<typeof critic>, acts: string[]) =>
	runLabBuilder({ title: "T", brief: "b" }, { engine, headless: headless(), kitJs: "/*kit*/", critic: c.fn, onActivity: (l) => acts.push(l) });
const writes = (acts: string[]) => acts.filter((a) => a.startsWith("write_lab:")).length;

describe("lab visual critic", () => {
	it("pass: one builder round, the verdict is recorded, the lab is accepted", async () => {
		const c = critic([{ verdict: "pass", fixes: [] }]);
		const acts: string[] = [];
		const out = await run(fauxEngine(round("one")), c, acts);
		assert.match(out.html, /<p>one<\/p>/);
		assert.deepEqual(out.critic, { verdict: "pass", fixes: [], revised: false, accepted: true });
		assert.equal(writes(acts), 1);
	});
	it("polish only: passes at once, no revise, polish is recorded", async () => {
		const c = critic([{ verdict: "pass", fixes: [], polish: ["caption touches the edge"] }]);
		const acts: string[] = [];
		const out = await run(fauxEngine(round("one")), c, acts);
		assert.equal(c.seen.length, 1);
		assert.equal(writes(acts), 1);
		assert.deepEqual(out.critic, { verdict: "pass", fixes: [], polish: ["caption touches the edge"], revised: false, accepted: true });
		assert.ok(out.html);
	});
	it("blocking plus polish: both go to the one revise, a polish-only second verdict is accepted", async () => {
		const c = critic([{ verdict: "fix", fixes: ["draw the grid"], polish: ["move caption"] }, { verdict: "pass", fixes: [], polish: ["more"] }]);
		const out = await run(fauxEngine([...round("one"), ...round("two")]), c, []);
		assert.equal(c.seen.length, 2);
		assert.equal(out.critic?.accepted, true);
	});
	it("parseVerdict: severity decides; polish never rejects; bare strings are blocking", () => {
		assert.deepEqual(parseVerdict('{"fixes":[{"severity":"polish","fix":"a"}]}'), { verdict: "pass", fixes: [], polish: ["a"] });
		assert.deepEqual(parseVerdict('{"fixes":[{"severity":"blocking","fix":"b"},{"severity":"polish","fix":"a"}]}'), { verdict: "fix", fixes: ["b"], polish: ["a"] });
		assert.deepEqual(parseVerdict('{"verdict":"fix","fixes":["old"]}'), { verdict: "fix", fixes: ["old"] });
		assert.deepEqual(parseVerdict('{"fixes":[]}'), { verdict: "pass", fixes: [] });
	});
	it("fix then pass: one revise round with the fixes in its brief, the revised page is delivered", async () => {
		const c = critic([{ verdict: "fix", fixes: ["draw the pixel grid"] }, { verdict: "pass", fixes: [] }]);
		const acts: string[] = [];
		let brief = "";
		const engine = fauxEngine([...round("one"), (ctx: any) => { brief = JSON.stringify(ctx.messages); return call("write_lab", { html: "<p>two</p>" })(); }, call("run_lab", {}), fauxAssistantMessage("notes two")]);
		const out = await run(engine, c, acts);
		assert.match(out.html, /<p>two<\/p>/);
		assert.equal(out.critic?.accepted, true);
		assert.equal(out.critic?.revised, true);
		assert.deepEqual(out.critic?.fixes, ["draw the pixel grid"]);
		assert.equal(writes(acts), 2);
		assert.equal(c.seen.length, 2);
	});
	it("fix then reject: nothing is delivered, the fixes are in the note, and the critic is asked only twice", async () => {
		const c = critic([{ verdict: "fix", fixes: ["a"] }, { verdict: "fix", fixes: ["still a smooth triangle"] }, { verdict: "fix", fixes: ["never asked"] }]);
		const acts: string[] = [];
		const out = await run(fauxEngine([...round("one"), ...round("two"), ...round("three")]), c, acts);
		assert.equal(out.html, "");
		assert.match(out.notes!, /still asks for fixes after one revise.*smooth triangle/);
		assert.equal(out.critic?.accepted, false);
		assert.equal(c.seen.length, 2);
		assert.equal(writes(acts), 2, "never a second revise");
	});
	it("a revise round that cannot pass the tests is a rejection, not another round", async () => {
		const c = critic([{ verdict: "fix", fixes: ["x"] }]);
		const acts: string[] = [];
		const out = await run(fauxEngine([...round("one"), fauxAssistantMessage("I give up")]), c, acts);
		assert.equal(out.html, "");
		assert.match(out.notes!, /revise round/);
		assert.equal(c.seen.length, 1);
	});
	it("a critic that cannot run (skipped) leaves the lab to its truth check and is recorded", async () => {
		const out = await runLabBuilder({ title: "T", brief: "b" }, { engine: fauxEngine(round("one")), headless: headless(), kitJs: "/*kit*/", critic: async () => ({ verdict: "skipped", reason: "no screenshots" }) });
		assert.match(out.html, /<p>one<\/p>/);
		assert.equal(out.critic?.verdict, "skipped");
		assert.equal(out.critic?.accepted, true);
	});
});

describe("lab critic keeper and nudges", () => {
	it("a rejected candidate is kept with its verdict and screenshots; a revised one that passes is not kept as rejected", async () => {
		const kept: any[] = [];
		const shots = { startDark: png, afterDark: png, startLight: png, interaction: "builder-script" as const, pageErrors: [] };
		const c = critic([{ verdict: "fix", fixes: ["a"], shots }, { verdict: "fix", fixes: ["still"], shots }]);
		await runLabBuilder({ title: "T", brief: "b", spec: { id: "k-lab", truth: [] } as any }, { engine: fauxEngine([...round("one"), ...round("two")]), headless: headless(), kitJs: "/*kit*/", critic: c.fn, keep: (id, k) => kept.push({ id, ...k }) });
		assert.deepEqual(kept.map((k) => [k.id, k.round, k.final]), [["k-lab", 1, false], ["k-lab", 2, true]]);
		assert.match(kept[1].html, /two/);
		assert.deepEqual(kept[1].fixes, ["still"]);
		assert.ok(kept[1].shots.startDark);
	});
	it("the library keeper writes html, verdict and pngs to disk", async () => {
		const fs = await import("node:fs");
		const { keepRejectedLab } = await import("../src/store/lab-library.ts");
		const dir = keepRejectedLab("keep-me", { round: 2, html: "<p>x</p>", verdict: "fix", fixes: ["f"], final: true, shots: { startDark: png, afterDark: null, startLight: png } })!;
		assert.deepEqual(fs.readdirSync(dir).sort(), ["lab.html", "start-dark.png", "start-light.png", "verdict.json"]);
		assert.equal(JSON.parse(fs.readFileSync(`${dir}/verdict.json`, "utf8")).fixes[0], "f");
		assert.equal(keepRejectedLab("../bad", { round: 1, html: "", verdict: "fix", fixes: [], final: false }), null);
	});
	it("the critic sends the nudges as chat lines, and the lab check does not demand a Try-this list", async () => {
		let text = "";
		const spec = { form: "f", discovery: "d", wrongPicture: "w", nudges: ["push B past A"], sliders: [], toggles: [], chips: [] } as any;
		const engine = fauxEngine([(ctx: any) => { text = JSON.stringify(ctx.messages); return fauxAssistantMessage('{"verdict":"pass"}'); }]);
		const v = await runLabCritic({ title: "T", spec, doc: "<p/>" }, { engine, headless: headless() });
		assert.equal(v.verdict, "pass");
		assert.match(text, /push B past A/);
		assert.match(text, /not meant to be on the page/);
		const calls: any[] = [];
		const h = { ...headless(), runDemo: async (_d: string, o: any) => { calls.push(o); return { ok: true, consoleErrors: [], pageErrors: [], failedRequests: [], usability: [], probeResult: true }; } } as unknown as HeadlessApi;
		const { checkLab } = await import("../src/agent/subagents/lab-builder.ts");
		assert.equal((await checkLab("<p/>", undefined, h)).ok, true);
		assert.equal(calls[0].guidedSteps, false);
	});
});

describe("lab revise on the Opus slot", () => {
	const hl = headless();
	it("builds on the builder engine, revises on reviseEngine, and the critic never triggers a second revise", async () => {
		const build = fauxEngine(round("one"));
		const opus = fauxEngine([...round("two"), ...round("three")]);
		const c = critic([{ verdict: "fix", fixes: ["a"] }, { verdict: "fix", fixes: ["b"] }, { verdict: "fix", fixes: ["c"] }]);
		const acts: string[] = [];
		const out = await runLabBuilder({ title: "T", brief: "b" }, { engine: build, reviseEngine: opus, headless: hl, kitJs: "/*kit*/", critic: c.fn, onActivity: (l) => acts.push(l) });
		assert.equal(out.html, "");
		assert.equal(c.seen.length, 2);
		assert.equal(c.seen[0]!.includes("<p>one</p>"), true);
		assert.equal(c.seen[1]!.includes("<p>two</p>"), true, "the revise ran on the Opus engine");
		assert.equal(writes(acts), 2);
		assert.equal(opus.model.id.length > 0, true);
	});
	it("a pass after an Opus revise delivers the Opus page; without reviseEngine the builder engine revises", async () => {
		const build = fauxEngine(round("one"));
		const opus = fauxEngine(round("two"));
		const out = await runLabBuilder({ title: "T", brief: "b" }, { engine: build, reviseEngine: opus, headless: hl, kitJs: "/*kit*/", critic: critic([{ verdict: "fix", fixes: ["a"] }, { verdict: "pass", fixes: [] }]).fn });
		assert.match(out.html, /<p>two<\/p>/);
		const solo = await runLabBuilder({ title: "T", brief: "b" }, { engine: fauxEngine([...round("one"), ...round("two")]), headless: hl, kitJs: "/*kit*/", critic: critic([{ verdict: "fix", fixes: ["a"] }, { verdict: "pass", fixes: [] }]).fn });
		assert.match(solo.html, /<p>two<\/p>/);
	});
});

describe("runLabCritic", () => {
	const input = { title: "T", doc: "<p/>" };
	it("sends the three screenshots and reads a pass or fixes from the model", async () => {
		const shots = { n: 0 };
		let images = 0;
		const engine = fauxEngine([(ctx: any) => { images = JSON.stringify(ctx.messages).split('"type":"image"').length - 1; return fauxAssistantMessage('{"verdict":"fix","fixes":["panel is a stand-in"]}'); }]);
		const v = await runLabCritic(input, { engine, headless: headless(shots) });
		assert.deepEqual({ verdict: v.verdict, fixes: "fixes" in v ? v.fixes : [] }, { verdict: "fix", fixes: ["panel is a stand-in"] });
		assert.equal(images, 3);
		assert.equal(shots.n, 1);
		assert.equal((await runLabCritic(input, { engine: fauxEngine([fauxAssistantMessage('```json\n{"verdict":"pass"}\n```')]), headless: headless() })).verdict, "pass");
	});
	it("an unreadable answer or a helper without screenshots is skipped, never a failure", async () => {
		const bad = await runLabCritic(input, { engine: fauxEngine([fauxAssistantMessage("looks fine")]), headless: headless() });
		assert.equal(bad.verdict, "skipped");
		const none = await runLabCritic(input, { engine: fauxEngine([]), headless: { unavailableReason: () => null } as unknown as HeadlessApi });
		assert.equal(none.verdict, "skipped");
		assert.equal(parseVerdict('{"verdict":"fix","fixes":[]}'), null);
	});
});

const pngSize = (b: Buffer) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
describe("lab capture matches the chat frame", () => {
	it("the frame is the chat column's width and clamps like the resize bridge", () => {
		assert.equal(LAB_FRAME_WIDTH, 652);
		assert.equal(clampLabFrameHeight(10), 80);
		assert.equal(clampLabFrameHeight(99999), 2400);
		assert.equal(clampLabFrameHeight(512.4), 512);
	});
	it("tells the critic the exact frame size", async () => {
		let text = "";
		const hl = { ...headless(), captureLab: async () => ({ startDark: png, afterDark: null, startLight: png, interaction: "none" as const, pageErrors: [], frame: { width: 652, height: 333 } }) } as unknown as HeadlessApi;
		const engine = fauxEngine([(ctx: any) => { text = JSON.stringify(ctx.messages); return fauxAssistantMessage('{"verdict":"pass"}'); }]);
		await runLabCritic({ title: "T", doc: "<p>x</p>" }, { engine, headless: hl });
		assert.match(text, /652x333px/);
	});
	it("real browser: picture is as tall as the content (no fixed tall viewport), and its own dead space stays visible", { skip: !getHeadless().available() }, async () => {
		const hl = getHeadless();
		const small = await hl.captureLab!("<!doctype html><html><body style='margin:0'><div style='height:300px;background:#468'></div></body></html>", { settleMs: 100 });
		assert.deepEqual(pngSize(small.startDark), { w: 652, h: 300 });
		assert.deepEqual(small.frame, { width: 652, height: 300 });
		// a lab whose own content box is mostly empty: 900px page, drawing only in the top 200px
		const sparse = await hl.captureLab!("<!doctype html><html><body style='margin:0'><div style='height:200px;background:#468'></div><div style='height:700px'></div></body></html>", { settleMs: 100 });
		assert.deepEqual(pngSize(sparse.startLight), { w: 652, h: 900 });
	});
});
