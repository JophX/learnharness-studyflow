/**
 * Probe-phase contracts (the probe→teach split, docs/archive/probe-teach-split.md).
 *
 * The prober concludes its phase with `probe_done` — a server-side tool
 * whose INPUT is the learner assessment (authored by the model, streamed to
 * the learner live, durable in the transcript by the tool result itself).
 * The first `probe_done` in the transcript is the probe→planning seam: the
 * teacher agent is constructed from that point on, and the tool's execute
 * queues the handoff steer through the wake pipeline so the teacher starts
 * immediately after the prober's turn ends (auto-wake, user-decided).
 *
 * Assessment shape (v1 — refine later): the probe was a binary search per
 * dependency strand; the assessment formalizes exactly that. A list of the
 * strands the lesson will depend on, each with a free-form read of where
 * the learner's edge sits.
 */

import { Type, type Static } from "typebox";

/** One dependency strand the planned lesson will rest on. */
export interface ProbeStrand {
	/** Name/description of the strand (e.g. "the derivative as a limit"). */
	strand: string;
	/** Free-form: where the learner's edge sits on this strand — floor,
	 *  ceiling, misconceptions found, what to build from. */
	assessment: string;
	/** The learner's own words from an answer, showing where they stand. */
	evidence?: string;
	/** Underneath the field itself: mathematics, programming, experience. */
	foundation?: boolean;
}

/** One thing the learner named, or that the target depends on: tested (a strand) or waived (their words). */
export interface ProbeCoverage {
	/** The prerequisite, experience or foundation (e.g. "linear algebra"). */
	item: string;
	/** "learner": they named it themselves. "target": the stated target depends on it. */
	source: "learner" | "target";
	/** Their exact words naming it (required when source is "learner"). */
	quote?: string;
	/** The strand above that tests it. */
	strand?: string;
	/** Instead of a strand: their exact words saying to skip it. */
	waiver?: string;
}

/** The prober's read of the learner, carried by probe_done. */
export interface ProbeAssessment {
	coverage?: ProbeCoverage[];
	target?: ProbeTarget;
	strands: ProbeStrand[];
	/** Optional overall synthesis: the learner's apparent goal and edge. */
	summary?: string;
}

/** probe_done tool input (the assessment the prober authors). */
export interface ProbeTarget {
	format: "quick" | "lesson" | "course";
	depth: "idea" | "use" | "math" | "build";
	words: string;
}

export interface ProbeDoneInput {
	assessment: ProbeAssessment;
}

// The TypeBox schema of that input — SINGLE SOURCE OF TRUTH, lived by the
// tool (src/agent/tools/probe.ts) and by the UI parse seam (src/core/tool-parts.ts):
// the boundary validation and the consumer parse run literally the same
// schema, so "schema-valid at the boundary" ⇔ "parseable by a consumer" is
// structural, not a convention. (Live crash 2026-09-12: the model sent
// `assessment` as a STRING; the card cast it and died on `.strands.map`.)
export const probeDoneInputSchema = Type.Object({
	assessment: Type.Object(
		{
			strands: Type.Array(
				Type.Object({
					strand: Type.String({
						description:
							"The dependency strand (e.g. 'the derivative as a limit') — a name the plan can hang a node on.",
					}),
					assessment: Type.String({
						description:
							"Where his edge sits on this strand: the floor (what he reliably gets right), the ceiling (where it runs out), " +
							"misconceptions found, and what the lesson should build from.",
					}),
					evidence: Type.Optional(Type.String({
						description: "A short exact quote of the learner's own words from an answer on this strand. Refused if they never said it, so a strand you did not ask about cannot be listed.",
					})),
					foundation: Type.Optional(Type.Boolean({
						description: "True when this sits underneath the field itself: mathematics, programming, or experience the explanations lean on.",
					})),
				}),
				{ minItems: 1, description: "Every strand the planned lesson will depend on, each with your read of his edge on it." },
			),
			coverage: Type.Optional(Type.Array(
				Type.Object({
					item: Type.String({ description: "A prerequisite, experience or foundation: something they named, or that their target depends on." }),
					source: Type.Union([Type.Literal("learner"), Type.Literal("target")], { description: "'learner' if they named it themselves, 'target' if the target depends on it." }),
					quote: Type.Optional(Type.String({ description: "Their exact words naming it. Required when source is 'learner'." })),
					strand: Type.Optional(Type.String({ description: "The name of the strand that tested it." })),
					waiver: Type.Optional(Type.String({ description: "Instead of a strand: their exact words saying to skip it. Never your own judgment." })),
				}),
				{ description: "Everything the learner named (prerequisites, experience, background) and every foundation their target depends on. Each is either tested by a strand or waived in their own words. Required; [] only if they named nothing and the target needs no foundations." },
			)),
			target: Type.Optional(
				Type.Object({
					format: Type.Union([Type.Literal("quick"), Type.Literal("lesson"), Type.Literal("course")], {
						description: "What the learner asked for: a short explanation, one full lesson, or a course.",
					}),
					depth: Type.Union([Type.Literal("idea"), Type.Literal("use"), Type.Literal("math"), Type.Literal("build")], {
						description: "How far they want to go: what it is, use it, derive the mathematics, or build it from scratch at research level.",
					}),
					words: Type.String({ description: "Their goal in their own words." }),
				}, { description: "Where the learner wants to end up, as they said it. Required." }),
			),
			summary: Type.Optional(
				Type.String({
					description: "Optional overall synthesis: his apparent goal and where the teaching should enter.",
				}),
			),
		},
		{ description: "The learner assessment — the probe's distilled output." },
	),
});

/** Schema ↔ interface lock (the old `satisfies z.ZodType` guarantee): the
 *  declaration and ProbeDoneInput can never drift apart — this only compiles
 *  when the schema's static shape IS the interface. */
export const probeDoneSchemaLock = (v: Static<typeof probeDoneInputSchema>): ProbeDoneInput => v;

/** probe_done tool output. */
export interface ProbeDoneResult {
	ok: boolean;
	/** Refusal reason when ok === false (open question, already concluded). */
	error?: string;
}

/** The probe_done ack's model-facing text (owner, context diet
 *  2026-10-09): the assessment is the CALL's arguments — durable in the
 *  transcript, streamed to the learner — so echoing it back in the
 *  result would duplicate the probe phase's largest payload in every
 *  future context. The agent sees this fixed line instead; `details`
 *  carries only {ok:true} for the record/UI. Same doctrine as
 *  CONCLUDE_ACK_TEXT. */
export const PROBE_DONE_ACK_TEXT =
	"Assessment recorded — it is shown to the learner now and the teacher plans from it. Say your closing sentence and end your turn; the teaching phase takes over from here.";
