/**
 * Every ledger row has a basis: how the app came to know it (docs/design/one-learner-model.md 4.1; the user, 7 Nov: keep what
 * they said apart from what they showed). One table maps a row's source to its basis; observe() stamps it on the line, and a row
 * written before the basis existed gets it from the same table when it is read. Pure, and imports nothing, so bkt.ts can use it.
 *
 *   basis        moves p  schedules memory  level it can give
 *   shown        yes      yes               solid or familiar
 *   self-graded  no       yes               familiar at most (the learner graded their own recall: a review card)
 *   outside      no       no                familiar (a StudyFlow pass, graded work of their own)
 *   said         no       no                claim (their own word: "I know this")
 *   met          no       no                none ("met before": a graph node, a session it came up in)
 */

export type Basis = "shown" | "self-graded" | "outside" | "said" | "met";
export const BASES: readonly Basis[] = ["shown", "self-graded", "outside", "said", "met"];

/** The one source-to-basis table. A new source must be added here (tests/learner-model-guard.test.ts fails otherwise). */
export const BASIS_OF_SOURCE: Readonly<Record<string, Basis>> = {
	quiz: "shown",
	teacher: "shown",
	probe: "shown",
	exam: "shown",
	practice: "shown",
	lab: "shown",
	step: "shown",
	bridge: "shown",
	card: "self-graded",
	studyflow: "outside",
	material: "outside",
	"self-report": "said",
	graph: "met",
	session: "met",
};

/** The basis of a source. Unknown sources are read as met: trust can only be given by the table, never by default. */
export const basisOf = (source: string): Basis => BASIS_OF_SOURCE[source] ?? "met";

const RANK: Record<Basis, number> = { shown: 0, "self-graded": 1, outside: 2, said: 3, met: 4 };

/** The basis observe() stamps: the source's, or a caller's explicit one when it trusts the row less (never more). */
export function stampBasis(source: string, explicit?: Basis): Basis {
	const own = basisOf(source);
	return explicit && RANK[explicit] > RANK[own] ? explicit : own;
}

/**
 * A row's basis: stamped, else inferred from its source. One legacy case: before 12 Nov the tutor's mind_note wrote its solid and
 * shaky lists as teacher rows (item "held:<name>:<at>"), a second copy of an answer already judged or a verdict on a concept the
 * learner never mentioned (the design's gap 3). Those rows are read as met: seen in a session, not judged.
 */
export function rowBasis(row: { source: string; basis?: Basis; item?: string }): Basis {
	if (row.basis) return row.basis;
	if (row.source === "teacher" && row.item?.startsWith("held:")) return "met";
	return basisOf(row.source);
}

/** The row is a judged answer: it moves p, counts toward mastery and repairs an issue. */
export const movesP = (row: { source: string; basis?: Basis; item?: string }): boolean => rowBasis(row) === "shown";
/** The row is a retrieval for the unit's memory: a judged answer or a self-graded review. */
export const schedulesMemory = (row: { source: string; basis?: Basis; item?: string }): boolean => { const b = rowBasis(row); return b === "shown" || b === "self-graded"; };
