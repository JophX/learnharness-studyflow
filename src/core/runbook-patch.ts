/**
 * Repair, not rewrite (10 Nov: a planner sent back for three small problems rewrote its whole 11.6k-token plan, twice, and ran out
 * of attempts). A patch is a list of { path, value }: `path` addresses a field of the submitted runbook ("steps.s2.poor",
 * "steps[1].check.items[2].options", "opening.say"; an array element is reached by its index or by its id), `value` replaces it, and a
 * missing `value` removes the field. Pure: the submitted object is never changed, a patched copy comes back.
 */
export interface RunbookPatch { path: string; value?: unknown }

/** At most this many patches in one call; more than that is a rewrite and says so. */
export const MAX_PATCHES = 25;
const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** "steps[1].check.items[2]" -> ["steps", "1", "check", "items", "2"]. */
export function patchPathTokens(path: string): string[] {
	return path.replace(/\[(\d+)\]/g, ".$1").split(".").map((t) => t.trim()).filter(Boolean);
}

/** The key an array element is addressed by: its index, or its id (steps, drills, labs). */
function slot(arr: unknown[], token: string): number {
	if (/^\d+$/.test(token)) return Number(token);
	return arr.findIndex((e) => isObj(e) && e.id === token);
}

export function applyRunbookPatches(runbook: unknown, patches: readonly RunbookPatch[]): { ok: true; runbook: Record<string, unknown> } | { ok: false; error: string } {
	if (!isObj(runbook)) return { ok: false, error: "There is no runbook to patch." };
	if (!patches.length) return { ok: false, error: "No patches given." };
	if (patches.length > MAX_PATCHES) return { ok: false, error: `${patches.length} patches is a rewrite; send at most ${MAX_PATCHES}, each for one flagged field.` };
	const copy = structuredClone(runbook);
	for (const p of patches) {
		const tokens = patchPathTokens(String(p.path ?? ""));
		if (!tokens.length || tokens.some((t) => BLOCKED.has(t))) return { ok: false, error: `The patch path "${p.path}" is not a path into the runbook.` };
		let cur: unknown = copy;
		for (let i = 0; i < tokens.length - 1; i++) {
			const t = tokens[i]!;
			const next: unknown = Array.isArray(cur) ? cur[slot(cur, t)] : isObj(cur) ? cur[t] : undefined;
			if (next === undefined || next === null || typeof next !== "object") return { ok: false, error: `The patch path "${p.path}" does not exist in the runbook (nothing at "${tokens.slice(0, i + 1).join(".")}"). Nothing was changed.` };
			cur = next;
		}
		const last = tokens[tokens.length - 1]!;
		if (Array.isArray(cur)) {
			const at = slot(cur, last);
			if (at < 0 || at > cur.length) return { ok: false, error: `The patch path "${p.path}" does not exist in the runbook (no element "${last}"). Nothing was changed.` };
			if (p.value === undefined) cur.splice(at, 1);
			else cur[at] = p.value;
		} else if (isObj(cur)) {
			if (p.value === undefined) delete cur[last];
			else cur[last] = p.value;
		} else return { ok: false, error: `The patch path "${p.path}" does not exist in the runbook. Nothing was changed.` };
	}
	return { ok: true, runbook: copy };
}
