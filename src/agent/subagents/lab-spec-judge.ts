import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import type { LabSpec } from "../../core/contracts/runbook.ts";

/**
 * A lab's purpose, judged from its spec BEFORE anything is built (10 Nov review B6). The visual critic only drops a
 * rule-restating lab after a whole build; the spec already says what is to be discovered, which controls there are and
 * what words cannot give, so one cheap call on it saves the build. One call, one turn, no retry (a cut-off answer is a
 * "keep": the critic still looks after the build). The call rides the feature ledger (withFeature in the caller, the
 * guarded stream writes data/usage/model-calls.jsonl), so its cost is visible like any other call.
 */
export interface LabSpecVerdict { drop: boolean; reason: string; skipped?: string }

const SYSTEM = `You judge whether a learning application's interactive lab deserves to be built, from its design spec alone. A lab costs the learner time to learn its controls and costs the app a build, so it must show something a sentence could not.

DROP the lab when either holds:
1. What the learner would do in it only re-asks a rule that is stated in a sentence: stamping, sorting or ticking items against a stated limit, format or yes-or-no criterion; a choice that already holds the answer; typing back facts it has just shown.
2. Its controls do not change what the discovery depends on: the sliders, toggles and chips set constants, cosmetics, or flip a stated rule, so no setting of them can reveal the thing to find.

KEEP the lab when driving it shows a mechanism, a motion, numbers changing with a parameter, a fuzzy boundary or a wrong belief that only appears when tried, and the controls are what produce that.

Reply with ONE JSON object and nothing else: {"drop":true|false,"reason":"one short sentence naming what the spec says"}. When unsure, keep.`;

export function specBrief(spec: LabSpec): string {
	return [
		`Title: ${spec.title}`,
		`Discovery (the one thing to find): ${spec.discovery}`,
		`Wrong picture to expose: ${spec.wrongPicture}`,
		`What words cannot give (the designer's claim): ${spec.whyNotText?.trim() || "(none given)"}`,
		`Form: ${spec.form}`,
		`Model state: ${spec.model.state}`,
		`Model parameters: ${spec.model.params.map((p) => `${p.name} (${p.label})`).join("; ") || "none"}`,
		`Controls: ${JSON.stringify({ sliders: spec.sliders?.map((s) => `${s.label} -> ${s.param}`), toggles: spec.toggles?.map((t) => `${t.label} breaks: ${t.breaks}`), chips: spec.chips?.map((c) => c.label), gates: spec.gates?.map((g) => g.prompt) })}`,
	].join("\n").slice(0, 3500);
}

/** Reads the model's answer; null when it is not a verdict. */
export function parseSpecVerdict(text: string): LabSpecVerdict | null {
	const m = text.match(/\{[\s\S]*\}/);
	if (!m) return null;
	try {
		const o = JSON.parse(m[0]) as { drop?: unknown; reason?: unknown };
		if (typeof o.drop !== "boolean") return null;
		return { drop: o.drop, reason: String(o.reason ?? "").trim().slice(0, 300) };
	} catch {
		return null;
	}
}

export interface LabSpecJudgeOptions { engine?: PiEngine; onUsage?: (u: Usage) => void; abortSignal?: AbortSignal }

/** One bounded call. Never throws except for an abort; any failure is a keep, noted in `skipped`. */
export async function judgeLabSpec(spec: LabSpec, opts: LabSpecJudgeOptions = {}): Promise<LabSpecVerdict> {
	try {
		const messages = [{ role: "user", content: [{ type: "text", text: specBrief(spec) }], timestamp: Date.now() }] as AgentMessage[];
		const r = await runSubagent([], { role: "extractor", engine: opts.engine, systemPrompt: SYSTEM, messages, maxTurns: 1, abortSignal: opts.abortSignal, onUsage: opts.onUsage });
		const v = parseSpecVerdict(r.text);
		return v ?? { drop: false, reason: "", skipped: `the answer was not a verdict: ${r.text.slice(0, 80)}` };
	} catch (e) {
		if (e instanceof Error && e.name === "AbortError") throw e;
		return { drop: false, reason: "", skipped: `the judge failed: ${e instanceof Error ? e.message : String(e)}` };
	}
}
