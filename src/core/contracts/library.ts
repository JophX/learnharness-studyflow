/**
 * The study library (store/library.ts) and the typed concept links that tie
 * documents, courses and sessions together (store/concepts.ts).
 */

export type DocKind = "pdf" | "pptx" | "docx" | "md" | "txt" | "html" | "note";

/** One readable piece of a document: a PDF page, a slide, a heading section, a note. */
export interface DocSection {
	id: string;
	title: string;
	page?: number;
	text: string;
	/** A PDF page that is only an image (a scan): no text until it is transcribed ("Read scanned pages"). */
	scanned?: boolean;
}

export interface LibraryDoc {
	id: string;
	/** The folder (course) slug it belongs to. */
	folder: string;
	title: string;
	kind: DocKind;
	/** The stored original's extension (absent for notes). */
	ext?: string;
	fileName?: string;
	lang: "en" | "sv";
	sections: number;
	words: number;
	addedAt: string;
	updatedAt: string;
	/** Something the learner should know about the import (scanned pages). */
	notice?: string;
	/** When Claude last deepened this document's concepts. */
	deepenedAt?: string;
	/** What it is for in the course (old exam, lecture slides ...), and who said so; absent while unsure. */
	role?: "course_pm" | "lecture_notes" | "lecture_slides" | "exercise" | "formula_sheet" | "old_exam" | "exam_solutions" | "assignment_instructions" | "reading" | "web_page" | "other" | "own_work" | "feedback" | "course_code";
	roleBy?: "name" | "content" | "model" | "you";
	/** True while no heuristic settled the role for sure, so the model looks (a name can say "assignment" but not whose). Stays true when only a model guessed. */
	roleUnsure?: boolean;
	/** Why the role is what it is, in one sentence (the rule that fired, or the model's own reason); shown beside the role. */
	roleReason?: string;
	/** The role list (ROLE_SET in core/doc-role.ts) the model last looked at this document with; a newer list sorts it again. */
	roleAsked?: number;
	/** Their own work or feedback on it, as graded: the outcome and the words that say so (quoted from the text). */
	graded?: { outcome: "passed" | "partly" | "failed" | "unknown"; quote?: string };
	/** sha256 of the original upload: what "already held" compares. */
	hash?: string;
	/** crc32 (hex) and byte size of the original, "crc:size": how a zip's entries are compared without unpacking them. */
	crc?: string;
	/** Not material (empty, a placeholder, build output, a second copy): kept and listed, left out of everything else. The plain reason. */
	setAside?: string;
	/** The learner chose to use a file that was set aside: it is never set aside again. */
	keep?: boolean;
}

export type ConceptLinkType = "prerequisite" | "same-as" | "contrast" | "application" | "part-of" | "related";
export type ConceptLinkSource = "text" | "claude" | "you" | "teacher";
/** "statistical": inferred from where two concepts come up. "suggested": proposed by a model across courses, not yet confirmed by the learner's own answers. */
export type LinkEvidence = "statistical" | "suggested";

/**
 * A link seen from one concept. `role` reads from this concept outward:
 * needs (other comes first), leads-to (this comes first), used-for, uses,
 * part-of, has-part, same-as, contrast, related.
 */
export type ConceptRole = "needs" | "leads-to" | "used-for" | "uses" | "part-of" | "has-part" | "same-as" | "contrast" | "related";

export interface ConceptLinkView {
	other: string;
	how: string;
	type?: ConceptLinkType;
	role?: ConceptRole;
	source?: ConceptLinkSource;
	strength?: number;
	/** "statistical": the extractor inferred it from where the two come up; nobody stated it. */
	evidence?: LinkEvidence;
}

/** A place a concept occurs in a document. */
export interface ConceptDocRef {
	doc: string;
	docTitle: string;
	folder: string;
	folderTitle: string;
	section: string;
	sectionTitle: string;
	page?: number;
	snippet: string;
	count: number;
	defines: boolean;
}

/** One concept's review card, scheduled by FSRS (store/review.ts). */
export interface ConceptReview {
	due: string;
	reps: number;
	lapses: number;
	lastReview?: string;
	lastGrade?: 1 | 2 | 3 | 4;
	/** Estimated chance of recalling it now, 0..1. */
	recall?: number;
}

export const LINK_ROLE_LABEL: Record<ConceptRole, string> = {
	needs: "Needs first",
	"leads-to": "Leads to",
	"used-for": "Used for",
	uses: "Uses",
	"part-of": "Part of",
	"has-part": "Made of",
	"same-as": "Same idea elsewhere",
	contrast: "Contrast with",
	related: "Comes up with",
};

/**
 * The heading a link is shown under. A "needs" the extractor only inferred from co-occurrence is
 * right about 62% of the time on the hand-labelled semester (35 of 56), so it says what was seen,
 * "often used with", not "needs first".
 */
export function linkHeading(l: { role?: ConceptRole; evidence?: LinkEvidence }): string {
	const role = l.role ?? "related";
	if (l.evidence === "statistical" && role === "needs") return "Often used with";
	if (l.evidence === "statistical" && role === "leads-to") return "Often used in";
	return LINK_ROLE_LABEL[role];
}

/**
 * Held for planning (what to study next, what a path folds away): solid, or last recalled Good or Easy
 * and not failed since. Solid itself needs FSRS to expect three weeks (store/review.ts); a fresh Good
 * is "learning", but suggesting it again tomorrow would ignore that you just recalled it.
 */
export function holds(c: { state: "solid" | "learning" | "shaky" | "planned"; review?: { lastGrade?: number } }): boolean {
	return c.state === "solid" || (c.state === "learning" && (c.review?.lastGrade ?? 0) >= 3);
}

/** The role a typed link plays from `self`'s side. */
export function roleFor(type: ConceptLinkType | undefined, selfIsA: boolean): ConceptRole {
	switch (type) {
		case "prerequisite": return selfIsA ? "leads-to" : "needs";
		case "application": return selfIsA ? "used-for" : "uses";
		case "part-of": return selfIsA ? "part-of" : "has-part";
		case "same-as": return "same-as";
		case "contrast": return "contrast";
		default: return "related";
	}
}
