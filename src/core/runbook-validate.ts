/**
 * validateRunbook (docs/LESSON_ARCHITECTURE.md 3.6): pure; problems in words, like validatePlan, so a planner can fix them.
 * An empty list means the runbook may be taught from.
 *
 * It checks what code can know for certain: that the parts are there and fit together (the hard parts, every step's and
 * lab's `for`, the good and poor results, the labs a show names, the pointers into the evidence, the minutes), and the few
 * objective limits of what a learner reads (no dates or countdowns, one question per message, nothing said about checking
 * them, the size of a say block). It never counts forms, kinds or questions per level and never judges prose by pattern
 * (10 Nov review, B4): when a coded quota meets the prompt's judgement, the quota wins, because it sends the plan back.
 */
import type { Runbook, Step } from "./contracts/runbook.ts";
import { matchesLogistics, matchesProbeTalk } from "./lesson-logistics.ts";

/** What a runbook may point at: the evidence pack's paths, URLs, commands and document ids. */
export interface RunbookEvidence {
	paths: readonly string[];
	urls: readonly string[];
	commands: readonly string[];
	docs: readonly string[];
}

export interface RunbookValidateOptions {
	/** The course plan's skill ids; without a plan, skills are concept names. */
	skillIds?: ReadonlySet<string>;
	/** Lab ids that exist in the lab library. */
	labLibrary?: ReadonlySet<string>;
	evidence?: RunbookEvidence;
	/** True when the machine profile meets a `where.needs`. */
	machineHas?: (need: string) => boolean;
	/** The block the runbook is prepared for, in minutes (default 45). */
	blockMinutes?: number;
	/** The lesson's prerequisites that learner.md shows with no evidence; undefined or empty: nothing has to be probed. */
	unprobed?: readonly string[];
	/** Multiple choice allowed (decision 9; default: only with misconception-coded options). */
	choiceAllowed?: boolean;
	/** Receives the problems that are only about wording (length, one question, logistics, probe talk): a plan whose problems are all of these is still a sound plan. */
	softOut?: Set<string>;
}

const MAX_SAY_LINES = 6;
const MAX_SAY_WORDS = 90;
const MAX_HARD = 3;
const MAX_PROBES_PER_STEP = 3;
const wordsOf = (t: string) => t.split(/\s+/).filter(Boolean).length;
const linesOf = (say: readonly string[]) => say.reduce((n, s) => n + s.split(/\r?\n/).filter((l) => l.trim()).length, 0);
/** A lesson holds at most about one step per this many minutes of its block: this session's small step, not the assignment. */
const MINUTES_PER_STEP = 8;
export const maxStepsFor = (blockMinutes: number) => Math.max(4, Math.ceil(blockMinutes / MINUTES_PER_STEP));

export function validateRunbook(rb: Runbook, opts: RunbookValidateOptions = {}): string[] {
	const problems: string[] = [];
	const add = (p: string) => problems.push(p);
	const soft = (p: string) => { problems.push(p); opts.softOut?.add(p); };
	const where = (s: Step) => `Step ${s.id} "${s.title}"`;
	const block = opts.blockMinutes ?? 45;

	// Where the difficulty is: one to three hard parts, and everything planned names the one it serves.
	const hardIds = new Set(rb.hard.map((h) => h.id));
	if (rb.hard.length < 1 || rb.hard.length > MAX_HARD) add(`A plan names one to three hard parts in "hard" (what is hard or unclear for this learner here, each with why); this one names ${rb.hard.length}.`);
	if (hardIds.size !== rb.hard.length) add(`Two hard parts share an id; each needs its own, because steps and labs name it in "for".`);
	const serves = (name: string, id: string | undefined) => {
		if (!id?.trim()) add(`${name} names no hard part in "for"; what serves none of them gets one plain sentence in a say, or is cut.`);
		else if (!hardIds.has(id)) add(`${name} names "${id}" in "for", which is not one of the hard parts (${[...hardIds].join(", ") || "none"}).`);
	};

	// Steps: at least one, this session's size, unique ids, real skills, each a move with its results.
	if (!rb.steps.length) add("A runbook has at least one step.");
	else if (rb.steps.length + (rb.outline?.length ?? 0) > maxStepsFor(block)) add(`This plan has ${rb.steps.length + (rb.outline?.length ?? 0)} steps for a ${block}-minute block (at most ${maxStepsFor(block)}): it covers more than one session. Plan only this session's small step of the work, merge or cut steps, and name the rest in one coarse line of "why".`);
	const seen = new Set<string>();
	for (const s of rb.steps) {
		if (seen.has(s.id)) add(`Two steps share the id "${s.id}"; step ids are unique because questions carry them as nodeId.`);
		seen.add(s.id);
		if (!s.skills.length) add(`${where(s)} names no skill.`);
		if (opts.skillIds) for (const k of s.skills) if (!opts.skillIds.has(k)) add(`${where(s)} names the skill "${k}", which is not in the course plan.`);
		serves(where(s), s.for);
		if (!s.activity?.instruction?.trim()) add(`${where(s)} has no activity.`);
		if (!s.good?.trim() || !s.poor?.trim()) add(`${where(s)} needs "good" (what a good result looks like, and how they can check it) and "poor" (the likely poor result, what it shows, and the move then).`);
	}

	// Stage 1 of a two-stage plan: the steps still to be written are named, each with a place, a size and the hard part it serves.
	if (rb.stage === "opening") {
		const named = new Set(rb.steps.map((s) => s.id));
		for (const o of rb.outline ?? []) {
			if (named.has(o.id)) add(`The outline step "${o.id}" shares its id with another step; ids are unique.`);
			named.add(o.id);
			serves(`The outline step ${o.id} "${o.title}"`, o.for);
			if (o.minutes <= 0) add(`The outline step ${o.id} has no minutes.`);
		}
	}

	// An urgent plan names the steps the conversation already covered; they must exist and some step must be left to teach.
	for (const id of rb.covered ?? []) if (!seen.has(id)) add(`covered names the step "${id}", which is not one of the steps.`);
	if (rb.covered?.length && rb.steps.length && rb.steps.every((s) => rb.covered!.includes(s.id))) add("covered holds every step; at least the last step must be left to teach.");

	// What a learner hears: the opening says something; no say block runs long; one question per message.
	const sayBlocks: [string, readonly string[]][] = [["The opening", rb.opening.say], ...rb.steps.map((s): [string, readonly string[]] => [where(s), s.say])];
	if (!rb.opening.say.some((x) => x.trim())) add("The opening has nothing to say.");
	for (const [name, say] of sayBlocks) {
		const lines = linesOf(say);
		const words = wordsOf(say.join(" "));
		if (lines > MAX_SAY_LINES) soft(`${name} says ${lines} lines; the limit is ${MAX_SAY_LINES}.`);
		if (words > MAX_SAY_WORDS) soft(`${name} says ${words} words; the limit is ${MAX_SAY_WORDS}.`);
		const asked = (say.join(" ").match(/\?/g) ?? []).length;
		if (asked > 1) soft(`${name} asks ${asked} questions; a message holds one.`);
	}

	// Logistics: dates, countdowns and step lists with minutes are never said in a lesson; the course page shows them.
	const learnerText: [string, string][] = [["The opening", rb.opening.say.join("\n")], ["The tie-together", rb.tieTogether ?? ""], ...rb.steps.map((s): [string, string] => [where(s), s.say.join("\n")])];
	for (const [name, text] of learnerText) if (matchesLogistics(text)) soft(`${name} holds logistics (a date, a countdown, a step list with minutes); lessons never say those, and the course page shows them.`);

	// Questions, where there are any: a worked answer each, and the interactive forms in the shape the question card needs.
	const items: [string, Runbook["endCheck"][number]][] = [...rb.steps.flatMap((s) => s.check.items.map((i): [string, typeof i] => [where(s), i])), ...rb.endCheck.map((i): [string, typeof i] => ["The end check", i])];
	for (const [name, i] of items) {
		if (opts.choiceAllowed && i.options !== undefined) {
			const n = i.options.length;
			if (i.form === "order" && (n < 3 || n > 7 || i.options.some((o) => !o.label.trim()))) add(`${name} has an order item ("${i.q.slice(0, 40)}") that needs 3 to 7 options, the steps in their true order, first to last.`);
			if (i.form === "point" && (!i.figure?.trim() || i.options.some((o) => !o.where?.trim()))) add(`${name} has a point item ("${i.q.slice(0, 40)}") that needs a figure to click on, and a "where" on every option naming its part of the figure.`);
			const drawn = i.options.filter((o) => o.picture?.trim()).length;
			if (drawn > 0 && drawn < n) add(`${name} has an item ("${i.q.slice(0, 40)}") where only some options have a picture; give every option a picture or none.`);
		}
		if (i.form === "choice" || i.options !== undefined) {
			const ok = opts.choiceAllowed && i.options?.length && i.options.every((o) => i.form === "order" || (o.misconception ?? "").trim());
			if (!ok) add(opts.choiceAllowed
				? `${name} has an item with options ("${i.q.slice(0, 40)}"); it needs at least one option, and every option names the wrong model that picks it ("correct" for the right one).`
				: `${name} has a ${i.form} item ("${i.q.slice(0, 40)}"); items are production questions, and choice only when every wrong option is a real misconception.`);
		}
		if (!i.expected?.trim()) add(`${name} has an item with no worked answer ("${i.q.slice(0, 40)}").`);
	}

	// Labs: each one named by a show exists, serves a hard part, says what words cannot give, and can be built and checked.
	const labIds = new Set(rb.labs.map((l) => l.id));
	for (const s of rb.steps) if (s.show?.lab && !labIds.has(s.show.lab.id)) add(`${where(s)} shows the lab "${s.show.lab.id}", which is not in the runbook's labs.`);
	if (rb.opening.show?.lab && !labIds.has(rb.opening.show.lab.id)) add(`The opening shows the lab "${rb.opening.show.lab.id}", which is not in the runbook's labs.`);
	for (const l of rb.labs) {
		serves(`The lab "${l.id}"`, l.for);
		// A lab earns its place (docs 5.0): it costs the learner the minutes to learn its controls and the build a risk, so the plan says what words cannot give.
		const why = (l.spec?.whyNotText ?? l.whyNotText ?? "").trim();
		if (!why) add(`The lab "${l.id}" does not say what the learner will see or find by driving it that words cannot give. Give it whyNotText, or, when a sentence can say it, remove the lab from labs and from every show that names it, and give those steps a non-lab activity.`);
		else if (l.spec && why.toLowerCase() === l.spec.discovery.trim().toLowerCase()) add(`The lab "${l.id}" repeats its discovery as its whyNotText; say what driving it shows that a sentence stating the discovery cannot.`);
		if (opts.labLibrary?.has(l.id)) continue;
		if (!l.spec) add(`The lab "${l.id}" is neither in the library nor given a spec.`);
		else {
			if (l.spec.truth.length < 2) add(`The lab "${l.id}" has ${l.spec.truth.length} hand-worked truth case${l.spec.truth.length === 1 ? "" : "s"}; at least 2.`);
			if (!(l.spec.gates?.length) && !rb.steps.some((s) => s.show?.lab?.id === l.id && s.activity.predictFirst?.trim())) add(`The lab "${l.id}" has no way to commit a prediction: give it a gate in the lab or a predictFirst on the step that shows it.`);
		}
	}

	// Pointers: every path, address, command and document comes from the evidence pack.
	const ev = opts.evidence;
	const pointers: [string, "paths" | "urls" | "commands" | "docs", string | undefined][] = [];
	for (const [name, a] of [["The opening", rb.opening.activity], ...rb.steps.map((s): [string, Step["activity"]] => [where(s), s.activity])] as [string, Step["activity"]][]) {
		pointers.push([name, "paths", a.where?.path], [name, "urls", a.where?.url], [name, "commands", a.where?.command]);
	}
	for (const f of rb.facts) pointers.push(["A fact", "docs", f.doc], ["A fact", "paths", f.path], ["A fact", "urls", f.url]);
	if (ev) for (const [name, kind, value] of pointers) if (value && !ev[kind].some((e) => e === value || value.includes(e) || e.includes(value))) add(`${name} points at ${kind === "docs" ? "the document" : kind === "paths" ? "the path" : kind === "urls" ? "the address" : "the command"} "${value}", which is not in the evidence pack; never invent one.`);
	if (opts.machineHas) {
		for (const s of rb.steps) {
			const need = s.activity.where?.needs;
			if (need && !opts.machineHas(need) && !s.show?.lab) add(`${where(s)} needs ${need} on their machine, which the machine profile does not show, and offers no in-app alternative.`);
		}
	}

	// Minutes: the core fits the block, and the core steps add up to it.
	const core = rb.steps.filter((s) => s.core).reduce((n, s) => n + s.minutes, 0) + (rb.outline ?? []).reduce((n, o) => n + o.minutes, 0);
	if (rb.minutes.core > block) add(`The core is ${rb.minutes.core} minutes but the block is ${block}.`);
	if (Math.abs(core - rb.minutes.core) > 5) add(`The core steps add up to ${core} minutes but the runbook says ${rb.minutes.core}; they must agree within 5.`);

	// Probing lives inside the activities (docs 10.5): a few tagged items, never a block of them, never phrased about the learner.
	for (const s of rb.steps) {
		const tagged = s.check.items.filter((i) => i.probes?.length).length;
		if (tagged > MAX_PROBES_PER_STEP) add(`${where(s)} tags ${tagged} items as probes; a few are woven into the activity, never a block of probe questions (at most ${MAX_PROBES_PER_STEP}).`);
	}
	const want = (opts.unprobed ?? []).map((u) => u.toLowerCase());
	if (want.length && rb.steps.length) {
		const got = new Set(rb.steps.flatMap((s) => s.check.items.flatMap((i) => i.probes ?? [])).map((u) => u.toLowerCase()));
		if (!want.some((u) => got.has(u))) add(`learner.md shows prerequisites with no evidence (${want.slice(0, 3).join(", ")}), and no item probes any of them. Tag an item of an early step with \`probes\`, inside its normal activity, for up to three.`);
	}
	const probeText: [string, string][] = [...learnerText, ...rb.steps.flatMap((s): [string, string][] => [[`${where(s)} activity`, s.activity.instruction], ...s.check.items.map((i, n): [string, string] => [`${where(s)} item ${n + 1}`, i.q])])];
	for (const [name, text] of probeText) if (matchesProbeTalk(text)) soft(`${name} talks about checking or quoting the learner ("you said you…", "prove it", "let's see how much you know"); probing is invisible: ask about the case on screen, never about them.`);

	return problems;
}
