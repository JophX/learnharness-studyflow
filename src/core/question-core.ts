/**
 * question-core — the question contract + pure grading logic. No framework
 * imports, no UI: everything here is deterministic and unit-testable.
 *
 * The TypeBox schemas below are the tool INPUT contracts (agent/tools
 * declares the tools against them); the browser validates, shuffles, and
 * grades with these functions, then sends the verdict back as the tool
 * output via addToolOutput:
 *   1. The teacher model calls the `quiz` tool (question + options +
 *      correctAnswer + explanation). No server execute → the call lands in
 *      the UI as a typed tool part in `input-available` state.
 *   2. The learner answers in the card; the client grades with this module.
 *   3. addToolOutput sends the verdict (selection + correctness + note —
 *      never the explanation, the model authored that) back to the model.
 *
 * Because the pending question IS a persisted message part, a session can be
 * exited and resumed mid-question for free.
 */

import { Type, type Static } from "typebox";
import { stripModelValueDebris } from "./value-debris.ts";

// ─── shared types ───────────────────────────────────────────────────────────

export interface QuizOption {
	label: string;
	value: string;
	description?: string;
	/** P9: the option's own picture (svg or mermaid source) and its clickable area on the question figure. */
	figure?: string;
	region?: FigureRegion;
}

// ─── tool input schemas (the question contract) ─────────────────────────────
// Parameter names mirror the prompt docs exactly — keep them in sync.

/** One quiz answer option. Owner ruling (2026-09-26): NO `description`
 *  field — the model reliably used it to leak correctness ("that's not the
 *  gradient", "close but…"), making quizzes answerable by elimination.
 *  Neutral elaboration belongs in the question text or the post-answer
 *  explanation; the option is a bare claim. */
const quizOptionProps = {
	label: Type.String({ description: "Display label for the answer option — a bare claim, no reasoning" }),
	value: Type.Optional(
		Type.String({
			description: "Optional machine-readable value returned for the option. Defaults to the label.",
		}),
	),
};

/** One ask answer option — keeps `description`: ask is ungraded preference
 *  collection, there is no correctness to leak. */
const askOptionProps = {
	...quizOptionProps,
	description: Type.Optional(
		Type.String({ description: "Optional extra detail shown below the option" }),
	),
};

// ─── check forms (P9, 10 Nov 2026) ───────────────────────────────────────────
// ONE tool, several shapes. The teacher's `quiz` gains a `form` (pick | order)
// and optional pictures: a question `figure`, an option `figure` (picture
// cards), an option `region` (point on the figure). They compose freely and
// ride the same answer record, grading and evidence path as a plain pick.

export const QUIZ_FORMS = ["pick", "order"] as const;
export type QuizForm = (typeof QUIZ_FORMS)[number];

/** A clickable area of the question figure, in the figure's viewBox units: rect = top-left x,y + w,h; circle = centre x,y + r. */
export interface FigureRegion {
	shape: "rect" | "circle";
	x: number;
	y: number;
	w?: number;
	h?: number;
	r?: number;
}

export const QUESTION_FIGURE_MAX = 40_000;
export const OPTION_FIGURE_MAX = 8_000;
export const ORDER_MIN_ITEMS = 3;
export const ORDER_MAX_ITEMS = 7;

const regionSchema = Type.Object(
	{
		shape: Type.Union([Type.Literal("rect"), Type.Literal("circle")]),
		x: Type.Number(),
		y: Type.Number(),
		w: Type.Optional(Type.Number()),
		h: Type.Optional(Type.Number()),
		r: Type.Optional(Type.Number()),
	},
	{ description: "The option's clickable area on the question figure (viewBox units): rect = x,y,w,h (top-left); circle = x,y (centre),r." },
);

/** The teacher-side option: the bare claim plus the optional picture and region. */
const teachOptionProps = {
	...quizOptionProps,
	figure: Type.Optional(
		Type.String({
			description: `Optional picture for this option as <svg> or mermaid source (max ${OPTION_FIGURE_MAX / 1000}k chars), drawn as a card with the label under it. Must not say correct/right/wrong.`,
		}),
	),
	region: Type.Optional(regionSchema),
};

/** GLM wobble guard (owner-approved, 2026-09-26): models sometimes emit
 *  `options` as a JSON-ENCODED STRING instead of an array. Parse it before
 *  use. Shared by the tools' prepareArguments (server, pre-validation) and
 *  normalizeOptions (client — the persisted call keeps the raw string, so
 *  the dock must coerce again). Returns the input untouched when it isn't
 *  a parseable array — validation then reports honestly. */
export function parseOptionsIfString<T>(options: string | T[] | undefined): unknown {
	if (typeof options !== "string") return options;
	try {
		const parsed: unknown = JSON.parse(options);
		if (Array.isArray(parsed)) return parsed;
	} catch {
		/* not JSON — fall through untouched */
	}
	return options;
}

// ─── cross-field authoring validation (tool-schema refinements) ──────────
// Enforced at the tool-call boundary (see the superRefines below): an invalid
// question NEVER reaches the learner — the SDK returns the validation error
// to the teacher as a tool result and the teacher retries. The rules mirror
// the grading path exactly (normalizeOptions / coerceCorrectAnswer /
// resolveCorrect), so schema-valid ⇔ gradeable.

/** Option sanity shared by quiz + ask: labels non-empty, resolved values
 *  (trimmed `value`, falling back to the trimmed label — exactly how
 *  normalizeOptions keys them) distinct. Returns the problems plus the
 *  resolved keys for the correctAnswer check. */
function optionProblems(
	options: Array<{ label: string; value?: string }>,
): { problems: string[]; keys: string[] } {
	const problems: string[] = [];
	const keys: string[] = [];
	options.forEach((option, i) => {
		const label = option.label.trim();
		if (label.length === 0) {
			problems.push(`options[${i}].label is empty — every option needs a label.`);
			return;
		}
		const key = option.value?.trim() || label;
		if (keys.includes(key)) {
			problems.push(`Two options resolve to the same value "${key}" — options must be distinct.`);
		}
		keys.push(key);
	});
	return { problems, keys };
}

/** ask options: the shared sanity, nothing more (ask is not graded). */
export function askOptionProblems(options: Array<{ label: string; value?: string }>): string[] {
	return optionProblems(options).problems;
}

/** The drawing area of an svg: its viewBox, else its width/height. Null when the root declares neither. */
export function svgViewBox(svg: string): { x: number; y: number; w: number; h: number } | null {
	const root = /^\s*<svg[^>]*>/i.exec(svg)?.[0] ?? "";
	const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(root)?.[1];
	const vb = (attr("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
	if (vb.length === 4 && vb.every(Number.isFinite) && vb[2]! > 0 && vb[3]! > 0) return { x: vb[0]!, y: vb[1]!, w: vb[2]!, h: vb[3]! };
	const w = Number.parseFloat(attr("width") ?? "");
	const h = Number.parseFloat(attr("height") ?? "");
	return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { x: 0, y: 0, w, h } : null;
}

/** Where a region sits over its figure, as percentages of the figure's box (the overlay's CSS). */
export function regionBox(region: FigureRegion, vb: { x: number; y: number; w: number; h: number }): { left: number; top: number; width: number; height: number } {
	const r = region.shape === "circle" ? (region.r ?? 0) : 0;
	const x = region.shape === "circle" ? region.x - r : region.x;
	const y = region.shape === "circle" ? region.y - r : region.y;
	const w = region.shape === "circle" ? r * 2 : (region.w ?? 0);
	const h = region.shape === "circle" ? r * 2 : (region.h ?? 0);
	const pct = (n: number) => Math.round(n * 1e4) / 1e4;
	return { left: pct(((x - vb.x) / vb.w) * 100), top: pct(((y - vb.y) / vb.h) * 100), width: pct((w / vb.w) * 100), height: pct((h / vb.h) * 100) };
}

/** An option picture must not argue for itself (the 2026-09-26 no-description ruling): its drawn text is checked, not its markup. */
function figureLeaks(figure: string): boolean {
	const text = /^\s*<svg/i.test(figure) ? figure.replace(/<[^>]*>/g, " ") : figure;
	return /\b(correct|right|wrong)\b/i.test(text);
}

/** A question's own picture (quiz and explain alike): one whole <svg> element, small enough to send. */
export function questionFigureProblems(figure: string | undefined): string[] {
	if (figure === undefined) return [];
	if (figure.length > QUESTION_FIGURE_MAX) return [`figure is over ${QUESTION_FIGURE_MAX / 1000}k characters — draw it smaller.`];
	if (!/^\s*<svg[\s>]/i.test(figure) || !/<\/svg>\s*$/i.test(figure)) return ["figure must be one whole <svg>…</svg> element."];
	return [];
}

/** When and how to draw, said where the decision is made (the field), not only in the system prompt (ENG-04, 10 Nov: ten
 *  questions about a visual pipeline, none with a picture). Shared by the quiz and explain figure fields. */
const FIGURE_WHEN =
	"Draw one whenever the question is about something with a shape: stages in order, memory or buffers, positions or " +
	"coordinates, a triangle or grid, a tree or graph, a table of numbers. A few labelled shapes are enough " +
	'(<svg viewBox="0 0 320 120"> with rect, circle, line, polygon and text at font-size 14), and only what you are sure of.';

/** The P9 form rules: order needs 3-7 plain items; a figure needs a measurable svg; regions come with a figure and on every option
 *  or none; option pictures stay small and neutral. */
function formProblems(input: {
	options: Array<{ label: string; figure?: string; region?: FigureRegion }>;
	multiSelect?: boolean;
	form?: string;
	figure?: string;
}): string[] {
	const problems: string[] = [];
	const opts = input.options;
	const vb = input.figure ? svgViewBox(input.figure) : null;
	problems.push(...questionFigureProblems(input.figure));
	opts.forEach((o, i) => {
		if (o.figure === undefined) return;
		if (o.figure.length > OPTION_FIGURE_MAX) problems.push(`options[${i}].figure is over ${OPTION_FIGURE_MAX / 1000}k characters — draw it smaller.`);
		else if (figureLeaks(o.figure)) problems.push(`options[${i}].figure says correct/right/wrong — a picture must not argue for itself; remove that text.`);
	});
	const withRegion = opts.filter((o) => o.region !== undefined).length;
	if (withRegion > 0) {
		if (withRegion !== opts.length) problems.push("Give every option a region, or none: an option without one could not be pointed at.");
		if (!input.figure) problems.push("options carry regions, so the question needs a figure to point on.");
		else if (!vb) problems.push("figure needs a viewBox (or width and height) so regions can be placed.");
		opts.forEach((o, i) => {
			const g = o.region;
			if (!g) return;
			const ok =
				g.shape === "circle"
					? (g.r ?? 0) > 0
					: (g.w ?? 0) > 0 && (g.h ?? 0) > 0;
			if (!ok) {
				problems.push(`options[${i}].region: ${g.shape === "circle" ? "a circle needs r > 0" : "a rect needs w > 0 and h > 0"}.`);
			} else if (vb && (g.x < vb.x || g.y < vb.y || g.x > vb.x + vb.w || g.y > vb.y + vb.h)) {
				problems.push(`options[${i}].region starts outside the figure (viewBox ${vb.x} ${vb.y} ${vb.w} ${vb.h}).`);
			}
		});
	}
	if (input.form === "order") {
		if (opts.length < ORDER_MIN_ITEMS || opts.length > ORDER_MAX_ITEMS) problems.push(`form "order" takes ${ORDER_MIN_ITEMS}-${ORDER_MAX_ITEMS} items (got ${opts.length}).`);
		if (input.multiSelect === true) problems.push('form "order" is not multiSelect.');
		if (withRegion > 0) problems.push('form "order" items carry no regions.');
	}
	return problems;
}

/** The full quiz authoring contract: option sanity + correctAnswer must be
 *  gradeable. Empty result = a quiz the dock can arm and grade faithfully. */
export function quizInputProblems(input: {
	options: Array<{ label: string; value?: string; figure?: string; region?: FigureRegion }>;
	correctAnswer: string | string[];
	multiSelect?: boolean;
	form?: string;
	figure?: string;
}): string[] {
	const { problems, keys } = optionProblems(input.options);
	problems.push(...formProblems(input));

	// Preserve exact option keys before trying copy-syntax cleanup — the
	// same option-aware coercion runs at the display and grading seams.
	const entries = coerceCorrectAnswer(input.correctAnswer, keys);
	const unique = [...new Set(entries)];
	if (unique.length === 0 || unique.some((v) => v.length === 0)) {
		problems.push("correctAnswer is required — provide the value (or label) of the correct option(s).");
		return problems;
	}
	if (input.form === "order") {
		// The ordered list of ALL item values, first to last: a permutation of the items.
		if (entries.length !== keys.length || unique.length !== entries.length || unique.some((v) => !keys.includes(v))) {
			problems.push(
				`form "order": correctAnswer must list every item value exactly once, first to last (${keys.map((k) => `"${k}"`).join(", ")} in the right order).`,
			);
		}
		return problems;
	}
	for (const v of unique) {
		if (!keys.includes(v)) {
			problems.push(
				`correctAnswer "${v}" does not match any option value. Valid values: ${keys.map((k) => `"${k}"`).join(", ")}. ` +
					"Copy the exact value (or label) of the intended option — never a paraphrase or slug.",
			);
		}
	}
	if (unique.length > 1 && input.multiSelect !== true) {
		problems.push(
				`correctAnswer lists ${unique.length} values but multiSelect is not true — a single-select question with several ` +
					"correct answers can never be answered correctly. Set multiSelect: true, or make exactly one option correct.",
		);
	}
	return problems;
}

// The SHARED quiz authoring fields — everything except `nodeId`. The probe
// and teach agents use DIFFERENT tools under the same name (docs/probe-teach-
// split.md §1): the prober's quiz has NO nodeId field at all (there is no
// map to position on), the teacher's adds it (the position signal — the
// per-session tree validation runs in the tool's execute, tools.ts).
// Grading rules are identical, single-sourced here. The cross-field
// authoring contract (quizInputProblems, above) is enforced at the
// tool-call boundary in execute — TypeBox carries the structure to the
// model, the problems function carries the refinements.
//
// Argument-order ruling (owner, 2026-09-25): the explanation is REASONING,
// and reasoning happens BEFORE the answer is chosen — models emit tool
// args in schema order, so explanation sits immediately BEFORE correctAnswer.
// (All consumers read by key; the order is authoring guidance, nothing else.)
export const quizInputBase = Type.Object({
	question: Type.String({
		description:
			"The single quiz question to ask. ONE question per turn: ask, then end your turn — the answer determines the next question.",
	}),
	options: Type.Array(Type.Object(quizOptionProps), {
		minItems: 2,
		description:
			"REQUIRED. The answer options (2 or more) as a JSON ARRAY of option objects — never a " +
			"JSON-encoded string. Options only — there is no free-text mode. " +
			"Give each option a stable `value`; you reference the correct one by that value in correctAnswer. " +
			"Never add your own 'I don't know' option — that choice is added for you.",
	}),
	multiSelect: Type.Optional(
		Type.Boolean({
			description: "Set to true when more than one option is correct and the learner must select all of them.",
		}),
	),
	explanation: Type.String({
		description:
			"REQUIRED. Explanation revealed AFTER the learner answers (shown whether they got it right or wrong). " +
			"Use it to reinforce why the correct answer is correct. It is written BEFORE correctAnswer by design: " +
			"reason it out first, then commit the answer the reasoning supports.",
	}),
	correctAnswer: Type.Union([Type.String(), Type.Array(Type.String())], {
		description:
			"REQUIRED. The correct answer as the option value(s) — the `value` field of the option you intend. " +
			'Single-select: a single string (e.g. "mercury"). Multi-select: an array of strings (e.g. ["belize", "niue"]); ' +
			"the learner is only correct if their selection matches this set exactly. " +
			"Always pass the value, not a position number — this is self-checking and prevents miscounting. " +
			"A value that matches no option fails validation and the call is returned to you to fix.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
});

// The TEACH-side quiz object: the shared base + the plan-position field
// + the ROLE field (owner design 2026-10-03, "two questions per teaching
// unit"): `type` declares the question's role in the cycle. The ROLE
// DOCTRINE lives in the system prompt (owner: tool descriptions stay
// purely MECHANICAL — no instructions on what the questions should be);
// the enum's one-liners below say only WHEN each kind fires.
// nodeId means "this question is ABOUT this node" — a position signal,
// never a completion signal (docs/archive/probe-teach-split.md §3). BOTH teaching
// types carry it. The cross-field authoring contract (the Gate-3
// hardening: a quiz whose correctAnswer can't be graded NEVER reaches the
// learner — schema-valid ⇔ gradeable, the rules exactly what the grading
// path accepts) runs at the CALL BOUNDARY in the tool's execute:
// quizInputProblems here, the per-session plan-nodeId validation in
// tools.ts (it reads the live chat record, which this core never touches).
export const QUIZ_QUESTION_TYPES = ["predict", "check"] as const;
export type QuizQuestionType = (typeof QUIZ_QUESTION_TYPES)[number];

/** Normalize a persisted quiz `type` (display seam): old records carry
 *  none, and unhealable wobble degrades to undefined — callers render
 *  "Quiz" and the check-style card. The debris strip (whitehead,
 *  2026-10-09) heals the recorded `"\"predict\""` wobble — a raw
 *  persisted record displays its intended role. */
export function normalizeQuizType(raw: unknown): QuizQuestionType | undefined {
	if (typeof raw !== "string") return undefined;
	const v = stripModelValueDebris(raw);
	return v === "predict" ? "predict" : v === "check" ? "check" : undefined;
}

/** The reveal law as a pure predicate (owner 2026-10-03; explain joined
 *  2026-10-09): a teach-phase CHECK collapses behind the "Check your
 *  understanding" reveal — a prediction NEVER does (it precedes the
 *  teaching and gates it; collapsing it would invert the cycle), and
 *  neither do probe/plan questions or ask. Both teach quizzing tools
 *  (quiz and explain) obey the same law. chat.tsx calls this for its
 *  pending question; the reading-thinking field mounts on the same
 *  truth. Records that predate the `type` field carry none — they render
 *  as checks, the standing default. */
export function questionNeedsReveal(tool: string, rawInput: unknown, phase: string): boolean {
	if ((tool !== "quiz" && tool !== "explain") || phase !== "teach") return false;
	return normalizeQuizType((rawInput as { type?: unknown } | null)?.type) !== "predict";
}

/** The teaching-cycle role field, shared VERBATIM by both teach quizzing
 *  tools (owner, 2026-10-09: explain gains the cycle's types — a
 *  free-recall check collapses behind the reveal exactly like a quiz
 *  check; a prediction never does). Bare words, never quoted (the
 *  quote-copy wobble — see the whitehead pins, tests/tool-heal.test.ts). */
const predictCheckType = Type.Union([Type.Literal("predict"), Type.Literal("check")], {
	description:
		"REQUIRED — the question's role in the teaching cycle, as a bare word (no quotes): predict = posed BEFORE " +
		"you teach the step (its own turn; the learner answers, then your teaching resolves it — arrives open, never " +
		"collapsed); check = posed AFTER the step's teaching is complete (arrives collapsed behind the Check your " +
		"understanding reveal). ONE question per turn either way.",
});


/** The TEACH-side quiz object. The required pair leads the property
 *  order (owner, 2026-10-09): glm-5.3 dropped `type`/`nodeId` on long
 *  calls BECAUSE they trailed every content field — fields generated
 *  first get dropped least. The order is also the authoring order:
 *  commit to the node and the question's role, then write the question. */
export const quizInputObject = Type.Object({
	type: predictCheckType,
	nodeId: Type.String({
		description:
			"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
			"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
			"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
			"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
			"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
			"For off-map checks use ask_user_question.",
	}),
	form: Type.Optional(
		Type.Union([Type.Literal("pick"), Type.Literal("order")], {
			description:
				"How the learner answers, as a bare word: pick (default) = choose; order = put the options (3-7, the items) in the right order — " +
				"correctAnswer is then the array of ALL item values, first to last; no multiSelect. Both show the question `figure` and option figures.",
		}),
	),
	figure: Type.Optional(
		Type.String({
			description:
				`Optional picture above the question, one whole <svg> element with a viewBox (max ${QUESTION_FIGURE_MAX / 1000}k chars). ` +
				"With option regions it becomes click-to-point: the learner clicks the place on it. " + FIGURE_WHEN,
		}),
	),
	...quizInputBase.properties,
	options: Type.Array(Type.Object(teachOptionProps), {
		minItems: 2,
		description:
			"REQUIRED. The answer options (2 or more) as a JSON ARRAY of option objects — never a JSON-encoded string. " +
			"Options only — there is no free-text mode. Give each option a stable `value`; you reference the correct one by that value in correctAnswer. " +
			"Never add your own 'I don't know' option — that choice is added for you. " +
			"With `figure` set, an option may carry a `region` on it (every option or none).",
	}),
});

/** The PROBE-side quiz declaration: the shared authoring contract, no
 *  nodeId and no `type` field at all — the session's map doesn't exist
 *  yet, and probing has exactly ONE question role (owner 2026-10-03: the
 *  prober keeps its own tool; the teaching cycle's types stay with the
 *  teacher, so nothing invites misuse). Structurally identical to
 *  quizInputBase (the old superRefine never reached the wire — it ran at
 *  the call boundary, where quizInputProblems runs now). */
/** The strand a course-check question tests (the prober's tools only): first, so it is the field least dropped. In a course check a
 *  question on another strand than probe_next's pick is refused (agent/tools/probe.ts withStrandGuard), and the card shows the
 *  strand as its course topic. */
export const OVERVIEW_STRAND = "overview";
const strandField = Type.Optional(
	Type.String({
		description:
			"Course check only: the strand this question tests, exactly the `strand` probe_next gave you (a learner's pick goes to probe_next as pick first). " +
			`"${OVERVIEW_STRAND}" for the one opening big-picture question. Leave it out in any other session.`,
	}),
);
export const probeQuizInputSchema = Type.Object({ strand: strandField, ...quizInputBase.properties });

/** The DISPLAY parse for persisted quiz calls (tool-parts.ts): the base
 *  + `type` as an OPTIONAL plain string (old records carry none, and
 *  Value.Clean keeps a key only when the schema knows it — the dock would
 *  otherwise lose the role it renders and gates by). Normalization is
 *  normalizeQuizType at the read seam; nodeId stays stripped (unknown
 *  key). The PROBE quiz parses against the bare base — probe calls carry
 *  no type. */
export const quizDisplayInputSchema = Type.Object({
	...quizInputBase.properties,
	strand: Type.Optional(Type.String()),
	options: Type.Array(Type.Object(teachOptionProps), { minItems: 2 }),
	type: Type.Optional(Type.String()),
	form: Type.Optional(Type.String()),
	figure: Type.Optional(Type.String()),
});

// ─── the explain tool (free-recall quizzing, owner 2026-09-27) ─────────────
//
// Quiz mechanics WITHOUT options: the learner answers in his own words.
// The SYCOPHANCY MITIGATION is structural — the model commits to the full
// correct answer BEFORE posing (the commitment rides the persisted call
// args, is revealed to the learner on submit, and is restated in the answer
// result the model grades against; the client never grades free text).
// ONE committed answer, reasoning included (owner ruling 2026-09-27: the
// separate explanation field was quiz remnant — collapsed away).
// Mechanics doctrine lives in the TOOL DESCRIPTIONS (pi-native ruling),
// not in the system prompt.

export const explainInputBase = Type.Object({
	question: Type.String({
		description:
			"The single question to ask. ONE question per turn: ask, then end your turn — the answer determines the next.",
	}),
	correctAnswer: Type.String({
		description:
			"REQUIRED. The full correct answer in your own words, reasoning included — COMMITTED before the learner " +
			"ever sees the question. The commitment is immutable: when his answer returns, grade it strictly against this " +
			"text — never revise the commitment after seeing his words, and never mark a wrong answer right to be kind. " +
			"It is shown to him on submit; your next reply grades the nuance of what he wrote.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
});

/** The PROBE-side explain declaration (recall): the base with the course check's strand first. */
export const probeExplainInputSchema = Type.Object({ strand: strandField, ...explainInputBase.properties });

/** The TEACH-side explain object: base + the plan-position field (same
 *  semantics as the quiz's nodeId — the seam recognizes BOTH tools). */
/** The TEACH-side explain object: base + the teaching-cycle role field
 *  and the plan-position field (same semantics as the quiz's — the seam
 *  recognizes BOTH tools). The required pair leads the property order,
 *  exactly as the teach quiz's (owner, 2026-10-09). */
export const explainInputObject = Type.Object({
	type: predictCheckType,
	nodeId: Type.String({
		description:
			"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
			"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
			"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
			"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
			"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
			"For off-map checks use ask_user_question.",
	}),
	// The picture is decided before the question is written, as on the quiz (P9 order: role, target, form, figure, content).
	figure: Type.Optional(
		Type.String({
			description: `Optional picture above the question, one whole <svg> element with a viewBox (max ${QUESTION_FIGURE_MAX / 1000}k chars). ` + FIGURE_WHEN,
		}),
	),
	...explainInputBase.properties,
});

/** The DISPLAY parse for persisted explain calls (tool-parts.ts): the
 *  base + `type` as an OPTIONAL plain string — exactly the quiz display
 *  pattern. Old records carry none; questionNeedsReveal treats them as
 *  checks (the standing default). nodeId stays stripped (unknown key).
 *  The PROBE recall parses against the bare base. */
export const explainDisplayInputSchema = Type.Object({
	...explainInputBase.properties,
	strand: Type.Optional(Type.String()),
	type: Type.Optional(Type.String()),
	figure: Type.Optional(Type.String()),
});

/** The explain authoring contract: the commitment must exist. Empty
 *  result = an explain the dock can arm and the model can grade against. */
export function explainInputProblems(input: { correctAnswer: string; figure?: string }): string[] {
	if (input.correctAnswer.trim().length === 0) {
		return ["correctAnswer is required — commit to the full correct answer BEFORE posing the question."];
	}
	return questionFigureProblems(input.figure);
}

/** The tool names that carry the quizzing mechanic — the teach seam
 *  (phases), the plan-position fold, and the pending gate all recognize
 *  whichever is armed. */
export const QUIZ_TOOL_NAMES = ["quiz", "explain"] as const;

/** The TEACHER's quiz declaration (base + the position field). */
export const quizInputSchema = quizInputObject;

export const askInputSchema = Type.Object({
	// No `mode` param — the pi original has none: the mode is inferred from
	// whether options are present (the dock does exactly this). One less
	// knob for the model to misuse.
	question: Type.String({
		description:
			"The single question to ask the learner. ONE question per turn: ask, then end your turn — the answer determines the next question.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
	options: Type.Optional(
		Type.Array(Type.Object(askOptionProps), {
			minItems: 2,
			description:
				"Optional multiple-choice options. Omit for free-form text input. " +
				"The learner can always choose 'Other' and type a custom answer when options are provided.",
		}),
	),
	multiSelect: Type.Optional(
		Type.Boolean({ description: "Set to true to allow multiple answers to the same question." }),
	),
});
// Ask's option sanity (labels non-empty, values distinct — ask is not
// graded, but duplicate values break the dock's value keying) runs at the
// call boundary in execute (askOptionProblems, above).

export type QuizToolInput = Static<typeof quizInputObject>;
export type AskToolInput = Static<typeof askInputSchema>;
export type ExplainToolInput = Static<typeof explainInputObject>;
export type ProbeExplainToolInput = Static<typeof probeExplainInputSchema>;


/** A real selected answer, in the order the options were displayed. */
export interface OptionAnswer {
	label: string;
	value: string;
	index: number; // 1-based display index
}

export type QuestionKind = "quiz" | "ask" | "explain";
export type SelectMode = "single-select" | "multi-select";
export type QuestionMode = SelectMode | "text";

/** Full question data — stored in the `lh_question` custom entry. */
export interface QuestionData {
	id: string;
	kind: QuestionKind;
	/** quiz only (teach phase, owner 2026-10-03): the question's role in
	 *  the cycle — predict (before the teaching, never collapsed) or check
	 *  (after it, behind the reveal). Absent on probe quizzes and old
	 *  records — everything check-shaped. */
	questionType?: QuizQuestionType;
	question: string;
	context?: string;
	mode: QuestionMode;
	options: QuizOption[]; // display order (post-shuffle)
	/** quiz only: the answer shape (absent = pick). */
	form?: QuizForm;
	// quiz only. NEVER send to the client before answering:
	correctIndices?: number[];
	// explain only. NEVER send to the client before answering:
	committedAnswer?: string;
	// quiz only (the MC "why"). NEVER send to the client before answering:
	explanation?: string;
	// order only. NEVER send to the client before answering: 1-based display indices, first to last
	correctOrder?: number[];
	createdAt: string;
}

/** The learner's answer — full structured record, stored in `lh_question_answered`.
 *  NO questionId (owner, tool-result diet 2026-10-02): it was the
 *  toolCallId restated — the toolResult message already carries it. */
export interface QuestionAnswerData {
	kind: QuestionKind;
	/** The persisted call's tool NAME (owner, 2026-10-09): probe-phase
	 *  calls are `probe`/`recall`, teach calls `quiz`/`explain` — the
	 *  cards label by it ("Probe"/"Recall"), so the phase boundary is
	 *  visible in the transcript. Absent on pre-rename records: they
	 *  keep the kind-based labels. */
	tool?: string;
	/** quiz only (teach phase): the role snapshot for rendering (a
	 *  prediction tucks its explanation) and later calibration splits.
	 *  Absent on old records and probe answers. */
	questionType?: QuizQuestionType;
	questionText: string;
	options?: { index: number; label: string }[]; // snapshot for rendering
	dontKnow: boolean;
	answers: OptionAnswer[];
	other?: string; // ask: "Other" free text
	text?: string; // ask/explain: text-mode answer
	/** The learner's reasoning on the QUESTION (renamed from `note`, owner
	 *  2026-10-03 — "that's what it is"). */
	thinking?: string;
	/** @deprecated the pre-rename key — never written again; old records
	 *  replay through the same types, so it stays declared. Read via
	 *  `thinking ?? note`. */
	note?: string;
	/** The learner's thinking WHILE READING the teaching prose (owner
	 *  2026-10-03) — a separate channel from `thinking`, captured by the
	 *  reading field and riding the check answer. Absent when empty. */
	readingThinking?: string;
	confidence?: number; // quiz only: the learner's stated probability (0-100, raw) that his selected answer is correct — never sent on "I don't know" (owner, 2026-10-01)
	correct?: boolean; // quiz only
	correctIndices?: number[]; // quiz only (rendering)
	/** order only: `answers` is the learner's order (first to last; `index` is the row's position when shown), `correctIndices` the right
	 *  order in the same indices, `score` the share of rows in relative order (longest increasing run / n). */
	form?: QuizForm;
	score?: number;
	committed?: string; // explain only (rendering): the model's committed answer
	explanation?: string; // quiz only (rendering)
	dismissed?: boolean;
	answeredAt: string;
}

/** Client-facing question payload — deliberately omits the answer. */
export interface ClientQuestion {
	id: string;
	kind: QuestionKind;
	question: string;
	context?: string;
	mode: QuestionMode;
	options: QuizOption[];
}

/** What the server passes to the bridge when the learner answers. */
export interface AnswerRequest {
	dontKnow?: boolean;
	values?: string[]; // option values
	other?: string; // ask "Other"
	text?: string; // ask text-mode
	thinking?: string; // the reasoning-on-the-question channel (was `note`)
	readingThinking?: string; // the thinking-while-reading channel (check answers)
	confidence?: number; // quiz only: 0-100 raw probability — 50 is a real coin flip, always sent (owner, 2026-10-01)
}

/** The confidence slider's snap stops (owner, 2026-10-01): raw probability
 *  that the selected answer is correct, uneven on purpose — resolution
 *  concentrates at the top where the calibration signal lives (90 vs 100
 *  separates knows from mastered). 50 is a genuine coin flip and the
 *  resting default — untouched and deliberate 50 are the same number. */
export const CONFIDENCE_STOPS: readonly number[] = [0, 30, 50, 70, 90, 100];
export const DEFAULT_CONFIDENCE_INDEX = 2;

/** The learner-facing form of confidence: one optional tap in plain words. The model still gets a
 *  percentage (it reads confidence against the verdict), so the words map to numbers: "guessing" is
 *  chance for this question (1 over the option count), "fairly sure" 70, "certain" 95. */
export const CONFIDENCE_LEVELS = [
	{ id: "guess", label: "Just guessing" },
	{ id: "fairly", label: "Fairly sure" },
	{ id: "certain", label: "Certain" },
] as const;

export function confidenceLevelValue(level: number, optionCount: number): number | undefined {
	if (level === 0) return Math.round(100 / Math.max(2, optionCount));
	if (level === 1) return 70;
	if (level === 2) return 95;
	return undefined; // nothing tapped: nothing sent
}

/** A stored percentage back in words, for the answered record. */
export function confidenceWord(value: number): string {
	return value >= 90 ? "Certain" : value >= 60 ? "Fairly sure" : "Just guessing";
}

// ─── dock selection (the client state machine, pure for tests) ─────────────

/** The question dock's selection state (0-based indices in display order). */
export interface DockSelection {
	selected: Set<number>;
	otherSelected: boolean;
	dontKnow: boolean;
}

export const emptyDockSelection = (): DockSelection => ({ selected: new Set(), otherSelected: false, dontKnow: false });

/** In-memory submission snapshot: survives the question form's optimistic
 * unmount, never written to storage. Indices use the call's stable shuffle. */
export interface QuestionFormDraft {
	selection: DockSelection;
	thinking: string;
	other: string;
	text: string;
	confidenceIndex: number;
	/** order form: the rows' sequence when submitted, as indices into the shown options. */
	order?: number[];
}

export interface QuestionDraft {
	form?: QuestionFormDraft;
	readingThinking?: string;
}

/**
 * Toggling a listed option. Single-select: the option becomes THE answer and
 * displaces "Other". Multi-select: the option toggles alongside its siblings
 * AND "Other" — selections are independent (picking options must never clear
 * a custom answer, and picking the custom row must never clear them).
 */
export function toggleOption(mode: SelectMode, sel: DockSelection, idx: number): DockSelection {
	if (mode === "multi-select") {
		const selected = new Set(sel.selected);
		if (selected.has(idx)) selected.delete(idx);
		else selected.add(idx);
		return { selected, otherSelected: sel.otherSelected, dontKnow: false };
	}
	return { selected: new Set([idx]), otherSelected: false, dontKnow: false };
}

/**
 * Toggling the ask "Other…" row. Single-select: picking it makes it THE
 * answer, displacing the listed options (the typed text always survives).
 * Multi-select: it toggles alongside the listed selections and clears
 * nothing.
 */
export function toggleOther(mode: SelectMode, sel: DockSelection): DockSelection {
	if (mode === "multi-select") return { ...sel, otherSelected: !sel.otherSelected, dontKnow: false };
	return { selected: new Set(), otherSelected: true, dontKnow: false };
}

// ─── options ────────────────────────────────────────────────────────────────

export function normalizeOptions(
	options: string | Array<{ label: string; value?: string; description?: string; figure?: string; region?: FigureRegion }> | undefined,
): QuizOption[] {
	const seen = new Set<string>();
	// The persisted tool call can carry GLM's string-encoded options —
	// parseOptionsIfString is the same coercion the server's
	// prepareArguments runs pre-validation (see parseOptionsIfString).
	const coerced = parseOptionsIfString(options);
	const list = Array.isArray(coerced)
		? (coerced as Array<{ label: string; value?: string; description?: string; figure?: string; region?: FigureRegion }>)
		: [];
	return list
		.map((option) => ({
			label: option.label.trim(),
			value: option.value?.trim() || option.label.trim(),
			description: option.description?.trim() || undefined,
			...(option.figure?.trim() ? { figure: option.figure.trim() } : {}),
			...(option.region ? { region: option.region } : {}),
		}))
		.filter((option) => {
			if (option.label.length === 0) return false;
			if (seen.has(option.value)) throw new Error(`duplicate option value "${option.value}"`);
			seen.add(option.value);
			return true;
		});
}

/** Fisher-Yates over a copy. correctAnswer is keyed by value, so display
 *  order can be shuffled safely before resolving indices. */
// ─── options ────────────────────────────────────────────────────────────────

/** mulberry32 seeded by a string — deterministic shuffle for hydration-safe rendering. */
export function seededRandom(seed: string): () => number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	let a = h >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Fisher–Yates with an injectable RNG. Pass `seededRandom(toolCallId)` in
 * rendered components: Math.random() shuffles differently on server vs client
 * and breaks hydration (React #418). A per-toolCallId seed keeps the order
 * stable across reloads while still varying it per question.
 */
export function shuffleOptions(options: QuizOption[], rand: () => number = Math.random): QuizOption[] {
	const out = [...options];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		const a = out[i]!;
		const b = out[j]!;
		out[i] = b;
		out[j] = a;
	}
	return out;
}

/** The order form's starting list: the seeded shuffle, never the answer itself (a list that starts solved would be a free right answer). */
export function shuffleItems(options: QuizOption[], rand: () => number, correctValues: readonly string[]): QuizOption[] {
	const out = shuffleOptions(options, rand);
	if (out.length > 1 && out.every((o, i) => o.value === correctValues[i])) [out[0], out[1]] = [out[1]!, out[0]!];
	return out;
}

// ─── quiz grading ───────────────────────────────────────────────────────────

/** Preserve an exact option key before trying copy-syntax cleanup: a
 *  label's final period, quotes, or backticks can be CONTENT (calculus
 *  incident, 2026-10-12), not model debris. The actual option values are
 *  required so no caller can strip a valid answer before membership.
 *  Non-matches keep the existing whitehead heal (`[":parmenides"]`) and
 *  JSON-stringified multi-select coercion. Shared by boundary, display,
 *  and grading; canonical option keys are never rewritten. */
export function coerceCorrectAnswer(
	correctAnswer: string | string[],
	optionValues: readonly string[],
): string[] {
	const clean = (value: string): string => {
		const trimmed = value.trim();
		return optionValues.includes(trimmed) ? trimmed : stripModelValueDebris(value);
	};
	if (Array.isArray(correctAnswer)) return correctAnswer.map(clean);
	const trimmed = correctAnswer.trim();
	// An exact string key can itself look like a JSON array.
	if (optionValues.includes(trimmed)) return [trimmed];
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) return parsed.map((v) => clean(String(v)));
		} catch {
			// not valid JSON — treat as a single literal value
		}
	}
	return [clean(correctAnswer)];
}

/** Resolve author-supplied value(s) to 1-based display indices. Keying by
 *  value (not position) makes a typo a hard error instead of a silent wrong
 *  grade. Must run AFTER shuffling. */
export function resolveCorrect(
	correctAnswer: string | string[] | undefined,
	options: QuizOption[],
): { indices: number[]; error?: string } {
	if (correctAnswer === undefined) return { indices: [], error: "correctAnswer is required" };
	const arr = coerceCorrectAnswer(correctAnswer, options.map((o) => o.value));
	if (arr.length === 0) return { indices: [], error: "correctAnswer is required" };
	const byValue = new Map(options.map((o, i) => [o.value, i + 1]));
	const indices: number[] = [];
	for (const raw of arr) {
		const v = typeof raw === "string" ? raw.trim() : raw;
		const idx = byValue.get(v);
		if (idx === undefined) {
			const known = options.map((o) => `"${o.value}"`).join(", ");
			return { indices: [], error: `correctAnswer "${v}" does not match any option value (${known})` };
		}
		indices.push(idx);
	}
	return { indices: Array.from(new Set(indices)).sort((a, b) => a - b) };
}

/** Exact-set match: same number of selections, same indices. */
export function isCorrect(selectedIndices: number[], correctIndices: number[]): boolean {
	if (selectedIndices.length !== correctIndices.length) return false;
	const a = [...selectedIndices].sort((x, y) => x - y);
	const b = [...correctIndices].sort((x, y) => x - y);
	return a.every((v, i) => v === b[i]);
}

// ─── order form (P9a) ───────────────────────────────────────────────────────

/** The correct sequence as 1-based display indices, first to last. Keyed by value like resolveCorrect, so a typo is an error. */
export function resolveOrder(
	correctAnswer: string | string[] | undefined,
	options: QuizOption[],
): { order: number[]; error?: string } {
	if (correctAnswer === undefined) return { order: [], error: "correctAnswer is required" };
	const arr = coerceCorrectAnswer(correctAnswer, options.map((o) => o.value));
	const byValue = new Map(options.map((o, i) => [o.value, i + 1]));
	const order: number[] = [];
	for (const raw of arr) {
		const idx = byValue.get(raw.trim());
		if (idx === undefined) return { order: [], error: `correctAnswer "${raw}" does not match any item value` };
		order.push(idx);
	}
	if (new Set(order).size !== options.length) return { order: [], error: "correctAnswer must list every item once" };
	return { order };
}

/** Share of rows that stand in the right order relative to each other: the longest run of the learner's rows that
 *  also appears in that order in the answer key, over the row count. 1 = exact. */
export function orderScore(got: readonly number[], want: readonly number[]): number {
	if (want.length === 0) return 0;
	const pos = new Map(want.map((v, i) => [v, i]));
	const seq = got.map((v) => pos.get(v)).filter((v): v is number => v !== undefined);
	const tails: number[] = []; // patience sorting: tails[k] = smallest end of an increasing run of length k+1
	for (const v of seq) {
		let lo = 0;
		let hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (tails[mid]! < v) lo = mid + 1;
			else hi = mid;
		}
		tails[lo] = v;
	}
	return tails.length / want.length;
}

/** "C, A, B" / "c a b" / "C then A then B" → the rows in that order, as 0-based positions in the list as SHOWN. Null unless it names every row once
 *  (a dictated sentence of reasoning is not an order). Letters beyond the row count are not an order. */
export function parseSpokenOrder(text: string, count: number): number[] | null {
	const tokens = text
		.toUpperCase()
		.replace(/[.,;:!?]/g, " ")
		.split(/\s+/)
		.filter((t) => t && t !== "THEN" && t !== "AND" && t !== "NEXT" && t !== "FIRST" && t !== "LAST");
	if (tokens.length !== count || tokens.some((t) => !/^[A-Z]$/.test(t))) return null;
	const idx = tokens.map((t) => t.charCodeAt(0) - 65);
	return idx.every((i) => i < count) && new Set(idx).size === count ? idx : null;
}

/** What a dictated answer to a pick card means: which options (0-based, as SHOWN), or "I don't know". */
export type SpokenChoice = { picks: number[] } | { dontKnow: true };

const SPOKEN_LETTER: Record<string, string> = { bee: "b", cee: "c", sea: "c", see: "c", dee: "d", ay: "a", eh: "a", eff: "f", gee: "g" };
const SPOKEN_ORDINAL: Record<string, number> = {
	first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5, seventh: 6, eighth: 7,
	one: 0, two: 1, to: 1, too: 1, three: 2, four: 3, for: 3, five: 4, six: 5, seven: 6, eight: 7,
};
const LEAD_WORDS = new Set(["i", "ill", "id", "will", "would", "pick", "choose", "chose", "take", "select", "go", "with", "think", "its", "it", "is", "the", "answer", "option", "choice", "number", "letter", "my", "final", "guess", "say", "going", "has", "to", "be", "thats", "that", "um", "uh", "so", "ok", "okay", "well", "one"]);

const speechWords = (t: string): string[] =>
	t.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9à-ɏ ]+/g, " ").split(/\s+/).filter(Boolean);

/**
 * "B" / "the second one" / "option 3" / "Newton" / "A and C" (multi) / "I don't know" → the choice a pick card is answered with, or null when the
 * words are reasoning, not a choice. Only SHORT utterances count: a sentence that merely mentions an option is the learner thinking aloud.
 * `labels`: the option labels in the order shown. Pure.
 */
export function parseSpokenChoice(text: string, labels: readonly string[], multi = false): SpokenChoice | null {
	const words = speechWords(text);
	if (words.length === 0 || labels.length === 0) return null;
	const joined = words.join(" ");
	if (/^(i dont know|dont know|no idea|i have no idea|not sure|i am not sure|im not sure|i cant say|skip)( .*)?$/.test(joined) && words.length <= 6) return { dontKnow: true };
	const count = labels.length;
	// The words that remain once the filler around a pick ("I'd go with ...", "the answer is ...") is taken off the front.
	let rest = words.slice();
	while (rest.length > 1 && LEAD_WORDS.has(rest[0]!)) rest.shift();
	rest = rest.filter((w) => w !== "and" && w !== "then" && w !== "also" && w !== "both");
	const asLetter = (w: string): number | null => {
		const l = w.length === 1 ? w : SPOKEN_LETTER[w];
		if (!l || !/^[a-z]$/.test(l)) return null;
		const i = l.charCodeAt(0) - 97;
		return i < count ? i : null;
	};
	const letters = rest.map(asLetter);
	if (letters.length > 0 && letters.every((i) => i !== null)) {
		const picks = [...new Set(letters as number[])];
		return multi || picks.length === 1 ? { picks } : null;
	}
	// "second", "the second one", "option 3", "two"
	const ordWords = rest.filter((w) => w !== "one" || rest.length === 1);
	const ords = ordWords.map((w) => (/^\d{1,2}$/.test(w) ? Number(w) - 1 : SPOKEN_ORDINAL[w] ?? null));
	if (ords.length > 0 && ords.length <= 3 && ords.every((i) => i !== null && i >= 0 && i < count)) {
		const picks = [...new Set(ords as number[])];
		if (multi || picks.length === 1) return { picks };
	}
	// the option's own words: its label said (nearly) exactly, with only a little around it
	const clean = (x: string) => speechWords(x).join(" ");
	let best: { i: number; score: number }[] = [];
	labels.forEach((label, i) => {
		const l = clean(label);
		if (!l) return;
		let score = 0;
		if (joined === l || rest.join(" ") === l) score = 3;
		else if ((` ${joined} `).includes(` ${l} `) && joined.length <= l.length + 24) score = 2;
		else if (rest.join(" ").length >= 5 && l.includes(rest.join(" ")) && rest.join(" ").length * 2 >= l.length) score = 1;
		if (score > 0) best.push({ i, score });
	});
	if (best.length === 0) return null;
	const top = Math.max(...best.map((b) => b.score));
	best = best.filter((b) => b.score === top);
	return best.length === 1 ? { picks: [best[0]!.i] } : null;
}

/** What is said back after a spoken choice, so the learner hears what was taken: "B, sent" / "A and C, sent" / "I don't know, sent". */
export function spokenChoiceBack(choice: SpokenChoice): string {
	if ("dontKnow" in choice) return "I don't know, sent.";
	const l = choice.picks.map((i) => String.fromCharCode(65 + i));
	return `${l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0]}, sent.`;
}

/** Move one row (from → to), the rest keep their order. Out-of-range moves leave the list as it was. */
export function moveRow<T>(list: readonly T[], from: number, to: number): T[] {
	if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
	const out = [...list];
	const [item] = out.splice(from, 1);
	out.splice(to, 0, item!);
	return out;
}

// ─── arming + answering ─────────────────────────────────────────────────────

export function toClientQuestion(qd: QuestionData): ClientQuestion {
	return {
		id: qd.id,
		kind: qd.kind,
		question: qd.question,
		context: qd.context,
		mode: qd.mode,
		options: qd.options,
	};
}

function formatOptionRef(options: QuizOption[], index: number): string {
	const opt = options.find((o, i) => i + 1 === index);
	return `${index}. ${opt ? opt.label : "(unknown)"}`;
}

/**
 * Turn an AnswerRequest into the full answer record + the user message the
 * agent will see. Quiz answers are graded here; ask answers are not.
 */
export function buildAnswer(qd: QuestionData, req: AnswerRequest, tool?: string): QuestionAnswerData {
	const base: QuestionAnswerData = {
		kind: qd.kind,
		...(tool ? { tool } : {}),
		questionType: qd.questionType,
		questionText: qd.question,
		options: qd.options.map((o, i) => ({ index: i + 1, label: o.label })),
		dontKnow: req.dontKnow === true,
		answers: [],
		thinking: req.thinking?.trim() || undefined,
		readingThinking: req.readingThinking?.trim() || undefined,
		answeredAt: new Date().toISOString(),
	};
	// resolve selected option values → OptionAnswer (in display order)
	if (req.values && req.values.length > 0) {
		const byValue = new Map(qd.options.map((o, i) => [o.value, { ...o, index: i + 1 }]));
		for (const v of req.values) {
			const opt = byValue.get(v);
			if (!opt) continue; // unknown value — ignore
			base.answers.push({ label: opt.label, value: opt.value, index: opt.index });
		}
		// An order answer keeps the learner's sequence; every other answer is in display order.
		if (qd.form !== "order") base.answers.sort((a, b) => a.index - b.index);
	}
	if (req.other?.trim()) base.other = req.other.trim();
	if (req.text?.trim()) base.text = req.text.trim();

	if (qd.kind === "quiz") {
		base.explanation = qd.explanation;
		if (qd.form === "order") {
			const want = qd.correctOrder ?? [];
			const got = base.answers.map((a) => a.index);
			base.form = "order";
			base.correctIndices = want;
			base.score = base.dontKnow ? 0 : orderScore(got, want);
			base.correct = !base.dontKnow && got.length === want.length && got.every((v, i) => v === want[i]);
		} else {
			base.correctIndices = qd.correctIndices ?? [];
			base.correct = base.dontKnow ? false : isCorrect(base.answers.map((a) => a.index), qd.correctIndices ?? []);
		}
		// The confidence slider rides on real quiz answers only — never on
		// "I don't know" (no answer, no probability). Clamped defensively;
		// the dock snaps to the grid, the record accepts any integer.
		if (!base.dontKnow && req.confidence !== undefined) {
			base.confidence = Math.max(0, Math.min(100, Math.round(req.confidence)));
		}
	}
	if (qd.kind === "explain") {
		// No client grading — the model grades in its reply, against the
		// commitment. The commitment snapshots for the reveal + rendering.
		base.committed = qd.committedAnswer;
	}
	return base;
}

/**
 * The MODEL-VISIBLE answer record (owner, tool-result diet 2026-10-02):
 * the tool call already carries everything the model itself authored —
 * the question, every option, the correct answer, the explanation, the
 * explain commitment — so the result returns ONLY what the learner added:
 * his selection or words, the graded verdict, his stated confidence, his
 * note. The full graded QuestionAnswerData rides `details` for the record
 * and the UI; this is the JSON the agent actually reads.
 */
/** The dismissal record (ESC-abort from a pending question, owner
 *  2026-10-02): the minimum honest answer. The model sees
 *  {kind, dismissed:true} via compactAnswerForModel; the answered card
 *  renders the question text + "skipped". Rides the same answer path —
 *  the teacher acknowledges the skip in its next turn, exactly like any
 *  answer. */
export function dismissedAnswer(kind: QuestionKind, questionText: string): QuestionAnswerData {
	return {
		kind,
		questionText,
		dontKnow: false,
		answers: [],
		dismissed: true,
		answeredAt: new Date().toISOString(),
	};
}

export function compactAnswerForModel(ad: QuestionAnswerData): Record<string, unknown> {
	if (ad.dismissed) return { kind: ad.kind, dismissed: true };
	const out: Record<string, unknown> = { kind: ad.kind };
	if (ad.dontKnow) out.dontKnow = true;
	// Array.isArray: the seam is called with `unknown` answers (test
	// fixtures, foreign records) — degrade to omission, never crash.
	if (Array.isArray(ad.answers) && ad.answers.length > 0) {
		if (ad.form === "order") {
			// The learner's sequence, first to last, in words — plus how much of it held.
			out.order = ad.answers.map((a) => a.label);
			if (ad.score !== undefined && !ad.dontKnow) out.inOrder = `${Math.round(ad.score * ad.answers.length)} of ${ad.answers.length}`;
		} else out.answers = ad.answers.map((a) => ({ index: a.index, label: a.label }));
	}
	if (ad.text) out.text = ad.text;
	if (ad.other) out.other = ad.other;
	// The verdict + stated confidence are the learner's PERFORMANCE — new
	// information the model needs for its next move. (dontKnow implies
	// incorrect and carries no confidence: both stay implicit.)
	if (ad.correct !== undefined && !ad.dontKnow) out.correct = ad.correct;
	if (ad.confidence !== undefined) out.confidence = ad.confidence;
	// Two DISTINCT thinking channels, clearly keyed so the model never
	// conflates them (owner 2026-10-03): reasoning on the question vs
	// thinking while reading the teaching. `note` is the pre-rename key —
	// old records replay through here too, so both feed `thinking`.
	const thinking = ad.thinking ?? ad.note;
	if (thinking) out.thinking = thinking;
	if (ad.readingThinking) out.thinkingWhileReading = ad.readingThinking;
	return out;
}
