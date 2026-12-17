/**
 * The lab truth table check (docs/LESSON_ARCHITECTURE.md 5.3), pure. A planner writes a LabSpec with hand-worked cases
 * (`truth`); a builder writes `window.lab = { simulate(params) -> frames }`; code runs each case in a headless page and
 * compares. A lab whose simulation disagrees with the hand-worked answer is rejected, so a lesson never teaches a wrong lab.
 */
import type { LabSpec } from "./contracts/runbook.ts";

export type TruthCase = LabSpec["truth"][number];
export interface TruthResult { index: number; ok: boolean; problem?: string }

/** The page expression for one case: the state of the last frame at stage `at`, or `{ __error }`. */
export function truthProbe(c: TruthCase): string {
	return `(()=>{try{const fr=window.lab.simulate(${JSON.stringify(c.params)});const m=(fr||[]).filter(function(f){return f&&f.stage===${JSON.stringify(c.at)}});return m.length?m[m.length-1].state:{__error:"no frame has stage "+${JSON.stringify(c.at)}}}catch(e){return {__error:String(e&&e.message||e)}}})()`;
}

/** Numbers match within 1e-6 (relative for large values); everything else must be structurally equal. */
export function sameValue(a: unknown, b: unknown): boolean {
	if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
	if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
		const ka = Object.keys(a as object), kb = Object.keys(b as object);
		return ka.length === kb.length && ka.every((k) => k in (b as object) && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
	}
	return a === b;
}

const show = (v: unknown) => { const s = JSON.stringify(v); return s === undefined ? "undefined" : s.length > 80 ? `${s.slice(0, 77)}...` : s; };

/** Compares the probe results (one per truth case, in order) with what the spec expects. */
export function checkTruth(truth: readonly TruthCase[], got: readonly unknown[]): TruthResult[] {
	return truth.map((c, index) => {
		const g = got[index];
		if (g === null || typeof g !== "object") return { index, ok: false, problem: `case ${index + 1}: simulate returned no state at stage ${c.at} (got ${show(g)})` };
		const state = g as Record<string, unknown>;
		if (typeof state.__error === "string") return { index, ok: false, problem: `case ${index + 1}: ${state.__error}` };
		const wrong = Object.entries(c.expect).filter(([k, v]) => !sameValue(state[k], v));
		return wrong.length
			? { index, ok: false, problem: `case ${index + 1} at ${c.at}: ${wrong.map(([k, v]) => `${k} should be ${show(v)} but the simulation gives ${show(state[k])}`).join("; ")}` }
			: { index, ok: true };
	});
}

/** A fingerprint of the parts of a spec that decide what is built, so a lab already in the library is not built twice. */
export function specFingerprint(spec: LabSpec): string {
	const s = JSON.stringify(spec);
	let h = 5381;
	for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
	return h.toString(36);
}

/** The brief a builder gets: the spec as the contract, the truth cases as its own test. */
export function labBrief(spec: LabSpec): string {
	const kit = [
		"THE CONTRACT (code checks it). The page calls `Lab.init({ id, params, simulate, state?, fallback })` once. `simulate(params, seed)` runs the model from a fresh start with `params` (missing ones take their defaults) and returns an array of checkpoint frames `{ stage, state, say?, changed? }`: `stage` one of the spec's named stages (or the last one), `state` a plain object with the model's state variables under exactly the names the spec uses. The truth table below is read from it, whatever the page looks like.",
		"THE FORM is yours: the spec's `form` says what the lesson designer intends; build the interaction that shows this mechanism best, and do not fall back on a Step/Back/Play/Reset stepper unless the mechanism is truly a sequence. Every number on screen comes from the same model that `simulate` runs. Whatever the learner does should change what they see and should call `Lab.emit` (kinds: action, gate, chip, toggle, slider, done) so the teacher knows. The spec's gates, toggles, sliders and chips are offered only when the form uses them.",
	].join("\n");
	const truth = spec.truth.map((c, i) => `${i + 1}. params ${JSON.stringify(c.params)} -> the state at the last frame with stage "${c.at}" has ${Object.entries(c.expect).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(", ")}`).join("\n");
	return [
		`LAB SPEC (JSON):\n${JSON.stringify(spec, null, 1)}`,
		kit,
		`THE TRUTH TABLE, worked by hand by the lesson's designer. Your simulation MUST give these. Check each with run_demo and a probe such as ${truthProbe(spec.truth[0]!)}, and fix the simulation (never the table) until all agree:\n${truth}`,
		`If something fails to load or cannot work, do not fake it: the fallback text is "${spec.fallback}".`,
	].join("\n\n");
}
