/**
 * The concept map a practice session works from. The knowledge graph (propositions) is only filled by teaching
 * sessions, so a course's practice used to see "the map is empty" while the course's concepts sat in the concept
 * index. Pure: the caller hands over the index; the session context and the `problem` tool's target check both read it.
 */
import type { ConceptSummary } from "./contracts/chat.ts";

export interface PracticeConcept { name: string; state: ConceptSummary["state"] }

/** Most names the context lists (a course has a few hundred; the rest still resolve as targets). */
export const PRACTICE_CONCEPT_CAP = 300;

const ORDER: Record<ConceptSummary["state"], number> = { shaky: 0, learning: 1, solid: 2, planned: 3 };

/** The concepts of one course, studied ones first (shaky, learning, solid), then planned; each group alphabetical. */
export function folderConcepts(index: Iterable<Pick<ConceptSummary, "name" | "state" | "folders">>, folder: string): PracticeConcept[] {
	const out: PracticeConcept[] = [];
	for (const c of index) if (c.folders?.includes(folder)) out.push({ name: c.name, state: c.state });
	return out.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name));
}

/** The block of the practice session context; undefined when the course has no concepts. */
export function practiceConceptBlock(title: string, concepts: readonly PracticeConcept[], cap = PRACTICE_CONCEPT_CAP): string | undefined {
	if (concepts.length === 0) return undefined;
	const shown = concepts.slice(0, cap);
	return [
		`# The concept map of "${title}": ${concepts.length} concepts`,
		"This is the map for this session: it is not empty. Pose from these concepts and tag every problem with the one to three it exercises, by putting their names exactly as written in the `problem` tool's target. Do not call the map readers to look for it. Shaky and learning concepts first; planned ones are not studied yet.",
		...shown.map((c) => `- ${c.name} (${c.state})`),
		...(concepts.length > shown.length ? [`- ... and ${concepts.length - shown.length} more planned concepts of this course; any of their names is accepted as a target too.`] : []),
	].join("\n");
}

/** The concepts as nodes for the target check (id = name; the mastery ledger reads the name back). */
export const conceptNodes = (concepts: readonly PracticeConcept[]): { id: string; name: string }[] => concepts.map((c) => ({ id: c.name, name: c.name }));
