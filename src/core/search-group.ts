/**
 * Search hits come one per section, so one slide can show up several times (its sections, or the same slide in
 * three copies of a deck). Fold them: one hit per document page (best first), and a hit whose passage is the same
 * text in the same course as an earlier one is counted on that one ("also in 2 other files"). Pure.
 */
export interface GroupableHit { doc: string; folder: string; section: string; page?: number; snippet: string; score: number }
export type Grouped<H> = H & { also: number };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 160);

export function groupHits<H extends GroupableHit>(hits: H[]): Grouped<H>[] {
	const byPage = new Map<string, H>();
	for (const h of hits) {
		const key = `${h.doc}#${h.page ?? h.section}`;
		const had = byPage.get(key);
		if (!had || h.score > had.score) byPage.set(key, h);
	}
	const out: Grouped<H>[] = [];
	const seen = new Map<string, Grouped<H>>();
	for (const h of [...byPage.values()].sort((a, b) => b.score - a.score)) {
		const key = `${h.folder}|${norm(h.snippet)}`;
		const first = seen.get(key);
		if (first) { first.also++; continue; }
		const g = { ...h, also: 0 };
		seen.set(key, g);
		out.push(g);
	}
	return out;
}
