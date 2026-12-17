/**
 * Labs: "Sonnet builds" (docs/LESSON_ARCHITECTURE.md 5.2-5.3). The runbook's LabSpec goes to the existing demo builder
 * (the `demoBuilder` role, headless self-test and all) as its brief; then code runs the spec's hand-worked truth table
 * in a headless page and rejects a lab whose simulation disagrees. An accepted lab is stored in data/labs/library/<id>/
 * (lab.html, meta.json) for the lab kit (P4) to embed; nothing here puts it in a chat.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { labDir, putLab, readLabMeta, SAFE_LAB_ID, type LabMeta } from "../../store/lab-library.ts";
import type { LabSpec, Runbook } from "../../core/contracts/runbook.ts";
import { checkTruth, labBrief, specFingerprint, truthProbe } from "../../core/lab-truth.ts";
import { labSpecShapeProblems } from "../../core/runbook-shape.ts";
import type { DemoBuilderInput, DemoBuilderOptions } from "../../agent/subagents/demo-builder.ts";
import { runLabBuilder, type LabBuilderInput } from "../../agent/subagents/lab-builder.ts";
import { KIT_VERSION } from "../../core/lab-kit/kit.ts";
import { getHeadless, type HeadlessApi } from "../../agent/subagents/headless.ts";
import { judgeLabSpec, type LabSpecVerdict } from "../../agent/subagents/lab-spec-judge.ts";
/** The demo builder's own model slot, read from settings (the chat handler is imported late: it imports this feature's triggers). */
const defaultDemoEngine = async () => (await import("../chat-handler.ts")).resolveEngine("demoBuilder");
/** The revise round's slot: the planner (Opus), thinking capped at high, so a lab revise ends in bounded time. */
/** The spec judge's slot: the cheap extractor tier (one short call). */
const defaultJudgeEngine = async () => (await import("../chat-handler.ts")).resolveEngine("extractor");
const defaultReviseEngine = async () => (await import("../chat-handler.ts")).engineForSession("planner", "high");
import { withFeature } from "../../agent/call-guard.ts";
import type { DemoResult } from "../../core/contracts.ts";

export { labDir, readLabMeta, type LabMeta };
const SAFE = SAFE_LAB_ID;
export type LabOutcome =
	| { status: "reused"; id: string }
	| { status: "built"; id: string; html: string; meta: LabMeta }
	| { status: "rejected"; id: string; reason: string; truth: LabMeta["truth"] };


/** The ~30 lines that turn a lab spec into the demo job's input: title plus brief (the spec, the contract, the truth table). */
export function labSpecToDemoInput(spec: LabSpec, hooks: readonly string[] = []): DemoBuilderInput {
	const words = hooks.length ? `\n\nTHE LEARNER'S OWN WORDS, to use as labels beside the standard terms: ${hooks.join("; ")}` : "";
	return {
		title: spec.title,
		brief: `${labBrief(spec)}\n\nTHE DISCOVERY: ${spec.discovery}\nTHE WRONG PICTURE to expose at the end: ${spec.wrongPicture}${spec.nudges?.length ? `\nNUDGES the teacher may say in chat (NOT for the page: render no instruction list from them; at most one short hint tied to the current state): ${spec.nudges.join(" | ")}` : ""}${words}`,
	};
}

export interface BuildLabOptions {
	hooks?: readonly string[];
	engine?: DemoBuilderOptions["engine"];
	/** The one revise round after the visual critic ("Sonnet builds, Opus fixes"); default: the planner slot. */
	reviseEngine?: DemoBuilderOptions["engine"];
	headless?: HeadlessApi;
	/** Test seam: replaces the builder agent. */
	builder?: (input: DemoBuilderInput, opts: DemoBuilderOptions) => Promise<DemoResult>;
	onActivity?: (line: string) => void;
	signal?: AbortSignal;
	/** Judges the spec's purpose before any build; false skips it. Default: the cheap model, except under a `builder` test seam. */
	judge?: ((spec: LabSpec) => Promise<LabSpecVerdict>) | false;
}

/** Builds one lab once (a lab already in the library with the same spec is reused) and checks its truth table. Never throws, never loops: one builder run. */
export async function buildLab(spec: LabSpec, opts: BuildLabOptions = {}): Promise<LabOutcome> {
	const id = spec.id;
	const shape = SAFE.test(String(id)) ? labSpecShapeProblems(spec, id) : [`Lab id "${id}" is not a plain lowercase id.`];
	if (shape.length) return { status: "rejected", id, reason: shape.join(" "), truth: [] };
	const fingerprint = specFingerprint(spec);
	const old = readLabMeta(id);
	if (old?.truthPassed && old.fingerprint === fingerprint && (old.kitVersion ?? 0) === KIT_VERSION && fs.existsSync(path.join(labDir(id), "lab.html"))) return { status: "reused", id };

	// Purpose first, from the spec (review B6): a lab that only re-asks a stated rule, or whose controls do not change the discovery, is never built;
	// the step uses its non-lab activity (lab_open finds no lab and the teacher uses the step's fallback).
	const judge = opts.judge === false ? undefined : opts.judge ?? (opts.builder ? undefined : async (sp: LabSpec) => {
		const engine = await defaultJudgeEngine().catch(() => undefined);
		return withFeature("lab-spec-judge", `lab-spec-judge:${sp.id}`, () => judgeLabSpec(sp, { ...(engine ? { engine } : {}), ...(opts.signal ? { abortSignal: opts.signal } : {}) }));
	});
	if (judge) {
		opts.onActivity?.("judging the lab's purpose");
		const v = await judge(spec).catch((e): LabSpecVerdict => { if (e instanceof Error && e.name === "AbortError") throw e; return { drop: false, reason: "", skipped: "the judge failed" }; });
		if (v.drop) return { status: "rejected", id, reason: `the lab does not earn its place (judged from its spec, nothing built): ${v.reason}`, truth: [] };
	}
	const headless = opts.headless ?? getHeadless();
	const build = (opts.builder ?? runLabBuilder) as (input: LabBuilderInput, o: DemoBuilderOptions) => Promise<DemoResult>;
	const engine = opts.engine ?? (opts.builder ? undefined : await defaultDemoEngine());
	const reviseEngine = opts.reviseEngine ?? (opts.builder ? undefined : await defaultReviseEngine().catch(() => undefined));
	let demo: DemoResult;
	try {
		demo = await withFeature("lab-build", `lab-build:${id}`, () => build({ ...labSpecToDemoInput(spec, opts.hooks), spec }, { ...(engine ? { engine } : {}), ...(reviseEngine ? { reviseEngine } : {}), headless, ...(opts.onActivity ? { onActivity: opts.onActivity } : {}), ...(opts.signal ? { abortSignal: opts.signal } : {}) }));
	} catch (e) {
		return { status: "rejected", id, reason: `the builder crashed: ${e instanceof Error ? e.message : String(e)}`, truth: [] };
	}
	if (!demo.html) return { status: "rejected", id, reason: demo.notes ?? "the builder delivered nothing", truth: [] };

	const got: unknown[] = [];
	for (const c of spec.truth) {
		try {
			const r = await headless.runDemo(demo.html, { settleMs: 400, probe: truthProbe(c), guidedSteps: false });
			got.push(r.probeResult);
		} catch (e) {
			got.push({ __error: e instanceof Error ? e.message : String(e) });
		}
	}
	const truth = checkTruth(spec.truth, got);
	const bad = truth.filter((t) => !t.ok);
	if (bad.length) return { status: "rejected", id, reason: `the simulation does not match the hand-worked truth table: ${bad.map((b) => b.problem).join(" | ")}`, truth };

	const meta = putLab(spec, demo.html, { id, fingerprint, truthPassed: true, builtAt: new Date().toISOString(), ...(demo.notes ? { notes: demo.notes } : {}), ...(demo.critic ? { critic: demo.critic } : {}), truth });
	return { status: "built", id, html: demo.html, meta };
}

/** Builds every lab of a runbook that carries a spec, one after the other. Failures are logged by the caller; the lesson goes on without that lab. */
export async function buildLabsOf(rb: Runbook, opts: BuildLabOptions = {}): Promise<LabOutcome[]> {
	const out: LabOutcome[] = [];
	for (const l of rb.labs) if (l.spec) out.push(await buildLab(l.spec, { hooks: rb.pitch.hooks, ...opts }));
	return out;
}
