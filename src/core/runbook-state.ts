/** RunbookState transitions (docs/LESSON_ARCHITECTURE.md 4.3, runbook_patch). Pure: a lesson edits its own state, never the cached runbook. */
import type { Runbook, RunbookState } from "./contracts/runbook.ts";

export type RunbookPatch = { action: "skip" | "detour" | "back" | "done"; step: string; note?: string };

/** The step after `from` that is neither done nor skipped; undefined when none remains. */
function nextOpen(rb: Runbook, state: RunbookState, from: string): string | undefined {
	// Order: the prepared steps, then the steps stage 1 only named.
	const ids = [...rb.steps.map((s) => s.id), ...(rb.outline ?? []).map((o) => o.id)];
	return ids.slice(ids.indexOf(from) + 1).find((id) => !state.done.includes(id) && !state.skipped.includes(id));
}

/** The new state, or a problem in words. */
export function applyRunbookPatch(rb: Runbook, state: RunbookState, patch: RunbookPatch, now: Date = new Date()): { ok: true; state: RunbookState } | { ok: false; error: string } {
	const known = [...rb.steps.map((s) => s.id), ...(rb.outline ?? []).map((o) => o.id)];
	if (!known.includes(patch.step)) return { ok: false, error: `Unknown step "${patch.step}". Steps: ${known.join(", ")}.` };
	const at = now.toISOString();
	const next: RunbookState = { ...state, done: [...state.done], skipped: [...state.skipped], detours: [...state.detours], branches: [...state.branches], levels: { ...state.levels } };
	if (patch.action === "detour") {
		if (!patch.note?.trim()) return { ok: false, error: "A detour needs a note: what the learner needed that the plan did not list." };
		next.detours.push({ step: patch.step, note: patch.note.trim(), at });
		return { ok: true, state: next };
	}
	if (patch.action === "back") {
		next.done = next.done.filter((id) => id !== patch.step);
		next.skipped = next.skipped.filter((id) => id !== patch.step);
		next.at = patch.step;
		next.stepStartedAt = at;
		return { ok: true, state: next };
	}
	const list = patch.action === "done" ? next.done : next.skipped;
	if (!list.includes(patch.step)) list.push(patch.step);
	if (patch.action === "done") next.skipped = next.skipped.filter((id) => id !== patch.step);
	else next.done = next.done.filter((id) => id !== patch.step);
	if (next.at === patch.step) {
		const following = nextOpen(rb, next, patch.step);
		if (following) { next.at = following; next.stepStartedAt = at; }
	}
	return { ok: true, state: next };
}
