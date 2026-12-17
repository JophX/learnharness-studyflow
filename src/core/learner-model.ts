/**
 * One learner model, the rules (docs/design/one-learner-model.md 4.2; the user, 7 and 12 Nov: keep what they said apart from what
 * they showed, trust what the app has seen, never ask them to prove it). Pure; src/server/learner-model.ts gathers the inputs.
 *
 * What the app knows of one idea (a course unit, a concept, a graph node) is kept in its parts, never mixed:
 *   shown        judged answers in this app (any course, any check, any lesson), traced from the plain prior: a claim never moves it;
 *   selfGraded   review cards the learner graded themselves;
 *   outside      shown outside the app: a StudyFlow pass, graded work of their own;
 *   said         their own word: "I know this", a note, a remembered fact;
 *   met          it came up (a graph node, a session) without being judged.
 * The level is ONE function of the parts, and only shown evidence can make it solid:
 *   solid     shown: mastered, or held now (p x R >= SOLID_CAN) with a right unhelped answer.         ask: never
 *   familiar  shown in part (a right answer, p >= FAMILIAR_P), or outside, or self-graded recall.    ask: light (one high question)
 *   claim     only said.                                                                                ask: if-needed (only when this rests on it)
 *   unknown   nothing, or only met, or only misses.                                                     ask: yes
 * This replaces the six "held" thresholds of the audit (ladder, index, isHeld, agenda, retention, State block) for every reader that
 * moves to the model.
 */
import { BKT, issuesOf, traceSkill, unhelped, type Evidence } from "./bkt.ts";
import { rowBasis } from "./learner-basis.ts";
import { claimLevel, saidWords } from "./self-report.ts";

export type KnowledgeLevel = "solid" | "familiar" | "claim" | "unknown";
export type Ask = "never" | "light" | "if-needed" | "yes";

/** The one threshold for "held": p x R from judged answers only. */
export const SOLID_CAN = 0.85;
/** Below this a unit with a right answer is still not familiar (its misses outweigh it). */
export const FAMILIAR_P = 0.3;

export interface ShownPart {
	/** BKT p from shown rows only, from the plain prior. */
	p: number;
	/** p x R (memory). */
	can: number;
	/** Right unhelped answers, and all judged answers. */
	right: number;
	answers: number;
	mastered: boolean;
	lastAt?: string;
	/** Where: "Mobile Robotics (MB)", "lessons and checks here". */
	from: string;
	/** The course folder the answers were given in, when it is a course's unit. */
	course?: string;
	/** Reached through a concept the unit uses, not the unit itself: it can make the unit familiar, never solid. */
	partial?: true;
	/** The linked idea it was reached through, when it came by a link or a name of the course's ("Construct translation, scaling and
	 *  rotation matrices" for "Convert between robot and world coordinate systems"; "topics" for the ROS2 unit). Partial only. */
	via?: string;
}
export interface OutsidePart { what: string; from: string; weight?: number; passed: boolean }
export interface SaidPart { level: number; words?: string; at?: string; from: string }
export interface MetPart { where: string }
export interface SelfGradedPart { reviews: number; lastGrade?: number; at?: string }

export interface Knowledge {
	id: string;
	name: string;
	/** The course folder of the unit; absent for a concept or a graph node. */
	course?: string;
	level: KnowledgeLevel;
	shown?: ShownPart;
	selfGraded?: SelfGradedPart;
	outside: OutsidePart[];
	said: SaidPart[];
	met: MetPart[];
	issues: { kind: "misconception" | "gap"; text: string; at: string; from: string }[];
	/** One plain line: "3 of 3 judged answers right in Mobile Robotics". */
	why: string;
	ask: Ask;
}

/** The shown part of a unit's evidence: judged rows only, traced from the plain prior (gap 5: the stored p mixes in claims). */
export function shownOf(evidence: readonly Evidence[], recall: number, from: string, course?: string): ShownPart | undefined {
	const real = evidence.filter((e) => rowBasis(e) === "shown");
	if (!real.length) return undefined;
	const t = traceSkill(BKT.prior, real);
	const right = real.filter(unhelped).length;
	return { p: t.p, can: t.p * recall, right, answers: real.length, mastered: t.state === "mastered", lastAt: real[real.length - 1]!.at, from, ...(course ? { course } : {}) };
}

/** The said parts of a unit's ledger rows: its claims (latest first). */
export function saidOf(evidence: readonly Evidence[], from: string): SaidPart[] {
	return evidence.filter((e) => rowBasis(e) === "said").map((e) => ({ level: claimLevel(e), at: e.at, from })).reverse();
}

export function outsideOf(evidence: readonly Evidence[], from: string): OutsidePart[] {
	return evidence.filter((e) => rowBasis(e) === "outside").map((e) => ({ what: e.item, from, weight: e.weight, passed: e.correct }));
}

/** Rows that only show it came up (an old note's verdict, a session): met, never judged. */
export function metOf(evidence: readonly Evidence[], from: string): MetPart[] {
	return evidence.some((e) => rowBasis(e) === "met") ? [{ where: from }] : [];
}

export function selfGradedOf(evidence: readonly Evidence[]): SelfGradedPart | undefined {
	const cards = evidence.filter((e) => rowBasis(e) === "self-graded");
	const last = cards[cards.length - 1];
	return last ? { reviews: cards.length, ...(last.grade ? { lastGrade: last.grade } : last.correct ? { lastGrade: last.hinted ? 2 : 3 } : { lastGrade: 1 }), at: last.at } : undefined;
}

export function issuesFrom(evidence: readonly Evidence[], from: string): Knowledge["issues"] {
	return issuesOf(evidence).filter((i) => i.open).map((i) => ({ kind: i.kind, text: i.text, at: i.at, from }));
}

const isSolid = (s: ShownPart) => !s.partial && (s.mastered || (s.can >= SOLID_CAN && s.right >= 1));
const isFamiliar = (s: ShownPart) => s.right >= 1 && s.p >= FAMILIAR_P;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const answersLine = (s: ShownPart) => `${s.right} of ${s.answers} judged ${s.answers === 1 ? "answer" : "answers"} right ${s.from === "this course" ? "here" : `in ${s.from}`}${s.mastered ? ", mastered" : ""}${s.partial ? (s.via ? ` (through "${s.via}")` : " (an idea it uses)") : ""}`;

/** The best shown part: the one giving the highest level, then the most answers. */
export function bestShown(parts: readonly ShownPart[]): ShownPart | undefined {
	const rank = (s: ShownPart) => (isSolid(s) ? 2 : isFamiliar(s) ? 1 : 0);
	return [...parts].sort((a, b) => rank(b) - rank(a) || b.can - a.can || b.answers - a.answers)[0];
}

/** The level, the ask and the why from the parts: the one rule. */
export function judge(k: Omit<Knowledge, "level" | "why" | "ask">): Pick<Knowledge, "level" | "why" | "ask"> {
	const s = k.shown;
	const issue = k.issues[0];
	const issueLine = issue ? `; open: ${issue.text}` : "";
	if (s && isSolid(s)) return { level: "solid", why: `${answersLine(s)}, held at ${pct(s.can)}${issueLine}`, ask: issue ? "light" : "never" };
	if (s && isFamiliar(s)) return { level: "familiar", why: `${answersLine(s)}, ${pct(s.can)} so far${issueLine}`, ask: "light" };
	const out = k.outside.find((o) => o.passed);
	if (out) return { level: "familiar", why: `shown outside the app: ${out.from}${s ? `; ${answersLine(s)}` : ""}${issueLine}`, ask: "light" };
	if (k.selfGraded && (k.selfGraded.lastGrade ?? 0) >= 3) return { level: "familiar", why: `recalled it in ${k.selfGraded.reviews} review${k.selfGraded.reviews === 1 ? "" : "s"} they graded themselves${issueLine}`, ask: "light" };
	const said = k.said.find((x) => x.level > 0);
	if (said && !(s && s.answers > 0 && !isFamiliar(s))) return { level: "claim", why: `they said ${said.words ? `"${said.words}"` : `they ${saidWords(said.level)}`} (${said.from}), never shown${issueLine}`, ask: "if-needed" };
	if (s) return { level: "unknown", why: `${answersLine(s)}${said ? `, though they said they ${saidWords(said.level)}` : ""}${issueLine}`, ask: "yes" };
	if (k.said.length) return { level: "unknown", why: `they said it is new to them (${k.said[0]!.from})`, ask: "yes" };
	if (k.met.length) return { level: "unknown", why: `met before (${k.met[0]!.where}), never judged`, ask: "yes" };
	return { level: "unknown", why: "nothing on record", ask: "yes" };
}

/** The trust ladder's number for a level (the prober's block and probe_next `related` use it): solid 1, familiar 2, claim 3. */
export const LADDER_NUMBER: Record<Exclude<KnowledgeLevel, "unknown">, 1 | 2 | 3> = { solid: 1, familiar: 2, claim: 3 };

export type ConceptState = "planned" | "learning" | "shaky" | "solid";

/**
 * The map's state of an idea (concept index, Study next, practice, the map, the Concepts page): a view of the model's Knowledge, never
 * its own rule. `structural` is what the index knows without the learner: "learning" once a lesson started or a session or note met it.
 *   solid     the model says solid (judged answers only) and nothing is open;
 *   shaky     an open issue, judged answers that mostly missed, or a review they graded "again";
 *   learning  familiar (shown in part, outside, recalled in a self-graded review), or started;
 *   planned   nothing yet. A claim alone never moves it: they said it, nothing showed it.
 */
export function viewState(k: Pick<Knowledge, "level" | "shown" | "selfGraded" | "issues">, structural: "planned" | "learning" = "planned"): ConceptState {
	if (k.issues.length) return "shaky";
	if (k.level === "solid") return "solid";
	if (k.level === "familiar") return "learning";
	if (k.shown && k.shown.answers > 0) return "shaky";
	if (k.selfGraded && (k.selfGraded.lastGrade ?? 0) <= 1) return "shaky";
	return structural;
}

/** The level in the learner's own words (Profile, the concept panel): solid, familiar, only said, unknown. */
export const LEVEL_FOR_LEARNER: Record<KnowledgeLevel, string> = { solid: "solid", familiar: "familiar", claim: "only said", unknown: "unknown" };

const dayOf = (at?: string): string => {
	const ms = at ? Date.parse(at) : NaN;
	return Number.isFinite(ms) ? ` on ${new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : "";
};

/** One outside row in their words: "you passed Assignment 1 in StudyFlow", "your graded work (Lab 2) shows it". */
export function outsidePlain(o: OutsidePart, docTitle: (id: string) => string | undefined = () => undefined): string {
	const [tag, , kind, ref, ] = o.what.split(":").map((x, i) => (i ? decodeURIComponent(x) : x));
	if (tag === "outside") {
		if (kind === "passed-part") return o.passed ? `you passed ${ref || "a part"} in StudyFlow` : `you did not pass ${ref || "a part"} in StudyFlow`;
		if (kind === "passed-course") return o.passed ? "StudyFlow shows you passed the course" : "StudyFlow shows the course not passed";
		if (kind === "graded-work") { const t = ref ? docTitle(ref) : undefined; return o.passed ? `your graded work${t ? ` (${t})` : ""} shows it` : `your graded work${t ? ` (${t})` : ""} missed it`; }
	}
	return o.what.startsWith("passed ") ? `StudyFlow shows you ${o.what}` : `shown outside the app: ${o.what}`;
}

/**
 * Why the app thinks what it thinks, in the learner's words (Profile's "What the app thinks you know"): "you answered 2 of 2 right
 * on 12 Nov", "you passed Assignment 1 in StudyFlow", "you said so, not shown yet". The same parts the level comes from.
 */
export function plainWhy(k: Pick<Knowledge, "level" | "shown" | "outside" | "said" | "selfGraded" | "met" | "issues">, docTitle?: (id: string) => string | undefined, here?: string): string {
	const s = k.shown;
	// Where the answers were given, unless it is the course being read (`here`) or the app's own lessons and checks.
	const where = (x: ShownPart) => (x.from === "lessons and checks here" || x.from === "this course" || (here !== undefined && x.course === here) ? "" : ` in ${x.from}`);
	const answered = (x: ShownPart) => `you answered ${x.right} of ${x.answers} right${where(x)}${x.partial ? (x.via ? `, on "${x.via}", a linked idea` : ", on an idea this rests on") : ""}${dayOf(x.lastAt)}`;
	const open = k.issues[0] ? `; still open: ${k.issues[0].text}` : "";
	const out = k.outside.find((o) => o.passed) ?? k.outside[0];
	const said = k.said[0];
	if (s && (k.level === "solid" || k.level === "familiar")) return answered(s) + open;
	if (out && k.level === "familiar") return outsidePlain(out, docTitle) + open;
	if (k.selfGraded && k.level === "familiar") return `you recalled it in ${k.selfGraded.reviews} review${k.selfGraded.reviews === 1 ? "" : "s"} you graded yourself${dayOf(k.selfGraded.at)}` + open;
	// A low claim ("heard of it", "the error analysis part I'm fuzzy about") is said as such, apart from "I know this".
	if (k.level === "claim" && said) return `${!said.words && said.level < 0.5 ? "you said you are unsure of it" : "you said so"}, not shown yet${said.words ? `: "${said.words}"` : ""}${dayOf(said.at)}`;
	if (s) return `${answered(s)}${s.right ? ", not yet enough to count" : ""}${open}`;
	if (said) return `you said it is new to you${dayOf(said.at)}`;
	if (out) return outsidePlain(out, docTitle);
	if (k.met.length) return "it came up in a session; never checked";
	return "nothing on record yet";
}

/** What the app will do about it, in their words. */
export const ASK_FOR_LEARNER: Record<Ask, string> = {
	never: "It won't ask you about this.",
	light: "At most one quick question, when it matters.",
	"if-needed": "It checks this quietly when a lesson rests on it.",
	yes: "It will ask before building on this.",
};

/** The label a consumer prints for a unit (the State block, the runbook probe line, first contact). */
export function levelTag(k: Pick<Knowledge, "level">): "held" | "familiar" | "said, not shown" | "not shown" {
	return k.level === "solid" ? "held" : k.level === "familiar" ? "familiar" : k.level === "claim" ? "said, not shown" : "not shown";
}
