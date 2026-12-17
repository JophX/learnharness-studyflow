/**
 * The lab trace (docs/LESSON_ARCHITECTURE.md 5.5): what the learner did in the lab, as at most 3 short lines for the step
 * card ("In the lab: ..."). Pure. Every press is in it, so the teacher sees it on its next turn; nothing here starts a turn.
 * Also the grading of a gate answer, when the spec's hand-worked case at that stage settles it.
 */
import type { LabEvent } from "./lab-kit/kit.ts";
import type { LabSpec } from "./contracts/runbook.ts";

const str = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 60);

/** The trace of one lab's events, in time order (the newest lab's, unless `lab` is given). Empty when there were none. */
export function labTrace(events: readonly LabEvent[], opts: { lab?: string } = {}): string[] {
	const evs = events.filter((e) => e.kind !== "say").slice().sort((a, b) => a.t - b.t);
	if (!evs.length) return [];
	const lab = opts.lab ?? evs[evs.length - 1]!.lab;
	const mine = evs.filter((e) => e.lab === lab);
	if (!mine.length) return [];
	const count = (k: string) => mine.filter((e) => e.kind === k).length;
	const lastStep = [...mine].reverse().find((e) => typeof e.i === "number" && ["step", "back", "done"].includes(e.kind))?.i;
	const line1 = [
		`opened ${lab}`,
		count("step") || count("back") ? `stepped ${count("step")} forward and ${count("back")} back${lastStep !== undefined ? `, now at step ${lastStep}` : ""}` : "",
		count("reset") ? `reset ${count("reset")}x` : "",
		count("play") ? "played it" : "",
		count("done") ? "reached the end" : "",
	].filter(Boolean).join(", ");

	const sliders = new Map<string, unknown>();
	for (const e of mine) if (e.kind === "slider") sliders.set(str(e.id), e.value);
	const toggles = new Map<string, unknown>();
	for (const e of mine) if (e.kind === "toggle") toggles.set(str(e.id), e.on);
	const chips = [...new Set(mine.filter((e) => e.kind === "chip").map((e) => str(e.id)))];
	const acts = mine.filter((e) => e.kind === "action").slice(-3).map((e) => `${str(e.what)}${e.value !== undefined ? ` (${str(e.value)})` : ""}`);
	const line2 = [
		sliders.size ? `sliders: ${[...sliders].slice(0, 4).map(([k, v]) => `${k}=${str(v)}`).join(", ")}` : "",
		toggles.size ? `toggles: ${[...toggles].slice(0, 4).map(([k, v]) => `${k} ${v ? "on" : "off"}`).join(", ")}` : "",
		chips.length ? `scenarios: ${chips.slice(0, 3).join(", ")}` : "",
		acts.length ? `did: ${acts.join("; ")}` : "",
	].filter(Boolean).join("; ");

	const gates = mine.filter((e) => e.kind === "gate").slice(-3).map((e) => `${str(e.gate)} = "${str(e.value)}"`);
	const line3 = gates.length ? `predictions: ${gates.join("; ")}` : "";
	return [line1, line2, line3].filter(Boolean).slice(0, 3);
}

/** true/false when the spec's hand-worked case at the gate's stage has exactly one value to compare, else null (unknown, never guessed). */
export function gradeGate(spec: LabSpec | undefined, gateId: string, value: string): boolean | null {
	const gate = spec?.gates?.find((g) => g.id === gateId);
	if (!spec || !gate) return null;
	const cases = spec.truth.filter((t) => t.at === gate.atStage);
	const entries = cases.length === 1 ? Object.values(cases[0]!.expect) : [];
	if (entries.length !== 1) return null;
	const want = entries[0];
	if (gate.answer.kind === "number") {
		const got = Number(value), w = Number(want);
		return Number.isFinite(got) && Number.isFinite(w) ? Math.abs(got - w) <= (gate.answer.tolerance ?? 0) : null;
	}
	if (gate.answer.kind === "choice" && typeof want === "string") return want.trim().toLowerCase() === value.trim().toLowerCase();
	return null;
}
