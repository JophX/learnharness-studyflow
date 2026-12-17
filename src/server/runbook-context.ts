/**
 * The step card (docs/LESSON_ARCHITECTURE.md 4.1): the one part a runbook adds to the session context, at most 1,800
 * tokens. It holds ONE step, never the whole runbook, because session context is re-sent on every turn: the goal, the hard
 * part the step serves, its move with what a good and a poor result look like, the questions and facts it has, and what
 * comes next. It carries no dates: the runbook is validated against logistics, and the card never reads the course plan
 * or StudyFlow. Lines the State block reads (core/session-state.ts): "Now:", "OPENING (", "Owner:", "Plan left:", "HELP from".
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import { HELP_RUNGS, LESSON_PLAN_HEADING, type CheckItem, type Fact, type Runbook, type RunbookState, type Step } from "../core/contracts/runbook.ts";
import { RUNG_NAMES } from "../core/assistance.ts";
import { lessonTurnState } from "../core/lesson-turn.ts";
import { lastLearnerWords } from "../core/start-studying.ts";
import { estimateTokens } from "../core/context-pack.ts";
import { runbookDoctrine } from "../agent/prompt-segments.ts";
import { readRunbookByKey, splitKey, usableRunbook } from "../store/runbooks.ts";
import { learnerModel } from "./learner-model.ts";

export const CARD_MAX_TOKENS = 1800;

/** A fresh state: at the first step, nothing done. */
export function initialRunbookState(rb: Runbook, now: Date = new Date()): RunbookState {
	return { key: rb.key, version: rb.version, at: rb.steps[0]?.id ?? "", levels: {}, done: [], skipped: [], branches: [], detours: [], stepStartedAt: now.toISOString() };
}

const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);
const oneLine = (t: string) => t.replace(/\s+/g, " ").trim();
const say = (lines: readonly string[], n: number) => clip(lines.map(oneLine).join(" | "), n);

/** What the teacher must pass to a tool is printed in the tool's own form (lab_open takes labId and scenario; review B2). */
function showLine(show: Step["show"], n: number): string | undefined {
	if (!show) return undefined;
	const where = show.lab ? `Lab → lab_open labId "${show.lab.id}"${show.lab.scenario ? ` scenario "${show.lab.scenario}"` : ""}` : show.code ? `Code: ${oneLine(show.code)}` : show.figure ? `Figure: ${oneLine(show.figure)}` : "";
	return clip(`SHOW: ${where ? `${where}. ` : ""}If it fails: ${oneLine(show.fallback)}`, n);
}

function activityLine(a: Step["activity"], n: number): string {
	const w = a.where;
	const at = w ? ` [${[w.place, w.path, w.url, w.command && `run: ${w.command}`].filter(Boolean).join(", ")}]${w.place === "machine" && w.command ? " (give it with the task tool: kind run, this command, lookFor from the good result)" : ""}` : "";
	return clip(`DO (${a.kind}, ${a.timeboxMin} min): ${oneLine(a.instruction)}${at}${a.predictFirst ? ` Predict first: ${oneLine(a.predictFirst)}` : ""} Report back: ${oneLine(a.deliverable)}`, n);
}

/** One hard part as a line: its id, what is hard, and why for this learner. Plans before prompt version 8 have none. */
function hardOf(rb: Runbook, id: string | undefined, n: number): string | undefined {
	const h = (rb.hard ?? []).find((x) => x.id === id);
	return h ? clip(`${h.id}: ${oneLine(h.what)} (why: ${oneLine(h.why)})`, n) : undefined;
}

/** The planned questions, in order: a choice, pick or order item shows its options (the teacher asks it as planned); a figure is what to draw beside it. */
function askItems(items: readonly CheckItem[], per: number, qMax: number): string {
	const opt = (i: CheckItem, o: NonNullable<CheckItem["options"]>[number]) => `${clip(oneLine(o.label), 40)}${i.form === "point" && o.where ? `@${clip(oneLine(o.where), 30)}` : ""}${o.picture ? `=[${clip(oneLine(o.picture), 40)}]` : ""}`;
	// An order item lists its steps in the true order (the dock shuffles); a point item says where each option sits; a picture option says what to draw.
	const extra = (i: CheckItem) => `${i.options?.length ? ` ${i.form === "order" ? "order (true order, ask as form order)" : "options"}: ${i.options.map((o) => opt(i, o)).join(i.form === "order" ? " > " : " / ")}` : ""}${i.figure ? ` [draw: ${clip(oneLine(i.figure), Math.min(90, qMax))}]` : ""}`;
	return items.slice(0, per).map((i) => `${i.level ? `${i.level} ` : ""}${i.form} "${clip(oneLine(i.q), qMax)}"${extra(i)} = ${clip(oneLine(i.expected), 90)}`).join(" | ");
}

/** What the material says, each with where, so the teacher tells it as the material's and never as shared ground. */
function factsLine(facts: readonly Fact[], n: number): string | undefined {
	if (!facts.length) return undefined;
	const one = (f: Fact) => {
		const at = [f.doc, f.path, f.url, f.at].filter(Boolean).join(", ");
		return `${oneLine(f.fact)}${at ? ` (${at})` : ""}`;
	};
	return clip(`FACTS (the material's, with where): ${facts.map(one).join(" · ")}`, n);
}

/** Who does the work on this step (docs/LESSON_ARCHITECTURE.md 14): the decision that is theirs, the ladder, a planned stumble. */
function workLines(step: Step, n: number): string[] {
	const out: string[] = [];
	const d = step.decision;
	if (d?.options.length) out.push(clip(`DECIDE (theirs; if their message already makes the choice, take it (confirm in a clause) and go on, never lay the options out again; otherwise ask their take first, then name these options by what each means, only these; never choose for them; a [poor] note is for the debrief after they chose and tried, never said before): ${oneLine(d.what)}. ${d.options.map((o) => `${oneLine(o.option)}: ${oneLine(o.means)}${o.poor ? ` [poor: ${oneLine(o.poor)}]` : ""}`).join(" / ")}`, n));
	if (step.help || step.ladder?.length) {
		const from = step.help ? RUNG_NAMES[Math.max(0, HELP_RUNGS.indexOf(step.help))] : RUNG_NAMES[0];
		out.push(clip(`HELP from ${from} (higher when "Help starts at" is higher), up one rung at a time${step.ladder?.length ? `: ${step.ladder.map((l, i) => `${i + 1}) ${oneLine(l)}`).join(" ")}` : ""}`, n));
	}
	if (step.stumble) out.push(clip(`STUMBLE (only while room and load allow): let them ${oneLine(step.stumble.trap)}. Debrief: ${oneLine(step.stumble.debrief)}${step.stumble.backTo ? ` Then back to ${step.stumble.backTo}.` : ""}`, Math.round(n * 0.7)));
	return out;
}

interface CardLimits { say: number; result: number; faq: number; per: number; q: number; faqN: number; facts: number }
const LIMITS: CardLimits[] = [
	{ say: 700, result: 320, faq: 220, per: 4, q: 160, faqN: 2, facts: 600 },
	{ say: 500, result: 260, faq: 160, per: 3, q: 120, faqN: 2, facts: 420 },
	{ say: 380, result: 200, faq: 120, per: 2, q: 90, faqN: 1, facts: 300 },
	{ say: 260, result: 160, faq: 0, per: 1, q: 70, faqN: 0, facts: 200 },
	{ say: 160, result: 120, faq: 0, per: 1, q: 50, faqN: 0, facts: 0 },
];

export interface CardExtras {
	/** What they actually did in the lab, one to three lines (P5). */
	trace?: string;
	/** Measured signals, one line (P5). */
	signals?: string;
	/** The prerequisites this step's items probe and what the ledger holds on each (docs 10.5); acted on, never mentioned. */
	probe?: string;
	/** The plan was not written on anything they showed (core/opening-facts.ts planFact): its opening is material, not the start. */
	unfitted?: boolean;
	/** Retain and probe moves the agenda has due today, for the end check (docs 10 integration). */
	due?: string;
}

/** The card of a step stage 1 named and the next-step preparer has not written yet: the teacher teaches this turn from the goal, the hard part and the title. */
function unpreparedCard(rb: Runbook, o: NonNullable<Runbook["outline"]>[number], ahead: readonly { id: string; title: string; minutes: number }[]): string {
	const lines = [LESSON_PLAN_HEADING];
	if (rb.goal?.trim()) lines.push(clip(`GOAL: ${oneLine(rb.goal)}`, 200));
	const forLine = hardOf(rb, o.for, 260);
	lines.push(`Now: ${o.id} "${o.title}" (${o.minutes} min).${forLine ? ` For ${forLine}.` : ""}`);
	if (o.owner) lines.push(`Owner: ${o.owner}`);
	lines.push(`Plan left: ${1 + ahead.length} step${ahead.length ? "s" : ""}, about ${o.minutes + ahead.reduce((n, s) => n + (s.minutes || 0), 0)} min.`);
	lines.push("This step is still being prepared and its full card arrives with your next turn: teach it now from the goal, the hard part it serves and its title, in the same moves, and let them do the work.");
	if (ahead.length) lines.push(clip(`Next: ${ahead.map((s) => `${s.id} ${s.title}`).join(", ")}.`, 300));
	return lines.join("\n");
}

/** A plan that landed mid-lesson was written without the conversation: the conversation (its open question, what it promised) outranks the step's script. */
export const LATE_PLAN_LINE = "ADOPTED MID-LESSON: this plan was written while you were already teaching. Your last message and anything you promised or asked in it stand. If a question to the learner is open, their answer comes first; carry on from it, never restart this step, re-ask, or do what you said you would not (a list, an answer). Use the step to shape what comes after their answer.";

/** The step card as text, shrunk step by step until it fits CARD_MAX_TOKENS. `opening`: no teacher message yet, so the card is the opening. */
export function stepCard(rb: Runbook, state: RunbookState, opts: { opening?: boolean; /** A mock-exam plan: the steps and their items, with no opening, first move or "no quiz" framing. */ exam?: boolean } & CardExtras = {}): string {
	const gone = new Set([...state.done, ...state.skipped]);
	// Steps stage 1 only named (server/lesson-plan/next-step.ts writes them in full, one at a time) come after the prepared ones.
	const named = (rb.outline ?? []).filter((o) => !gone.has(o.id)).map((o) => ({ id: o.id, title: o.title, core: true, minutes: o.minutes }));
	const onNamed = rb.outline?.find((o) => o.id === state.at && !rb.steps.some((s) => s.id === o.id));
	if (onNamed && !opts.opening) return unpreparedCard(rb, onNamed, named.filter((n) => n.id !== onNamed.id));
	const idx = Math.max(0, rb.steps.findIndex((s) => s.id === state.at));
	const step = rb.steps[idx];
	if (!step) return "";
	const ahead = [...rb.steps.slice(idx + 1).filter((s) => !gone.has(s.id)), ...named];
	const last = `none, this is the last step: ${rb.tieTogether?.trim() ? `close with where this leaves them and the next step as theirs to choose (${oneLine(rb.tieTogether)})` : "tie it together"}`;
	const nextLine = (n: number) => clip(`Next: ${[...ahead.filter((s) => s.core).map((s) => `${s.id} ${s.title}`), ...(ahead.some((s) => !s.core) ? ["stretch: " + ahead.filter((s) => !s.core).map((s) => `${s.id} ${s.title}`).join(", ")] : [])].join(" · ") || last}`, n);
	const build = (L: CardLimits): string => {
		const lines: string[] = [LESSON_PLAN_HEADING];
		if (rb.goal?.trim()) lines.push(clip(`GOAL: ${oneLine(rb.goal)}`, 200));
		if (opts.opening) {
			const hard = (rb.hard ?? []).map((h) => hardOf(rb, h.id, 220)).filter(Boolean);
			if (hard.length) lines.push(`HARD (where this lesson spends its time): ${hard.join(" · ")}`);
			// Whether the plan's way in is the start or only material is a fact (the plan's fit), never a flag set from their words.
			if (opts.unfitted) {
				lines.push(
					`OPENING (the plan's way in, prepared before anything was known of their level: material for once you know where they are, not the start): ${rb.lesson.title}.`,
					`SAY: ${say(rb.opening.say, Math.min(L.say, 320))}`,
				);
				const sh = showLine(rb.opening.show, 200);
				if (sh) lines.push(sh);
				lines.push(`Then: ${step.id} "${step.title}" (${step.minutes} min), pitched at what they show.`, nextLine(300));
				return lines.join("\n");
			}
			lines.push(
				`OPENING (the plan's way in, fitted to what they showed): ${rb.lesson.title}.`,
				`SAY: ${say(rb.opening.say, L.say)}`,
			);
			const sh = showLine(rb.opening.show, 320);
			if (sh) lines.push(sh);
			lines.push(activityLine(rb.opening.activity, 380), `After it: ${step.id} "${step.title}" (${step.minutes} min).`, nextLine(300));
			return lines.join("\n");
		}
		const forLine = hardOf(rb, step.for, 260);
		lines.push(`Now: ${step.id} "${step.title}" (${step.minutes} min).${forLine ? ` For ${forLine}.` : ""}`);
		if (state.late?.at === state.at) lines.push(LATE_PLAN_LINE);
		const owner = (step as { owner?: unknown }).owner;
		if (owner === "theirs" || owner === "together" || owner === "mine") lines.push(`Owner: ${owner}`);
		const left = [step, ...ahead.filter((s) => s.core)];
		lines.push(`Plan left: ${left.length} step${left.length === 1 ? "" : "s"}, about ${left.reduce((n, s) => n + (s.minutes || 0), 0)} min.`);
		lines.push(`Skills: ${clip(step.skills.join(", "), 120)}.`);
		if (opts.probe) lines.push(`Probe: ${clip(oneLine(opts.probe), 220)}`);
		if (step.say?.some((x) => x.trim())) lines.push(`SAY: ${say(step.say, L.say)}`);
		const sh = showLine(step.show, 320);
		if (sh) lines.push(sh);
		lines.push(activityLine(step.activity, 380), ...workLines(step, L.say));
		if (step.good?.trim()) lines.push(clip(`GOOD: ${oneLine(step.good)}`, L.result));
		if (step.poor?.trim()) lines.push(clip(`POOR: ${oneLine(step.poor)}`, L.result));
		const items = step.check?.items ?? [];
		if (items.length) lines.push(`ASK (tag nodeId "${step.id}"${opts.exam ? "" : "; once their experience has landed, when a wrong answer would tell you something"}): ${askItems(items, L.per, L.q)}`);
		if (L.faqN && step.faq?.length) lines.push(`Likely side questions: ${step.faq.slice(0, L.faqN).map((f) => `"${clip(oneLine(f.q), 90)}" → ${clip(oneLine(f.a), L.faq)}`).join(" · ")}`);
		const facts = L.facts ? factsLine(rb.facts ?? [], L.facts) : undefined;
		if (facts) lines.push(facts);
		lines.push(nextLine(300));
		if (opts.trace) lines.push(`In the lab: ${clip(oneLine(opts.trace), 300)}`);
		if (opts.due && !ahead.some((x) => x.core)) lines.push(`Due today: ${clip(oneLine(opts.due), 200)}`);
		if (opts.signals) lines.push(`Signals: ${clip(oneLine(opts.signals), 200)}`);
		return lines.join("\n");
	};
	let text = build(LIMITS[0]!);
	for (let i = 1; i < LIMITS.length && estimateTokens(text) > CARD_MAX_TOKENS; i++) text = build(LIMITS[i]!);
	return text;
}

/** The runbook for a chat: its saved state's key, else the lesson's own (the folder is the course, the lesson the id). */
export function runbookFor(record: Pick<ChatRecord, "folder" | "lesson" | "runbook">): Runbook | null {
	if (record.runbook) return readRunbookByKey(record.runbook.key);
	return record.folder && record.lesson ? usableRunbook(record.folder, record.lesson) : null;
}

/**
 * The probe line for a step: each prerequisite its items probe, with what the learner model holds of it, from any course, check or
 * lesson (held, familiar, claimed and not shown, or not shown yet, with the plain why).
 */
export function probeLineFor(folder: string | undefined, rb: Runbook, stepId: string): string | undefined {
	const step = rb.steps.find((x) => x.id === stepId);
	const units = [...new Set((step?.check?.items ?? []).flatMap((i) => i.probes ?? []))].slice(0, 2);
	if (!step || !units.length) return undefined;
	const model = learnerModel();
	const parts = units.map((u) => {
		const k = model.about([u], folder)[0]!;
		const status = k.level === "solid" ? `already held: ${k.why}; one light item at most` : k.level === "claim" ? "claimed, not shown" : k.level === "familiar" ? `familiar: ${k.why}` : k.shown ? `not shown yet: ${k.why}` : "no evidence";
		return `${u} (${status.length > 160 ? `${status.slice(0, 159)}…` : status})`;
	});
	return `${parts.join(", ")}; the step's items tagged for it are part of the activity, ask them as such.`;
}

/** The session-context part for a chat with a runbook: the doctrine (teacher/15-runbook.md) and the step card; undefined without one. */
export function runbookContextFor(record: Pick<ChatRecord, "folder" | "lesson" | "runbook" | "messages"> & { exam?: boolean }, switches: Record<string, boolean> = {}, extras: { due?: string; trace?: string; unfitted?: boolean } = {}): string | undefined {
	const rb = runbookFor(record);
	if (!rb || !splitKey(rb.key)) return undefined;
	const state = record.runbook ?? initialRunbookState(rb);
	// The opening is still to be said when nothing has reached the learner since the lesson started (one reading of that,
	// lessonTurnState, shared with the "This turn" note and the delivery guard); a resumed position has had its opening.
	// A mock exam has no opening to say: the purpose doctrine carries how it begins, the card only its steps and items.
	const opening = !record.exam && !state.done.includes("opening") && lessonTurnState(record.messages).opening;
	const probe = opening ? undefined : probeLineFor(record.folder, rb, state.at);
	const unfitted = opening && extras.unfitted === true;
	const card = stepCard(rb, state, { opening, ...(record.exam ? { exam: true } : {}), ...(unfitted ? { unfitted } : {}), ...(probe ? { probe } : {}), ...(extras.due ? { due: extras.due } : {}), ...(extras.trace ? { trace: extras.trace } : {}) });
	const rules = runbookDoctrine(switches);
	return [rules, card].filter(Boolean).join("\n\n") || undefined;
}
