import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { serverExecute } from "../tool-execute.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import type { DemoResult } from "../../core/contracts.ts";
import type { LabSpec } from "../../core/contracts/runbook.ts";
import { getHeadless, type DemoRunResult, type HeadlessApi } from "./headless.ts";
import { healToolRecord } from "../tools/heal.ts";
import { labDocument } from "../../core/lab-kit/kit.ts";
import { checkTruth, truthProbe } from "../../core/lab-truth.ts";
import { keepRejectedLab, readKitJs, type RejectedKeep } from "../../store/lab-library.ts";
import { runLabCritic, CRITIC_RUBRIC, type LabCriticInput, type LabCriticRecord, type LabCriticVerdict } from "./lab-critic.ts";

/**
 * The lab builder (docs/LESSON_ARCHITECTURE.md 5.2): the demo builder's write, headless run and fix loop, for a lab that
 * stands on the lab kit. The builder writes the page's fragment (markup, style, a script that calls Lab.init) and invents
 * the interaction; the kit is inlined by code. The headless run also asks the model the spec's hand-worked truth cases.
 * Never delivers untested; on failure the result is { html: "", notes: "FAILED: ..." }.
 */
export interface LabBuilderInput { title: string; brief: string; spec?: LabSpec }
export interface LabBuilderOptions {
	engine?: PiEngine;
	headless?: HeadlessApi;
	maxSteps?: number;
	onActivity?: (line: string) => void;
	abortSignal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
	chatId?: string;
	/** The model slot of the ONE revise round after the critic ("Sonnet first, Opus fixes": the planner/Opus slot). Default: the builder's engine. */
	reviseEngine?: PiEngine;
	/** The visual critic's model slot (default: the builder's engine). */
	criticEngine?: PiEngine;
	/** Test seam: replaces the critic; false skips it. */
	/** Test seam: where a candidate the critic sent back is kept (default: the library's rejected folder). */
	keep?: ((id: string, k: RejectedKeep) => unknown) | false;
	critic?: ((c: LabCriticInput) => Promise<LabCriticVerdict | { verdict: "skipped"; reason: string }>) | false;
	/** Test seam: the kit source (production reads src/core/lab-kit/kit.js). */
	kitJs?: string;
}

const INSTRUCTIONS = `You are a lab builder, a specialist sub-agent inside a learning application. You receive a LabSpec (the mechanism, the discovery, the hand-worked truth table) and deliver ONE interactive instrument that lets a learner find out how the mechanism works by touching it. You never see the lesson; the spec is everything you know.

THE FORM IS YOURS. The spec's "form" says what the lesson designer intended; improve on it if you see a better one. Pick the interaction that makes THIS mechanism visible, and never default to a template. Examples of the range, not a list: drag the geometry and watch it turn into pixels; a slider-driven simulation with a live formula; a board where the learner wires nodes together; a code playground with live output; a timing race to win; a "find the bug" scene; a small game with a score; a free canvas; two runs side by side. A Back/Step/Play/Reset stepper is available as Lab.stepper, one tool among many, right only when the mechanism is truly a sequence. The learner should DO something with their hands within seconds, and what they do should change what they see.

What the kit gives you (already inlined; do not write it): window.Lab with
- Lab.init({ id, params, simulate(params, seed) -> frames, state?(), onConfig?(cfg), fallback }): call it once. A frame is { stage, state, say?, changed? }, a named checkpoint of the model with its state; "stage" names come from the spec. The truth check calls window.lab.simulate(params) and reads the state at a stage, so simulate must run the REAL model from the parameters alone (not replay stored numbers), and its state keys must be spelled exactly as in the spec.
- Lab.h(tag, attrs, ...children): tiny DOM builder; "svg:circle" makes SVG elements; onclick etc. as attrs.
- Lab.emit(kind, extra): tell the teacher what the learner did. Call it on the learner's meaningful actions: Lab.emit("action", { what: "dragged corner B", value: ... }), and "chip", "toggle", "slider", "done" where they fit. Do not emit on every animation frame or mouse move; at most a few times a second.
- Lab.mark(root, keys): highlights (one colour) the elements with data-key in keys, to show what just changed. Use it when something changes.
- Lab.now(mount): a NOW line; say(text) narrates in under 25 words.
- Lab.gate(gate, mount, onAnswer): a predict-before-reveal box. Use it where a prediction fits (the spec lists gates).
- Lab.stepper(frames, mount, { gates, onFrame }): the optional timeline.
- Lab.runMany(n, params): n seeded runs for histograms.
- CSS variables --paper --sheet --ink --ink2 --rule --blue --mark --good --bad, light and dark; classes lk-btn, lk-row, lk-lbl, lk-card.

Runtime contract: your output is a fragment placed after the kit inside <body>: markup, an optional <style>, and a <script> that calls Lab.init. It runs in a sandboxed iframe with a policy that forbids all network and storage: no CDN, no fonts, no localStorage, no fetch. Vanilla JS with SVG or Canvas 2D. Layout flows to the full width; at 760px wide stay under 1300px tall; no horizontal scroll from 360px up (box-sizing, max-width:100%, SVG viewBox). Every control has a label and shows its value. Every number on screen comes from the model's code. Name things in the learner's words from the brief, with the standard term beside them. Show the arithmetic of what is happening. Render no "Try this" list and no list of instructions: the teacher says any nudges in chat, so the page is the instrument and nothing to read. At most ONE short hint line, tied to the current state, that names a control which exists right now. Nothing decorative, nothing the spec does not need.

PRINCIPLES, whatever the form: (a) the START STATE already shows the mechanism at work, filling the frame; never an empty canvas, a shape crammed in a corner, or a blank until the learner acts; choose the initial data and scale so the picture uses the space. (b) Every instruction, label and hint maps to a control that exists in the current state: if text says drag, something visible is draggable right now; if a control is not available in a state, no text points at it. (c) ANYTHING THAT LOOKS INTERACTIVE MUST BE INTERACTIVE: a dot, handle, ring, swatch, bar or button-shaped thing is either wired to pointer events (with a cursor and a visible response) or drawn so it plainly is not a control (no handle styling, no hover cursor); never decorate a point as a handle you did not wire. (d) THE VIEW KEEPS THE SUBJECT FRAMED as parameters change: when a scale, zoom, count or size parameter moves, recompute the viewBox, the zoom or the cell size so the subject stays centred and fills the frame at every value of every slider, never shrinking into a corner or running off an edge; test the extremes in your own interact(). (e) The frame is sized to your page's content at about 650px wide (it follows your content height, there is no fixed viewport), so use no 100vh or min-height in vh, and leave no big empty area inside your own page: size the picture to the width and let the page end where the content ends. (f) Show the real intermediate data of the mechanism, not a smooth stand-in: for a rasterizer the pixel cells are individually drawn and lit one by one as they are covered, for a cache the real lines and tags, for a parser the real tokens.

A VISUAL CRITIC (a lab that only re-asks a rule a sentence states is dropped, blocking fixes reject a lab, polish never does) LOOKS AT YOUR PAGE AFTER THE TESTS. It sees screenshots (start in dark, after one interaction, start in light) and the spec, and asks: ${CRITIC_RUBRIC.map((r, i) => `(${i + 1}) ${r}`).join(" ")} One revise round, then your lab is accepted or thrown away, so get these right the first time. Draw the mechanism itself: if it is a grid of pixels, draw the grid and light the cells; if a line of text says "drag", something must be draggable (pointer events on SVG or canvas, with a visible handle). So the critic can see an interaction, after Lab.init set window.lab.interact = function () { ... } that does what a learner would do with your main control through your own code (move a handle, press a chip) and returns; it is called once for the second screenshot. Keep every text block to two lines.

THE HOUSE RULE, never deliver untested: 1. write_lab with the fragment. 2. run_lab. It loads the page headless, asks window.lab.simulate for each truth case of the spec and compares with the hand-worked answer, and checks that every control changes something and nothing overflows at 760 or 400px. 3. If it fails, fix the SIMULATION (never the truth table, which was worked by hand) or the page, write_lab, run_lab again, until PASSED. 4. Finish with 1-3 sentences of notes for the teacher: what the learner does, what they should see, which form you chose and why. Never the HTML itself. Never claim success you did not see.`;

interface BuilderState { fragment: string | null; testedFragment: string | null; lastOk: boolean }

const writeInput = Type.Object({ html: Type.String({ description: "The fragment: markup, <style>, and a <script> that calls Lab.init. No <html>, <head> or kit." }) });
const runInput = Type.Object({});

const probeAll = (spec: LabSpec | undefined) => (spec?.truth.length ? `[${spec.truth.map(truthProbe).join(",")}]` : "typeof window.lab==='object'&&typeof window.lab.simulate==='function'");

/** The headless run plus the truth cases; the one place that says whether a lab is good. Exported for tests. */
export async function checkLab(doc: string, spec: LabSpec | undefined, headless: HeadlessApi): Promise<{ ok: boolean; text: string }> {
	let r: DemoRunResult;
	try {
		r = await headless.runDemo(doc, { settleMs: 500, probe: probeAll(spec), guidedSteps: false });
	} catch (e) {
		return { ok: false, text: `HEADLESS ERROR (retrying may help): ${e instanceof Error ? e.message : String(e)}` };
	}
	const problems: string[] = [
		...r.consoleErrors.map((x) => `console error: ${x}`),
		...r.pageErrors.map((x) => `uncaught error: ${x}`),
		...r.failedRequests.map((x) => `failed request (the page may use no network): ${x}`),
		...(r.usability ?? []),
	];
	if (spec?.truth.length) {
		const got = Array.isArray(r.probeResult) ? r.probeResult : [];
		for (const t of checkTruth(spec.truth, spec.truth.map((_, i) => got[i]))) if (!t.ok) problems.push(`truth: ${t.problem}`);
	} else if (r.probeResult !== true) problems.push("window.lab.simulate is missing: call Lab.init({ id, params, simulate }).");
	return problems.length
		? { ok: false, text: `FAILED:\n${problems.slice(0, 12).map((p) => `- ${p}`).join("\n")}\nFix the page or the simulation (never the truth table), write_lab and run_lab again.` }
		: { ok: true, text: "PASSED: clean run, every control changes something, and the model gives the hand-worked truth cases. Finish with your notes, or keep improving and re-test." };
}

export function createLabBuilderTools(state: BuilderState, headless: HeadlessApi, spec: LabSpec | undefined, title: string, kitJs: string, onActivity?: (line: string) => void): Record<string, AgentTool<any>> {
	return healToolRecord({
		write_lab: {
			name: "write_lab",
			label: "write_lab",
			description: "Write the lab's page fragment (overwrites the previous version). Always follow with run_lab.",
			parameters: writeInput,
			execute: serverExecute("write_lab", writeInput, async ({ html }) => {
				if (!html?.trim()) return "ERROR: empty fragment.";
				state.fragment = html;
				onActivity?.(`write_lab: ${(html.length / 1024).toFixed(1)} KB`);
				return `Saved (${html.length} bytes). Now call run_lab.`;
			}),
		},
		run_lab: {
			name: "run_lab",
			label: "run_lab",
			description: "Run the lab headless with the kit, check the spec's truth cases and usability, and report.",
			parameters: runInput,
			execute: serverExecute("run_lab", runInput, async () => {
				if (!state.fragment) return "ERROR: nothing to run, call write_lab first.";
				const reason = headless.unavailableReason();
				if (reason) return `HEADLESS UNAVAILABLE: ${reason}`;
				const res = await checkLab(labDocument(title, state.fragment, kitJs), spec, headless);
				if (!res.text.startsWith("HEADLESS ERROR")) {
					state.testedFragment = state.fragment;
					state.lastOk = res.ok;
				}
				onActivity?.(res.ok ? "run_lab: clean" : "run_lab: problems");
				return res.text;
			}),
		},
	});
}

/** One builder run (write, run_lab, fix) from `state`, ending in a verified result or a FAILED note. */
async function buildRound(input: LabBuilderInput, opts: LabBuilderOptions, headless: HeadlessApi, title: string, kitJs: string, state: BuilderState, revise?: { fixes: string[] }): Promise<DemoResult> {
	let finalText = "";
	const brief = [`Lab title: ${title}`, "Brief (the spec and everything you know):", input.brief.trim() || "(no brief)"];
	if (revise) brief.push("", "REVISION. Your page below already passes the truth check. A visual critic looked at screenshots of it and wants these fixes. Apply them (keep the truth cases passing), write_lab, run_lab until PASSED.", ...revise.fixes.map((f, i) => `${i + 1}. ${f}`), "", "YOUR CURRENT PAGE FRAGMENT:", state.fragment ?? "");
	try {
		const result = await runSubagent(Object.values(createLabBuilderTools(state, headless, input.spec, title, kitJs, opts.onActivity)), {
			role: "demoBuilder",
			engine: revise ? (opts.reviseEngine ?? opts.engine) : opts.engine,
			systemPrompt: INSTRUCTIONS,
			prompt: [...brief, "", "Build it, test it with run_lab, iterate until PASSED, then finish with your notes."].join("\n"),
			maxTurns: opts.maxSteps ?? 24,
			abortSignal: opts.abortSignal,
			onUsage: (u) => opts.onUsage?.(u),
			onToolStart: (n) => opts.onActivity?.(n),
			chatId: opts.chatId,
		});
		finalText = result.text;
	} catch (err) {
		if (err instanceof Error && err.name === "AbortError") throw err;
		return { title, html: "", tested: true, notes: `FAILED: the builder crashed: ${err instanceof Error ? err.message : String(err)}` };
	}
	if (!state.fragment) return { title, html: "", tested: true, notes: `FAILED: the builder never wrote a lab.${finalText ? ` (${finalText.slice(0, 300)})` : ""}` };
	const doc = labDocument(title, state.fragment, kitJs);
	if (state.testedFragment !== state.fragment || !state.lastOk) {
		opts.onActivity?.("final verification");
		const v = await checkLab(doc, input.spec, headless);
		if (!v.ok) return { title, html: "", tested: true, notes: `FAILED: the lab never passed verification. ${v.text.split("\n").slice(0, 4).join(" ")}` };
	}
	return { title, html: doc, tested: true, ...(finalText.trim() ? { notes: finalText.trim() } : {}) };
}

/**
 * Build, then look: the builder's run, the visual critic on its screenshots, and at most ONE revise round (the builder
 * again, with the critic's fixes), then accept or reject. Never loops. A critic that cannot run ("skipped") leaves the
 * lab judged by its truth check alone. The verdict rides back in `critic` for the library.
 */
export async function runLabBuilder(input: LabBuilderInput, opts: LabBuilderOptions = {}): Promise<DemoResult> {
	const headless = opts.headless ?? getHeadless();
	const title = input.title.trim() || "Lab";
	const reason = headless.unavailableReason();
	if (reason) return { title, html: "", tested: true, notes: `FAILED: ${reason}` };
	const kitJs = opts.kitJs ?? readKitJs();
	const state: BuilderState = { fragment: null, testedFragment: null, lastOk: false };
	const first = await buildRound(input, opts, headless, title, kitJs, state);
	if (!first.html || opts.critic === false) return first;

	const critic = opts.critic || ((c: LabCriticInput) => runLabCritic(c, { engine: opts.criticEngine ?? opts.engine, headless, onUsage: opts.onUsage, abortSignal: opts.abortSignal }));
	const record = (v: LabCriticVerdict | { verdict: "skipped"; reason: string }, revised: boolean, accepted: boolean): LabCriticRecord =>
		({ verdict: v.verdict, fixes: "fixes" in v ? v.fixes : [], ...("polish" in v && v.polish?.length ? { polish: v.polish } : {}), ...("purpose" in v && v.purpose?.length ? { purpose: v.purpose } : {}), revised, accepted, ...("reason" in v ? { note: v.reason } : {}) });
	opts.onActivity?.("visual critic");
	const keepIt = (round: 1 | 2, d: DemoResult, v: LabCriticVerdict, final: boolean) => {
		if (opts.keep === false) return;
		try { (opts.keep ?? keepRejectedLab)(input.spec?.id ?? (title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "lab"), { round, html: d.html, verdict: v.verdict, fixes: [...(v.purpose ?? []).map((p) => `PURPOSE: ${p}`), ...v.fixes, ...(v.polish ?? [])], ...(d.notes ? { notes: d.notes } : {}), final, ...(v.shots ? { shots: v.shots } : {}) }); } catch { /* keeping is best-effort */ }
	};
	const v1 = await critic({ title, spec: input.spec, notes: first.notes, doc: first.html });
	if (v1.verdict !== "fix") return { ...first, critic: record(v1, false, true) };
	// A lab that does not earn its place (it re-asks a rule a sentence states) is dropped at once: no rebuild can fix that, and the
	// step falls back to its non-lab activity (lab_open finds no lab, and the teacher uses the step's fallback).
	if (v1.purpose?.length) {
		keepIt(1, first, v1, true);
		return { title, html: "", tested: true, notes: `FAILED: the lab does not earn its place (the visual critic): ${v1.purpose.join(" | ")}`, critic: record(v1, false, false) };
	}
	keepIt(1, first, v1, false);

	opts.onActivity?.("revising after the critic");
	state.testedFragment = null;
	state.lastOk = false;
	const second = await buildRound(input, opts, headless, title, kitJs, state, { fixes: [...v1.fixes, ...(v1.polish ?? [])] });
	if (!second.html || second.html === first.html) return { title, html: "", tested: true, notes: `FAILED: the revise round after the visual critic ${second.html ? "changed nothing" : "did not deliver"}. ${second.html ? "" : second.notes ?? ""} Fixes asked: ${v1.fixes.join(" | ")}`.trim(), critic: record(v1, true, false) };
	const v2 = await critic({ title, spec: input.spec, notes: second.notes, doc: second.html });
	if (v2.verdict === "fix") keepIt(2, second, v2, true);
	if (v2.verdict === "fix") return { title, html: "", tested: true, notes: `FAILED: the visual critic still asks for fixes after one revise: ${[...(v2.purpose ?? []), ...v2.fixes].join(" | ")}`, critic: { ...record(v2, true, false), fixes: v2.fixes } };
	return { ...second, critic: { ...record(v2, true, true), fixes: v1.fixes } };
}
