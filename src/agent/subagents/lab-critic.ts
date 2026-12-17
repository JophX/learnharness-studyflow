import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import type { LabSpec } from "../../core/contracts/runbook.ts";
import type { HeadlessApi, LabCapture } from "./headless.ts";

/**
 * The visual critic (docs/LESSON_ARCHITECTURE.md 5.3 item 6). The truth check proves a lab's numbers; this looks at what
 * the learner SEES: screenshots of the start state (dark and light) and of the state after one interaction, plus the
 * LabSpec, go to a vision model (the demoBuilder slot) with a short rubric. It answers pass, or a short list of fixes.
 */
export const CRITIC_RUBRIC = [
	"Does driving it show something words could not: a motion, a shape, numbers changing with a parameter, a process over time, a fuzzy boundary, or a wrong belief that only shows when tried (the spec's 'what words cannot give')? Or does the interaction just re-ask a rule a sentence states (sort or stamp items against a stated limit or format, a dropdown that already encodes the answer)?",
	"Does every control change something the discovery depends on (not a constant, a cosmetic, or a setting that only flips a stated yes-or-no rule)?",
	"Does the visible picture show the real mechanism itself, not a stand-in for it (a smooth drawing where the mechanism is a pixel grid, a label where it is a process)?",
	"Does every instruction or teacher line on the page match a control that really exists (a line that says drag must have something draggable)?",
	"Is the main interaction direct manipulation or play with the thing itself, rather than reading a list? Does the start state already show the mechanism filling the frame (not an empty canvas or a shape crammed in a corner)?",
	"Is any text block longer than about 2 lines, or a reading list of steps or a \"Try this\" panel? (At most one short hint line is fine.)",
	"Is there dead space (a big empty area) or overlap or clipped content?",
	"Does the picture keep the subject framed as the parameters change (auto-fit or zoom), rather than letting it shrink into a corner or run off the edge at the extremes of a slider? Does anything that looks interactive (a handle, a dot, a button-like shape) really respond to the pointer?",
	"Does it read well in both light and dark (contrast, nothing invisible)?",
];

/** verdict is "fix" only when a BLOCKING or PURPOSE fix exists; `fixes` are the blocking ones, `polish` the rest (never a rejection);
 *  `purpose` says the lab should not exist (it re-asks a stated rule): rejected at once, since no revise round can fix that. */
export interface LabCriticVerdict { verdict: "pass" | "fix"; fixes: string[]; polish?: string[]; purpose?: string[]; /** The screenshots the verdict was given on (kept with a rejected candidate). */ shots?: LabCapture }
/** What is kept with a lab in the library. */
export interface LabCriticRecord { verdict: "pass" | "fix" | "skipped"; fixes: string[]; polish?: string[]; purpose?: string[]; revised: boolean; accepted: boolean; note?: string }

const SYSTEM = `You are the visual critic of a learning application's interactive labs. A builder made a lab; its numbers were already checked. You see only what the learner sees: screenshots, and the lab's spec. Each screenshot is exactly the lab's frame in the chat: as wide as the chat column and as tall as the page's own content, so any empty area you see is empty inside the page itself (it is not padding from the screenshot). You are strict, concrete and brief. You never praise.

Rubric, answer each silently:
${CRITIC_RUBRIC.map((r, i) => `${i + 1}. ${r}`).join("\n")}

Every fix has a severity.
PURPOSE (the lab is dropped at once and the lesson says it in words instead; no rebuild can fix it): the lab does not earn its place, because what the learner does in it only re-asks a rule that one sentence states (stamping, sorting or ticking items against a stated limit or format; a dropdown or toggle that already holds the answer), so it costs them the time to learn its controls and teaches nothing words would not. Judge it against the spec's "what words cannot give": if that claim does not hold for what you see, it is PURPOSE. Use it only for that; a lab that shows a real mechanism badly is BLOCKING, not PURPOSE.
BLOCKING (the lab is rejected): the mechanism is not visibly shown (a stand-in instead of the real intermediate data); a control that looks interactive but is not, or that changes nothing the discovery depends on, or an instruction with no control behind it; broken or unreadable (overlap that hides content, errors); mostly reading instead of doing.
POLISH (never rejects): everything else, such as a hint naming a value a slider is already at, one caption touching the picture without hiding anything, a start state that could show more, alignment, spacing, colour taste.

Reply with ONE JSON object and nothing else: {"fixes":[{"severity":"purpose"|"blocking"|"polish","fix":"..."}]}, with at most 1 purpose, 3 blocking and 3 polish fixes, the most important first, or {"fixes":[]} when every item holds. Each fix is one concrete instruction to the builder naming what you saw and what to change (for example "the RASTER panel draws a smooth triangle; draw the pixel grid and light the covered cells instead"). When a picture is wrong only at an extreme (a slider at its end), judge it by the "after" image and ask for auto-fit. Be honest about severity: when the mechanism is visibly shown and works, the lab passes, whatever polish remains. Never repeat a point, and never ask for decoration. Judge the final state of the page, not what an earlier version lacked.`;

/** Reads the model's answer; null when it is not a verdict. A bare string fix counts as blocking (the old format). */
export function parseVerdict(text: string): LabCriticVerdict | null {
	const m = text.match(/\{[\s\S]*\}/);
	if (!m) return null;
	try {
		const o = JSON.parse(m[0]) as { verdict?: unknown; fixes?: unknown };
		if (o.verdict === "pass" && !Array.isArray(o.fixes)) return { verdict: "pass", fixes: [] };
		if (o.verdict !== undefined && o.verdict !== "pass" && o.verdict !== "fix") return null;
		if (!Array.isArray(o.fixes)) return null;
		const blocking: string[] = [], polish: string[] = [], purpose: string[] = [];
		for (const f of o.fixes) {
			const isObj = f && typeof f === "object";
			const text = String(isObj ? ((f as { fix?: unknown }).fix ?? "") : f).trim();
			if (!text) continue;
			const sev = isObj ? (f as { severity?: unknown }).severity : undefined;
			(sev === "polish" ? polish : sev === "purpose" ? purpose : blocking).push(text);
		}
		if (o.verdict === "fix" && !blocking.length && !polish.length && !purpose.length) return null;
		const b = blocking.slice(0, 3), p = polish.slice(0, 3), u = purpose.slice(0, 1);
		return { verdict: b.length || u.length ? "fix" : "pass", fixes: b, ...(p.length ? { polish: p } : {}), ...(u.length ? { purpose: u } : {}) };
	} catch { /* not JSON */ }
	return null;
}

export interface LabCriticInput { title: string; spec?: LabSpec; notes?: string; doc: string }
export interface LabCriticOptions { engine?: PiEngine; headless: HeadlessApi; onUsage?: (u: Usage) => void; abortSignal?: AbortSignal }

/** One critic call. Never throws: a critic that cannot run says "skipped" and the lab is judged by its truth check alone. */
export async function runLabCritic(input: LabCriticInput, opts: LabCriticOptions): Promise<LabCriticVerdict | { verdict: "skipped"; reason: string }> {
	if (!opts.headless.captureLab) return { verdict: "skipped", reason: "this browser helper cannot take screenshots" };
	try {
		const cap = await opts.headless.captureLab(input.doc);
		const spec = input.spec;
		const text = [
			`Lab: ${input.title}`,
			spec ? `Form the designer intended: ${spec.form}\nWhat words cannot give (the designer's claim for this lab): ${spec.whyNotText?.trim() || "(none given)"}\nDiscovery: ${spec.discovery}\nWrong picture to expose: ${spec.wrongPicture}\nTeacher nudges (said in chat, not meant to be on the page): ${(spec.nudges ?? []).join(" | ") || "none"}\nControls the spec offers: ${JSON.stringify({ sliders: spec.sliders, toggles: spec.toggles, chips: spec.chips })}` : "(no spec)",
			input.notes ? `Builder's notes: ${input.notes}` : "",
			`Images, in order: 1 the start state in the dark theme; ${cap.afterDark ? `2 the state after ${cap.interaction === "builder-script" ? "the builder's own scripted interaction" : "the first slider was moved to an extreme"}; 3` : "(no second state: nothing could be operated, which is itself a problem if the lab has controls); 2"} the start state in the light theme.`,
			cap.frame ? `Every image is ${cap.frame.width}x${cap.frame.height}px: the lab frame exactly as the chat sizes it to the page's content.` : "",
			cap.pageErrors.length ? `Page errors: ${cap.pageErrors.join("; ")}` : "",
			"Judge by the rubric. Reply with the JSON object only.",
		].filter(Boolean).join("\n");
		const img = (b: Buffer) => ({ type: "image" as const, data: b.toString("base64"), mimeType: "image/png" });
		const content = [{ type: "text" as const, text }, img(cap.startDark), ...(cap.afterDark ? [img(cap.afterDark)] : []), img(cap.startLight)];
		const messages = [{ role: "user", content, timestamp: Date.now() }] as AgentMessage[];
		const r = await runSubagent([], { role: "demoBuilder", engine: opts.engine, systemPrompt: SYSTEM, messages, maxTurns: 1, abortSignal: opts.abortSignal, onUsage: opts.onUsage });
		const v = parseVerdict(r.text);
		return v ? { ...v, shots: cap } : { verdict: "skipped", reason: `the critic's answer was not a verdict: ${r.text.slice(0, 120)}` };
	} catch (e) {
		if (e instanceof Error && e.name === "AbortError") throw e;
		return { verdict: "skipped", reason: `the critic failed: ${e instanceof Error ? e.message : String(e)}` };
	}
}
