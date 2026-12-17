/**
 * What a planner submits is untyped JSON. `completeRunbook` fills the optional lists, `runbookShapeProblems` says in words
 * what is missing or of the wrong type (so validateRunbook never meets an undefined), `lessonIdForTopic` names a topic's lesson.
 * Pure.
 */
import { HELP_RUNGS, LEVELS, STEP_OWNERS } from "./contracts/runbook.ts";
import { blockLabel } from "./block-title.ts";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isStrs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The one place the option shape is worded; the planner prompt states the same object (tests/lesson-plan-prompt.test.ts keeps them together). */
export const OPTION_SHAPE = "{ label, misconception, where?, picture? }";

const ACTIVITY_KINDS = ["lab", "predict", "write-code", "run-code", "open-web", "local-look", "decide", "worked", "by-hand", "teach-back"];
const FORMS = ["trace", "predict", "number", "explain", "write", "spot-bug", "choice", "pick", "point", "order"];

/** "t-" and a short ASCII slug of the topic: the lesson id of a topic runbook ("OpenGL pipeline and GLFW" -> "t-opengl-pipeline-and-glfw"). */
export function lessonIdForTopic(topic: string): string {
	const slug = topic.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
	return `t-${slug || "lesson"}`;
}

/**
 * The lesson id of a StudyFlow block's plan: the block's step as a person reads it ("Deep Work · MB: Assignment 2-
 * Scientific papers (10p): Paper selection" -> "t-paper-selection"). The plan prepared ahead for a block (T2) and the lesson
 * that serves the block or its task share it, whatever words the session was started with (10 Nov: one task had three plan
 * ids, from the block, from the start's topic and from a later title).
 */
export const blockLessonId = (blockTitle: string, course: string): string => lessonIdForTopic(blockLabel(blockTitle, course).title);

/** The same id from the task's own title, which StudyFlow writes without the block's kind and course ("Assignment 2-
 *  Scientific papers (10p): Paper selection" in MB -> "t-paper-selection"). */
export const taskLessonId = (taskTitle: string, course: string): string => blockLessonId(course ? `${course}: ${taskTitle}` : taskTitle, course);

/** One option as a planner may write it (a bare string, null for an absent field) made into { label, misconception, where?, picture? }:
 *  wire-format noise is healed here, never sent back as a ten-thousand-token rewrite. What is truly missing is left for the checks to name. */
function healOption(o: unknown): unknown {
	if (typeof o === "string") return { label: o, misconception: "" };
	if (!isObj(o)) return o;
	const out: Record<string, unknown> = { ...o, misconception: o.misconception ?? "" };
	for (const k of ["where", "picture"]) if (out[k] === null || out[k] === "") delete out[k];
	return out;
}
const healItems = (items: unknown): unknown => (Array.isArray(items) ? items.map((i) => (isObj(i) && Array.isArray(i.options) ? { ...i, options: i.options.map(healOption) } : i)) : items);

/** The submitted object with every optional list present: a step without questions, say lines or side questions gets empty
 *  ones, so a plan holds only what a hard part needs. Does not copy deeply; only fills. */
export function completeRunbook(raw: unknown): Record<string, unknown> {
	const rb: Record<string, unknown> = isObj(raw) ? { ...raw } : {};
	if (Array.isArray(rb.endCheck)) rb.endCheck = healItems(rb.endCheck);
	for (const k of ["facts", "endCheck", "labs"]) if (rb[k] === undefined) rb[k] = [];
	if (rb.stage === "opening" && rb.outline === undefined) rb.outline = [];
	if (Array.isArray(rb.labs)) rb.labs = rb.labs.map((l) => (isObj(l) && l.scenarios === undefined ? { ...l, scenarios: [] } : l));
	if (Array.isArray(rb.steps)) {
		rb.steps = rb.steps.map((s) => {
			if (!isObj(s)) return s;
			const check = s.check === undefined ? { items: [] } : isObj(s.check) ? { ...s.check, items: healItems(s.check.items ?? []) } : s.check;
			return { ...s, say: s.say ?? [], faq: s.faq ?? [], check };
		});
	}
	return rb;
}

function activityProblems(a: unknown, where: string, out: string[]): void {
	if (!isObj(a)) { out.push(`${where}: "activity" must be an object.`); return; }
	if (!isStr(a.kind)) out.push(`${where}: activity.kind must be a short name for the activity (for example ${ACTIVITY_KINDS.join(", ")}, or anything that fits).`);
	if (!isStr(a.instruction)) out.push(`${where}: activity.instruction must be a non-empty string.`);
	if (!isNum(a.timeboxMin)) out.push(`${where}: activity.timeboxMin must be a number.`);
	if (!isStr(a.deliverable)) out.push(`${where}: activity.deliverable must be a non-empty string.`);
	if (a.where !== undefined && !isObj(a.where)) out.push(`${where}: activity.where must be an object.`);
}

function itemProblems(items: unknown, where: string, out: string[]): void {
	if (!Array.isArray(items)) { out.push(`${where}: must be a list of items.`); return; }
	items.forEach((i, n) => {
		if (!isObj(i)) { out.push(`${where}[${n}] must be an object.`); return; }
		if (i.level !== undefined && !LEVELS.includes(i.level as never)) out.push(`${where}[${n}].level, when given, must be L1, L2, L3 or L4.`);
		if (!isStr(i.form)) out.push(`${where}[${n}].form must name the kind of item (for example ${FORMS.join(", ")}, or anything that fits).`);
		if (!isStr(i.q)) out.push(`${where}[${n}].q must be a string.`);
		if (i.probes !== undefined && !isStrs(i.probes)) out.push(`${where}[${n}].probes must be a list of strings (the prerequisites this item probes).`);
		if (!isStr(i.expected)) out.push(`${where}[${n}].expected must be the worked answer, a string.`);
		if (i.options !== undefined) {
			if (!Array.isArray(i.options)) out.push(`${where}[${n}].options must be ${OPTION_SHAPE}.`);
			else i.options.forEach((o, k) => {
				if (!isObj(o) || !isStr(o.label)) out.push(`${where}[${n}].options[${k}] must be an object ${OPTION_SHAPE}; "label" is the option's text.`);
				else if (typeof o.misconception !== "string" || (o.where !== undefined && !isStr(o.where)) || (o.picture !== undefined && !isStr(o.picture))) out.push(`${where}[${n}].options[${k}] ("${o.label.slice(0, 30)}"): misconception, where and picture must be strings (leave where and picture out when unused).`);
			});
		}
		if (i.figure !== undefined && !isStr(i.figure)) out.push(`${where}[${n}].figure must be a string: what to draw beside the question.`);
	});
}

function showProblems(s: unknown, where: string, out: string[]): void {
	if (s === undefined) return;
	if (!isObj(s)) { out.push(`${where}: "show" must be an object.`); return; }
	if (!isStr(s.fallback)) out.push(`${where}: show.fallback must be a string.`);
	if (s.lab !== undefined && !(isObj(s.lab) && isStr(s.lab.id) && isStr(s.lab.path))) out.push(`${where}: show.lab must be { id, scenario?, path }.`);
}

/** Missing or mistyped fields, in words; empty when validateRunbook can run on it. */
export function runbookShapeProblems(raw: unknown): string[] {
	const out: string[] = [];
	if (!isObj(raw)) return ["The runbook must be one JSON object."];
	const rb = raw;
	if (!isObj(rb.lesson) || !isStr(rb.lesson.id) || !isStr(rb.lesson.title) || !isStrs(rb.lesson.skills)) out.push('"lesson" must be { id, title, skills: [...] }.');
	if (!isStr(rb.why)) out.push('"why" must be a string.');
	if (!isStr(rb.goal)) out.push('"goal" must be a string.');
	if (!Array.isArray(rb.hard) || !rb.hard.every((h) => isObj(h) && isStr(h.id) && isStr(h.what) && isStr(h.why))) out.push('"hard" must be a list of { id, what, why }: the one to three things that are hard for this learner here, each with why.');
	// 12 Nov opening policy (item 4): a level or an assumption the planner states is a guess, not evidence; only the hooks remain (older plans may still carry the two).
	if (!isObj(rb.pitch) || !isStrs(rb.pitch.hooks)) out.push('"pitch" must be { hooks: [...] }.');
	if (!isObj(rb.minutes) || !isNum(rb.minutes.core) || !isNum(rb.minutes.full)) out.push('"minutes" must be { core: number, full: number }.');
	if (rb.tieTogether !== undefined && !isStr(rb.tieTogether)) out.push('"tieTogether", when given, must be a string.');
	if (rb.covered !== undefined && !isStrs(rb.covered)) out.push('"covered" must be a list of step ids.');
	if (rb.stage !== undefined && rb.stage !== "opening" && rb.stage !== "full") out.push('"stage", when given, must be "opening" (the opening and the first step in full, the rest in "outline") or "full".');
	if (rb.outline !== undefined) {
		if (rb.stage !== "opening") out.push('"outline" belongs to a plan with stage "opening"; a full plan has every step in "steps".');
		else if (!Array.isArray(rb.outline) || !rb.outline.every((o) => isObj(o) && isStr(o.id) && isStr(o.title) && isStr(o.for) && isNum(o.minutes) && (o.owner === undefined || STEP_OWNERS.includes(o.owner as never)) && (o.parent === undefined || isStr(o.parent)))) out.push('"outline" must be a list of { id, title, for (the hard part it serves), minutes, owner?, parent? }: the steps after the first, named and not written yet.');
	}

	if (!isObj(rb.opening) || !isStrs(rb.opening.say)) out.push('"opening" must be { say: [...], show?, activity }.');
	else { showProblems(rb.opening.show, "opening", out); activityProblems(rb.opening.activity, "opening", out); }

	if (!Array.isArray(rb.steps)) out.push('"steps" must be a list.');
	else rb.steps.forEach((s, n, all) => {
		if (!isObj(s)) { out.push(`steps[${n}] must be an object.`); return; }
		const w = `steps[${n}] (${String(s.id ?? "?")})`;
		if (!isStr(s.id) || !isStr(s.title)) out.push(`${w}: id and title are required.`);
		if (!isStr(s.for)) out.push(`${w}: "for" must name the hard part this step serves (an id from "hard").`);
		if (s.owner !== undefined && !STEP_OWNERS.includes(s.owner as never)) out.push(`${w}: owner, when given, must be one of ${STEP_OWNERS.join(", ")}.`);
		if (!isStrs(s.skills)) out.push(`${w}: skills must be a list of strings.`);
		if (!isNum(s.minutes) || typeof s.core !== "boolean") out.push(`${w}: minutes (number) and core (true or false) are required.`);
		if (!["low", "medium", "high"].includes(String(s.load))) out.push(`${w}: load must be low, medium or high.`);
		if (!isStrs(s.say)) out.push(`${w}: say, when given, must be a list of strings.`);
		showProblems(s.show, w, out);
		activityProblems(s.activity, w, out);
		if (!isStr(s.good) || !isStr(s.poor)) out.push(`${w}: good and poor are required strings: what a good result looks like and how they can check it, and the likely poor result with what it shows and the move then.`);
		if (!isObj(s.check)) out.push(`${w}: check, when given, must be { items: [...] }.`);
		else itemProblems(s.check.items, `${w}.check.items`, out);
		if (!Array.isArray(s.faq) || !s.faq.every((f) => isObj(f) && isStr(f.q) && isStr(f.a))) out.push(`${w}: faq must be a list of { q, a }.`);
		helpProblems(s, w, out, new Set([...all, ...(Array.isArray(rb.outline) ? rb.outline : [])].map((x) => (isObj(x) ? x.id : undefined)).filter(isStr)));
	});

	itemProblems(rb.endCheck, "endCheck", out);
	if (!Array.isArray(rb.labs) || !rb.labs.every((l) => isObj(l) && isStr(l.id) && Array.isArray(l.scenarios))) out.push('"labs" must be a list of { id, for, spec?, whyNotText?, scenarios: [...] }.');
	else for (const l of rb.labs as Record<string, unknown>[]) {
		if (l.spec !== undefined) out.push(...labSpecShapeProblems(l.spec, String(l.id)));
		if (l.for !== undefined && !isStr(l.for)) out.push(`Lab "${String(l.id)}": for must be a string (an id from "hard").`);
		if (l.whyNotText !== undefined && typeof l.whyNotText !== "string") out.push(`Lab "${String(l.id)}": whyNotText must be a string.`);
	}
	if (!Array.isArray(rb.facts) || !rb.facts.every((f) => isObj(f) && isStr(f.fact) && ["doc", "path", "url", "at"].every((k) => f[k] === undefined || isStr(f[k])))) out.push('"facts" must be a list of { fact, doc?, path?, url?, at? }.');
	return out;
}

/** Who does the work (docs/LESSON_ARCHITECTURE.md 14): the step's optional parent, help, ladder, decision and stumble, when given. */
function helpProblems(s: Record<string, unknown>, w: string, out: string[], ids: ReadonlySet<string>): void {
	if (s.parent !== undefined && (!isStr(s.parent) || s.parent === s.id || !ids.has(s.parent))) out.push(`${w}: parent must be the id of another step (the coarser step this one breaks down).`);
	if (isObj(s.stumble) && s.stumble.backTo !== undefined && (!isStr(s.stumble.backTo) || !ids.has(s.stumble.backTo))) out.push(`${w}: stumble.backTo must be the id of a step.`);
	if (s.help !== undefined && !HELP_RUNGS.includes(s.help as never)) out.push(`${w}: help must be one of ${HELP_RUNGS.join(", ")}.`);
	if (s.ladder !== undefined && (!isStrs(s.ladder) || s.ladder.length < 2 || s.ladder.length > 4 || !s.ladder.every(isStr))) out.push(`${w}: ladder must be 2 to 4 lines, from a question that turns attention to the step shown on a similar case.`);
	if (s.decision !== undefined) {
		const d = s.decision;
		const ok = isObj(d) && isStr(d.what) && Array.isArray(d.options) && d.options.length >= 2 && d.options.length <= 5
			&& d.options.every((o) => isObj(o) && isStr(o.option) && isStr(o.means) && (o.poor === undefined || isStr(o.poor)));
		if (!ok) out.push(`${w}: decision must be { what, options: [ { option, means, poor? } ] } with 2 to 5 options.`);
	}
	if (s.stumble !== undefined && !(isObj(s.stumble) && isStr(s.stumble.trap) && isStr(s.stumble.debrief))) out.push(`${w}: stumble must be { trap, debrief }.`);
}

/** The lab spec fields the builder and the truth check rely on. */
export function labSpecShapeProblems(spec: unknown, id: string): string[] {
	const out: string[] = [];
	const w = `Lab "${id}"`;
	if (!isObj(spec)) return [`${w}: spec must be an object.`];
	for (const k of ["id", "title", "discovery", "wrongPicture", "fallback", "form"]) if (!isStr(spec[k])) out.push(`${w}: ${k} must be a string.`);
	if (!isStrs(spec.concepts)) out.push(`${w}: concepts must be a list of strings.`);
	if (!isObj(spec.model) || !isStr(spec.model.state) || !isStr(spec.model.step) || !Array.isArray(spec.model.params)) out.push(`${w}: model must be { state, step, params: [...] }.`);
	if (!Array.isArray(spec.truth)) out.push(`${w}: truth must be a list.`);
	for (const k of ["views", "toggles", "sliders", "chips", "gates"]) if (spec[k] !== undefined && !Array.isArray(spec[k])) out.push(`${w}: ${k} must be a list when given.`);
	if (spec.nudges !== undefined && (!isStrs(spec.nudges) || spec.nudges.length > 3)) out.push(`${w}: nudges is optional and must be at most 3 strings (one short line each for the teacher to say in chat).`);
	if (Array.isArray(spec.truth)) spec.truth.forEach((t, n) => { if (!isObj(t) || !isObj(t.params) || !isStr(t.at) || !isObj(t.expect) || !Object.keys(t.expect).length) out.push(`${w}: truth[${n}] must be { params: {...}, at: "<stage>", expect: { key: value } }.`); });
	if (Array.isArray(spec.gates)) spec.gates.forEach((g, n) => { if (!isObj(g) || !isStr(g.id) || !isStr(g.prompt) || !isObj(g.answer)) out.push(`${w}: gates[${n}] must be { id, atStage, prompt, answer }.`); });
	if (spec.stages !== undefined && !isStrs(spec.stages)) out.push(`${w}: stages must be a list of strings.`);
	if (spec.whyNotText !== undefined && typeof spec.whyNotText !== "string") out.push(`${w}: whyNotText must be a string (what the learner sees by driving it that words cannot give).`);
	return out;
}
