/**
 * The concept tree: themes hold topics, topics hold concepts. Built by the tree builder (worker G),
 * read by the zoomable concept view. `bridges` refer to concept ids.
 */
export type ConceptTreeLevel = "theme" | "topic" | "concept";

export interface ConceptContext {
	kind: "course" | "lecture" | "document" | "session";
	id: string;
	label: string;
	/** What the concept means here, in this context (one sentence). */
	gloss?: string;
}

export interface ConceptTreeNode {
	id: string;
	level: ConceptTreeLevel;
	/** What it means, in plain words; never a raw identifier. */
	label: string;
	summary: string;
	/** Its home: where navigation and layout put it. One parent only. */
	parent: string | null;
	/** Up to 2 more groups it also belongs to (polyhierarchy: SKOS broader, ISO 25964), by id. Not used for layout. */
	alsoIn?: string[];
	courses: string[];
	/** Where it comes up: its course, lectures, documents, sessions. */
	contexts?: ConceptContext[];
	/** How many concepts it holds (1 for a concept). */
	size: number;
	/** How well the learner holds it, 0..1. */
	can?: number;
}

/** kind-of and part-of are hierarchy; needs: b needs a first; contrast: looks alike but differs (out-of-order execution vs context switching); overlaps: shares much ground. */
export type ConceptBridgeType = "kind-of" | "part-of" | "needs" | "contrast" | "overlaps";

export interface ConceptBridge {
	a: string;
	b: string;
	/** Why the two connect, in one plain sentence. */
	how: string;
	/** "contrast" = easy to mix up; the most useful kind for learning. */
	type: ConceptBridgeType;
	/** Courses of a and b; the same course twice for a link across topics within one course. */
	courses: [string, string];
	evidence: "suggested" | "held" | "text";
}

export interface ConceptTree {
	nodes: ConceptTreeNode[];
	bridges: ConceptBridge[];
}
