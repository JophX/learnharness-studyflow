/**
 * The trust ladder (user, 12 Nov): everything the app holds about the learner, ranked by how far to trust it, as the prior of
 * the course check and the evidence of the course plan. Pure; the gathering is the learner model (server/learner-model.ts ladder()).
 *
 *   1 SOLID    shown in this app (judged answers, mastered skills, finished checks): taken as known, never asked.
 *   2 FAMILIAR shown outside it (a StudyFlow pass), or only partly shown here, or a graph proposition: a prior, one light question.
 *   3 CLAIM    only their words (notes, memory): not trusted; probed only when this course needs it.
 *   4 unknown  everything else: probed.
 *
 * Items reach this course's units two ways: in code, when an item's id or name is a unit's id or name; and by the prober's
 * judgement (`related` in probe_next), which code validates against the list. Nothing is mapped by hand between courses.
 */
import { phraseKey } from "./study-text.ts";

export type LadderLevel = 1 | 2 | 3;
/** What a source reports before the ladder numbers it. `keys`: the ids and names the item is known by, for the code connection. */
export interface RawItem {
	level: LadderLevel; text: string; from: string; keys?: string[]; course?: string;
	/** 0-1, level 2 only: how strong the outside proof is (a passed hand-in 1, passed with remarks or ungraded 0.6). Absent: 1. */
	weight?: number;
}
export interface LadderItem extends RawItem {
	id: string; unitIds: string[];
	/** Units it reaches only in part (a part-of link, an older name of the course that is one part of the unit's): a prior of
	 *  familiar at most, never solid. */
	inPart?: string[];
}
export interface LadderUnit { id: string; name: string }
/** A unit's prior from the ladder. `by`: the code connected it, or the prober related it (kept across calls). */
export interface UnitPrior { level: 1 | 2; from: string; by: "code" | "model"; /** As RawItem.weight. */ weight?: number }

/** The belief a prior gives a unit before any answer: solid is held (never asked), familiar is high but still one question. */
export const PRIOR_BELIEF: Record<1 | 2, number> = { 1: 0.9, 2: 0.7 };
/** A familiar prior is weighted by its proof: a passed hand-in 0.7, one passed with remarks or not graded nearer 0.6. */
export const priorBelief = (p: Pick<UnitPrior, "level" | "weight">): number => (p.level === 1 ? PRIOR_BELIEF[1] : 0.5 + (PRIOR_BELIEF[2] - 0.5) * Math.max(0, Math.min(1, p.weight ?? 1)));

const norm = (s: string): string => phraseKey(s, "en");
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** Numbers the items (L1-1, L1-2, L2-1, ...: stable for the same list), removes repeats, and connects them to the units by id or name. */
export function labelLadder(raw: readonly RawItem[], units: readonly LadderUnit[]): LadderItem[] {
	const byKey = new Map<string, string>();
	for (const u of units) for (const k of [u.id, u.name]) { const n = norm(k); if (n && !byKey.has(n)) byKey.set(n, u.id); }
	const seen = new Map<string, RawItem>();
	for (const r of raw) {
		const key = `${norm(r.keys?.[1] ?? r.keys?.[0] ?? r.text)}|${r.course ?? ""}`;
		const prev = seen.get(key);
		if (!prev || r.level < prev.level) seen.set(key, r);
	}
	const count: Record<number, number> = { 1: 0, 2: 0, 3: 0 };
	return [...seen.values()].sort((a, b) => a.level - b.level || a.text.localeCompare(b.text)).map((r) => {
		const ids = new Set<string>();
		for (const k of r.keys ?? []) { const id = byKey.get(norm(k)); if (id) ids.add(id); }
		return { ...r, id: `L${r.level}-${++count[r.level]!}`, unitIds: [...ids] };
	});
}

/** The priors the code derives: the level 1 and 2 items that are a unit's own id or name, and familiar at most where an item reaches a unit only in part. The lowest level wins. */
export function codePriors(items: readonly LadderItem[]): Record<string, UnitPrior> {
	const out: Record<string, UnitPrior> = {};
	for (const it of items) {
		const level0 = it.level;
		if (level0 === 3) continue;
		const reach = [...it.unitIds.map((u) => [u, level0] as const), ...(it.inPart ?? []).filter((u) => !it.unitIds.includes(u)).map((u) => [u, 2 as 1 | 2] as const)];
		for (const [u, level] of reach) if (!out[u] || level < out[u]!.level || (level === out[u]!.level && (it.weight ?? 1) > (out[u]!.weight ?? 1))) out[u] = { level, from: it.from, by: "code", ...(it.weight !== undefined ? { weight: it.weight } : {}) };
	}
	return out;
}

/** The prober's judgement, validated: the unit must be one of the course's, the item one of the list at level 1 or 2 (a claim never seeds a prior). */
export function modelPriors(items: readonly LadderItem[], related: readonly { unit: string; item: string }[], resolve: (unit: string) => string | undefined): { priors: Record<string, UnitPrior>; refused: string[] } {
	const priors: Record<string, UnitPrior> = {};
	const refused: string[] = [];
	for (const r of related) {
		const it = items.find((x) => x.id.toLowerCase() === r.item.trim().toLowerCase());
		const unit = resolve(r.unit);
		if (!it) { refused.push(`${r.item}: no such item in the list`); continue; }
		if (it.level === 3) { refused.push(`${r.item}: a claim, not shown, so it cannot stand for a unit`); continue; }
		if (!unit) { refused.push(`${r.unit}: not a unit of this course`); continue; }
		if (!priors[unit] || it.level < priors[unit]!.level) priors[unit] = { level: it.level, from: it.from, by: "model", ...(it.weight !== undefined ? { weight: it.weight } : {}) };
	}
	return { priors, refused };
}

/** Several sets of priors together; the lower level wins. */
export function mergePriors(...sets: readonly (Record<string, UnitPrior> | undefined)[]): Record<string, UnitPrior> {
	const out: Record<string, UnitPrior> = {};
	for (const s of sets) for (const [u, p] of Object.entries(s ?? {})) if (!Object.hasOwn(out, u) || p.level < out[u]!.level) out[u] = p;
	return out;
}

/** The starting belief per unit the priors give (read as `known` by the replay). */
export function priorBeliefs(priors: Record<string, UnitPrior> | undefined): Record<string, number> {
	return Object.fromEntries(Object.entries(priors ?? {}).map(([u, p]) => [u, priorBelief(p)]));
}

/** A brief line for the prober: which units are already solid or familiar, and from where. */
export function priorsLine(priors: Record<string, UnitPrior> | undefined, nameOf: (id: string) => string): string {
	const rows = Object.entries(priors ?? {});
	if (!rows.length) return "";
	const part = (lvl: 1 | 2) => {
		const xs = rows.filter(([, p]) => p.level === lvl).map(([u, p]) => `${nameOf(u)} (${clip(p.from, 60)})`);
		return xs.length ? `${lvl === 1 ? "already solid, do not ask" : "familiar, one light question at most"}: ${xs.join("; ")}` : "";
	};
	return [part(1), part(2)].filter(Boolean).join(". ") + ".";
}

const MAX = { 1: 30, 2: 30, 3: 12 } as const;

/** The block for the prober and the planner. Empty when the app holds nothing at all. */
export function ladderBlock(items: readonly LadderItem[], units: readonly LadderUnit[], priors?: Record<string, UnitPrior>): string {
	if (!items.length) return "";
	const nameOf = new Map(units.map((u) => [u.id, u.name]));
	const lines = (lvl: 1 | 2 | 3) => {
		const xs = items.filter((i) => i.level === lvl);
		return [...xs.slice(0, MAX[lvl]).map((i) => `- [${i.id}] ${clip(i.text, 190)}${i.course ? ` (${i.course})` : ""} <- ${i.from}${i.unitIds.length ? ` => this course: ${i.unitIds.map((u) => nameOf.get(u) ?? u).join("; ")}` : ""}${i.inPart?.length ? ` => this course, in part (familiar at most): ${i.inPart.map((u) => nameOf.get(u) ?? u).join("; ")}` : ""}`), ...(xs.length > MAX[lvl] ? [`- and ${xs.length - MAX[lvl]} more`] : [])];
	};
	const part = (title: string, rule: string, lvl: 1 | 2 | 3) => { const l = lines(lvl); return l.length ? [`### ${title}`, rule, ...l] : []; };
	return [
		"## What the app already knows about this learner, ranked by trust (read from every course, check, lesson, StudyFlow, their knowledge graph and notes)",
		"Level 4, unknown, is everything not listed. Use this list as your prior: it decides what is worth asking.",
		...part("Level 1: SOLID (shown in this app: judged answers, mastered skills, finished checks)", "Taken as known. Never ask a unit it covers; if a question would, say \"I already know X from Y\" instead.", 1),
		...part("Level 2: FAMILIAR (shown outside this app, e.g. a StudyFlow pass, partly shown here, or in their knowledge graph)", "A prior, not proof: at most one light, high question on a unit it covers, never a ladder walk from the bottom.", 2),
		...part("Level 3: CLAIMS (only their own words)", "Not trusted. Probe one only when this course rests on it. Never a prior.", 3),
		...(units.length ? ["### This course's units (id: name)", units.map((u) => `${u.id}: ${u.name}`).join("; "), "Relate the list to the units yourself: when a level 1 or 2 item clearly IS or fully includes a unit's idea, send it in probe_next `related` ({unit, item}) and the check takes it as that level. Items marked \"=> this course\" were connected by code already. Relate only what the item truly covers: a related name or a shared word is not enough."] : []),
		...(priors && Object.keys(priors).length ? ["### Already in effect for this course", priorsLine(priors, (u) => nameOf.get(u) ?? u)] : []),
	].join("\n");
}
