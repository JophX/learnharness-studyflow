/**
 * Concept-name search shared by the map and the graph view: a concept is found by its name or by any of its aliases
 * ("TLB" finds "translation lookaside buffer"), and the hit says which alias matched.
 */
export interface NameHit { at: number; via?: string }

/** `names` are the concept's display name(s) first, then its aliases. Primary names win over aliases; earlier match wins. */
export function matchConceptNames(query: string, names: readonly string[], aliases: readonly string[]): NameHit | null {
	const s = query.trim().toLowerCase();
	if (!s) return null;
	let best: NameHit | null = null;
	for (const n of names) { const at = n.toLowerCase().indexOf(s); if (at >= 0 && (!best || at < best.at)) best = { at }; }
	if (best) return best;
	for (const a of aliases) { const at = a.toLowerCase().indexOf(s); if (at >= 0 && (!best || at < best.at)) best = { at, via: a }; }
	return best;
}
