/**
 * What the map's side panel lists for the chosen concept: every concept it needs and every concept it opens, each ONCE,
 * the direct ones first and the ones further along in their own group, studied ones first, not-yet-studied after (as the approved prototype). A loop in the notes
 * (A needs B needs A) is not a list of its own: the concepts in it are named in one plain note.
 */
import type { Lit } from "@/src/core/concept-map";

export interface ChainGroup { direct: string[]; further: string[] }
export interface ChainLists { needs: ChainGroup; opens: ChainGroup; loop: string[] }

export function chainLists(lit: Lit, selfId: string, stateOf: (id: string) => string | undefined, loops: readonly (readonly string[])[] = []): ChainLists {
	// The loop the chosen concept is part of: its other members are not "needed first" or "opened", they are learned together with it.
	const together = new Set((loops.find((g) => g.includes(selfId)) ?? []).filter((id) => id !== selfId));
	const rank = (id: string) => (stateOf(id) ?? "planned") === "planned" ? 1 : 0;
	const group = (ids: Iterable<string>, depth: Map<string, number>): ChainGroup => {
		const list = [...ids].filter((id) => !together.has(id) && id !== selfId);
		const d = (id: string) => depth.get(id) ?? 1;
		const sorted = list.sort((p, q) => rank(p) - rank(q) || d(p) - d(q) || p.localeCompare(q));
		return { direct: sorted.filter((id) => d(id) === 1), further: sorted.filter((id) => d(id) > 1) };
	};
	const needs = group(lit.needs, lit.needsDepth);
	// A concept can sit on both sides only through a loop; it is listed once, under what must come first.
	const opens = group([...lit.opens].filter((id) => !lit.needs.has(id)), lit.opensDepth);
	return { needs, opens, loop: [...together] };
}
