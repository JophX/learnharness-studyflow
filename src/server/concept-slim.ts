import type { ConceptSummary } from "../core/contracts/chat.ts";
import { rankInput, verifiedNeed } from "../core/know-check.ts";
import { courseBridges, todayBridges, type TodayBridge } from "../core/link-trust.ts";

/** The few fields Today reads of a concept: name, state, courses, aliases. */
export interface TodayConcept { name: string; state: ConceptSummary["state"]; folders?: string[]; aliases?: string[] }

/** Today's concepts and its bridges, computed here so the page gets kilobytes, not the 2.8 MB concept list. */
export function todayConcepts(all: readonly ConceptSummary[], titleOf: (folder: string) => string): { concepts: TodayConcept[]; bridges: TodayBridge[] } {
	return {
		concepts: all.map((c) => ({ name: c.name, state: c.state, ...(c.folders ? { folders: c.folders } : {}), ...(c.aliases ? { aliases: c.aliases } : {}) })),
		bridges: todayBridges(all, titleOf),
	};
}

/** A course page's concept: what it renders and ranks by. `rank` is rankInput computed here, so the documents (most of the bytes) stay on the server. */
export type FolderConcept = Omit<ConceptSummary, "docs"> & { rank: { docs: number; titled: boolean; defined: boolean; weight?: number } };
export interface FolderBridgeView { title: string; pairs: string[]; names: Record<string, string> }
/**
 * A course's concepts as its page reads them (the full list is 2.8 MB): no documents (their ranking input is precomputed), snippets, session lists or link
 * explanations. A link is kept in full only where the page reads it: verified "needs" links inside the course (the ordering) and every link of a concept a
 * lesson names (the lesson's "connections"); other links are dropped.
 */
export function folderConcepts(all: readonly ConceptSummary[], slug: string, titleOf: (folder: string) => string, lessonConcepts: ReadonlySet<string> = new Set()): { concepts: FolderConcept[]; bridges: FolderBridgeView[] } {
	const mine = all.filter((c) => (c.folders ?? []).includes(slug));
	const names = new Set(mine.map((c) => c.name));
	const concepts = mine.map((c): FolderConcept => {
		const { docs: _docs, ...rest } = c;
		const r = rankInput(c, slug);
		const links = lessonConcepts.has(c.name) ? c.links : c.links.filter((l) => verifiedNeed(l) && names.has(l.other));
		return {
			...rest,
			sessions: [], notes: [],
			links: links.map((l) => ({ other: l.other, how: "", ...(l.role ? { role: l.role } : {}), ...(l.source ? { source: l.source } : {}), ...(l.evidence ? { evidence: l.evidence } : {}) })),
			rank: { docs: r.docs ?? 0, titled: Boolean(r.titled), defined: Boolean(r.defined), ...(r.weight !== undefined ? { weight: r.weight } : {}) },
		};
	});
	const bridges = courseBridges(all, slug, titleOf).map((b) => ({ title: b.title, pairs: b.pairs, names: Object.fromEntries(b.names) }));
	return { concepts, bridges };
}
