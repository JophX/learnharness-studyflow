/**
 * What the learner's knowledge graph shows (8 Nov 2026, the user): "if we keep having topics about reinforcement
 * learning and AI, then it should become something that starts to appear on my knowledge graph", but not "all these
 * random small things". Everything stays stored and known to the assistant (conceptMap is unfiltered); only the
 * Concepts page and map leave out a topic that came up once in passing. A concept shows once it has substance (a
 * course lesson, a document, a review card, a link, a real verdict or a claim) or has come up in two or more sessions.
 * Pure and browser-safe.
 */
import type { ConceptSummary } from "./contracts.ts";

export function onGraph(c: Pick<ConceptSummary, "lessons" | "sessions" | "notes" | "links" | "docs" | "review" | "state">): boolean {
	if (c.lessons.length > 0 || (c.docs?.length ?? 0) > 0 || c.review || c.links.length > 0) return true;
	if (c.state === "solid" || c.state === "shaky") return true;
	if (c.notes.some((n) => n.held || n.kind === "known")) return true;
	return new Set(c.sessions.map((s) => s.id)).size >= 2;
}
