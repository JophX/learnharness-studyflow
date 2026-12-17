/**
 * C09: Opus writes the course plan from the evidence. The prompt carries a digest and pointers (the blueprint, the exam
 * bank, the skill map, the assessment), never the files themselves; the plan is checked by code (core/plan-rules.ts) inside
 * the model's own turns, so a plan that fails comes back with the problems in words. Setup stores it (course-setup/index.ts).
 */
import { setupPrompt } from "../../agent/setup-prompts.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { SavedBlueprint } from "./skill-map.ts";
import { readSkillMap } from "./skill-map.ts";
import type { CoursePlan } from "../../core/contracts/course-plan.ts";
import { planProblems, type PlanContext } from "../../core/plan-rules.ts";
import { mergePlan, moduleProblems, modulesNamedIn, skeletonProblems, skillIdsOf, type ModulePart, type PlanSkeleton, type SkeletonModule } from "../../core/plan-parts.ts";
import { RepeatedProblemsError, runSubmitAgent, sameProblems } from "../../agent/subagents/submit-agent.ts";
import type { PiEngine } from "../../agent/models.ts";
import { docTextPath, studyDocs } from "../../store/library.ts";
import { cleanHeading } from "../../core/concept-extract.ts";
import { readTool } from "../../agent/tools/read.ts";
import { grepTool } from "../../agent/tools/grep.ts";
import { learnerModel } from "../learner-model.ts";
import { engineForSession } from "../chat-handler.ts";
import type { StudyflowToday } from "../studyflow.ts";
import type { ExistingPart, StudyflowPort } from "../../core/passport-patch.ts";
import { bankPath, readBank } from "./exams.ts";
import { logRun, turnLogger } from "./run-log.ts";
import { outlineWritingText, planProgressText } from "./watch.ts";
import { researchNotes, researchTools, type ResearchLog } from "../lesson-plan/research.ts";
import { RESEARCH_TURNS } from "../lesson-plan/topic-path.ts";
import { searchProvider } from "../search.ts";

/** The course designer's prompt: a university course's (its exam is the target), or a course made from a topic of their own
 *  (`deep`: no exam; understanding to the depth they asked for, on real artifacts; 12 Nov core audit, finding 1). */
export const coursePlanPrompt = (deep = false): string => setupPrompt(deep ? "course-plan-deep.md" : "course-plan.md");

const evidenceDir = (folder: string) => path.dirname(bankPath(folder));
const blueprintFile = (folder: string) => path.join(evidenceDir(folder), "blueprint.json");
const skillMapFile = (folder: string) => path.join(evidenceDir(folder), "skill-map.json");

export function readBlueprint(folder: string): SavedBlueprint | null {
	try {
		return JSON.parse(fs.readFileSync(blueprintFile(folder), "utf8")) as SavedBlueprint;
	} catch {
		return null;
	}
}

const ASSIGNMENT = /assign|lab|hand-?in|project|uppgift|inl[aä]mning|laboration|task/i;
const pad = (n: number) => String(n).padStart(2, "0");
/** Local "YYYY-MM-DD HH:MM". */
const local = (ms: number) => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** One dated thing in StudyFlow's calendar: StudyFlow owns assignments and dates, this app only reads them. */
export interface CalendarEntry { title: string; date: string; kind: string }

/** The dated items StudyFlow holds for the courses tied to this folder (deadlines, exams); nothing is read from the documents. */
export function calendarEntriesFor(folder: string, today: StudyflowToday): CalendarEntry[] {
	if (!today.ok) return [];
	const codes = Object.entries(today.courseFolders).filter(([, slug]) => slug === folder).map(([code]) => code.toUpperCase());
	const seen = new Set<string>();
	const out: CalendarEntry[] = [];
	for (const b of [...today.blocks, ...today.exams]) {
		if (seen.has(b.id) || !codes.includes(b.course.toUpperCase()) || (b.kind !== "deadline" && b.kind !== "exam")) continue;
		seen.add(b.id);
		out.push({ title: b.title, date: local(b.startMs), kind: b.kind });
	}
	return out.sort((x, y) => x.date.localeCompare(y.date));
}

/** What the plan stage knows of StudyFlow's own parts for the course: the list, or why there is none. */
export type StudyflowParts = { parts: readonly ExistingPart[] } | { unavailable: string };

/** Reads (a pure read, get_passports) the parts the course already holds in StudyFlow. Never throws: without StudyFlow the plan is made without it, and the evidence says so. */
export async function readStudyflowParts(courseId: string | undefined, port: Pick<StudyflowPort, "parts">): Promise<StudyflowParts> {
	if (!courseId) return { unavailable: "this folder is not tied to a StudyFlow course" };
	if (!port.parts) return { unavailable: "StudyFlow is not connected" };
	try {
		const parts = await port.parts(courseId);
		return parts ? { parts } : { unavailable: `StudyFlow has no study plan (passport) for ${courseId} yet` };
	} catch (e) {
		return { unavailable: `reading StudyFlow failed (${e instanceof Error ? e.message : String(e)})` };
	}
}

/** What the rules need to know about this course. */
export function planContextFor(folder: string, args: { capacityMin?: number; calendar?: readonly CalendarEntry[]; studyflowParts?: StudyflowParts }): PlanContext {
	const bp = readBlueprint(folder);
	const ctx: PlanContext = {};
	if (args.capacityMin !== undefined) ctx.capacityMin = args.capacityMin;
	const items = (args.calendar ?? []).filter((i) => i.kind === "deadline" || ASSIGNMENT.test(i.title));
	const skillMap = readSkillMap(folder);
	// The blueprint names skills by name (buildBlueprint turns the bank's ids into names); a plan skill maps by id: each name carries its id.
	const idOf = new Map((skillMap?.skills ?? []).map((s) => [s.name, s.id]));
	if (bp?.skills.length) ctx.blueprint = { skills: bp.skills.map((s) => ({ skill: s.skill, share: s.share, ...(idOf.has(s.skill) ? { id: idOf.get(s.skill)! } : {}) })), grades: bp.ladder.map((l) => l.grade) };
	if (skillMap?.skills.length) ctx.skillMap = skillMap.skills.map((s) => s.id);
	const status = learnerModel().check(folder).assessment?.history?.status;
	if (status && status !== "new") ctx.priorAttempt = true;
	if (args.studyflowParts && "parts" in args.studyflowParts) ctx.studyflowParts = args.studyflowParts.parts.map((p) => p.id);
	const bank = readBank(folder);
	if (bank?.exams.length) ctx.bankItems = bank.exams.flatMap((e) => e.items.map((i) => i.id));
	if (items.length) ctx.assignments = items.map((i) => ({ name: i.title, start: i.date.slice(0, 10) }));
	return ctx;
}

/** A digest of what setup found, with the files to read for the rest. */
export function planEvidence(folder: string, args: { calendar?: readonly CalendarEntry[]; capacityMin?: number; goal?: string; studyflowParts?: StudyflowParts; own?: boolean; /** The learner chose to plan without the course check. */ unfitted?: boolean; /** A course made from a topic: who they are, where it came from, their projects (topic-path.ts courseTopicEvidence). */ deep?: string; /** The learner model's ladder (server/learner-model.ts): everything the app holds about them, ranked solid / familiar / claim. */ others?: string } = {}): string {
	const out: string[] = [`# Evidence for the folder "${folder}"`];
	if (args.goal) out.push(`The learner's goal, in their words: ${args.goal}`);
	if (args.capacityMin !== undefined) out.push(`Study time before the exam: ${args.capacityMin} minutes in total.`);

	const docs = studyDocs(folder);
	if (args.deep) out.push(args.deep);
	else if (args.own && !docs.length) out.push("## A course on a topic\nThere is no material, no exam and no dates: this is a course the learner made to learn the topic. Plan it from the topic and what you know of it, in a sensible order from the basics, and say in `assumptions` that it is made from the topic alone.");
	if (docs.length) {
		out.push("## Documents (read the sections you need with `read` at the path shown, `offset` = the line; search with `grep`)");
		for (const d of docs) {
			out.push(`- ${d.title}${d.role ? ` [${d.role}]` : ""}: ${docTextPath(d.id)}`);
			let text = "";
			try { text = fs.readFileSync(docTextPath(d.id), "utf8"); } catch { /* listed without an outline */ }
			out.push(...docOutline(text).map((h) => `  - line ${h.line}: ${h.title}`));
		}
	}

	const bp = readBlueprint(folder);
	if (args.deep && !bp) { /* a deep dive has no exam: nothing to say about blueprints or what is held for one */ }
	else if (bp) {
		out.push(`## Exam blueprint: ${blueprintFile(folder)}`, `${bp.exams} exams, typical total ${bp.avgTotal} points. Skills by share of the exam points:`);
		out.push(...bp.skills.slice(0, 30).map((s) => `- ${s.skill}: ${Math.round(s.share * 100)}% (${s.exams} of ${bp.exams} exams)`));
		if (bp.skills.length > 30) out.push(`- and ${bp.skills.length - 30} more in the file`);
		if (bp.ladder.length) out.push("Grade ladder: " + bp.ladder.map((l) => `${l.grade} needs ${l.points} points (${l.skills.join(", ") || "no new skills"})${l.reachable ? "" : ", not reachable from the tagged skills"}`).join("; "));
	} else out.push("## Exam blueprint\nNone: there are no old exams. Say so in `assumptions` and weigh skills from the material.");

	const bank = readBank(folder);
	if (bank) out.push(`## Exam bank: ${bankPath(folder)}`, `${bank.exams.length} exams, ${bank.exams.reduce((a, e) => a + e.items.length, 0)} items, each with its points, type and skills.`);

	const map = readSkillMap(folder);
	if (map) out.push(`## Skill map${map.draft ? " (a draft)" : ""}: ${skillMapFile(folder)}`, ...map.skills.slice(0, 80).map((s) => `- ${s.id}: ${s.name}${s.prerequisites.length ? ` (after ${s.prerequisites.join(", ")})` : ""}`));

	const model = learnerModel();
	const { assessment: a, result: check } = model.check(folder);
	if (a) {
		out.push("## Assessment (what the learner holds today)", `Would score about ${Math.round(a.baseline * 100)}% of the exam points today.${a.history ? ` Course status: ${a.history.status}${a.history.lastScore !== undefined ? `, last time ${Math.round(a.history.lastScore * 100)}%` : ""}.` : ""}`);
		if (a.goal) out.push(`Goal: ${JSON.stringify(a.goal)}`);
		// The course check's result in words: what they showed in their own answers, which the plan is fitted to.
		if (a.done && check) {
			const { summary: k } = check;
			out.push(
				`From the course check (${check.units.length} ideas, judged from what they explained and did, never from what they claimed): ${k.text}`,
				...(k.held.length ? [`Held, shown in their answers: ${k.held.join(", ")}`] : []),
				...(k.shaky.length ? [`Shaky: ${k.shaky.map((x) => `${x.name} (${x.why})`).join("; ")}`] : []),
				...(k.fresh.length ? [`New to them: ${k.fresh.join(", ")}`] : []),
				...(a.strands?.length ? ["Per strand, from the check (floor: what they reliably get right; ceiling: where it runs out):", ...a.strands.map((x) => `- ${x.strand}: ${x.assessment}`)] : []),
				"Fit the plan to this: its pitch, where it starts and its pacing. What they hold gets a short check (depth survey, few minutes), the first module with a gap is where the teaching starts, and the minutes go to what is shaky or new. A wrong idea the check found goes in that module's misconceptions.",
			);
		}
		// Per unit, from the learner model: the level comes from judged answers only, so a claim never reads as "what they hold".
		const units = model.course(folder);
		const by = (lvl: string) => units.filter((k) => k.level === lvl).map((k) => `${k.name} (${k.why})`);
		const solid = by("solid"), familiar = by("familiar"), claims = by("claim");
		out.push("Per idea, as the app knows it (judged answers only; claims are kept apart):",
			...(solid.length ? [`Solid: ${solid.slice(0, 20).join("; ")}`] : []),
			...(familiar.length ? [`Familiar: ${familiar.slice(0, 20).join("; ")}`] : []),
			...(claims.length ? [`Only claimed, never shown: ${claims.slice(0, 20).join("; ")}`] : []),
			...(!solid.length && !familiar.length && !claims.length ? ["Nothing shown yet on any idea of this course."] : []));
	} else if (args.unfitted) out.push("## Assessment\nThe learner chose to plan without the course check: nothing is known of what they hold. Assume nothing is held, and say in `assumptions` that the plan is not fitted to them yet; the lessons fit it as they go.");
	else if (!args.deep) out.push("## Assessment\nNone yet: assume nothing is held.");

	if (args.others) out.push(args.others, "For the plan: where another course SHOWED an idea this course rests on, pitch that part higher and give it less time; where they only SAID it, treat it as a claim and keep the short check. Do not copy one course's content into another.");

	if (args.calendar?.length) out.push("## StudyFlow's calendar for this course (read from StudyFlow; its assignments and dates, not to be changed here)", ...args.calendar.map((c) => `- ${c.title} (${c.kind}) ${c.date}`));
	if (args.studyflowParts) out.push(...studyflowPartsEvidence(args.studyflowParts));
	return out.join("\n");
}

/** The evidence lines for StudyFlow's parts (or the plain statement that none were read). */
export function studyflowPartsEvidence(sf: StudyflowParts): string[] {
	if ("unavailable" in sf) return ["## StudyFlow's study parts", `Not read (${sf.unavailable}). Plan without them: leave \`studyflowPart\` out of every module.`];
	if (!sf.parts.length) return ["## StudyFlow's study parts", "StudyFlow holds no study parts for this course yet. Leave \`studyflowPart\` out of every module."];
	return [
		"## StudyFlow's study parts for this course (read from StudyFlow; they are its, never changed here). A module that covers the same topic as one of them names its id in \`studyflowPart\`",
		...sf.parts.map((p) => `- id ${p.id} | ${p.name} | under "${p.item}" (${p.kind}, ${p.origin || "user"}) | ${p.hours !== undefined ? `${p.hours} h` : "no hours"} | ${p.done ? "DONE" : "not done"}${p.dueBy ? ` | due ${p.dueBy}` : ""}`),
	];
}

/**
 * A document's sections with their line numbers, so the planner reads what it needs instead of every page. Headings are
 * cleaned as extraction cleans them (page markers, running text and table-of-contents dots dropped); a title met twice
 * keeps its later line (the body, not the contents page). Past `max`, the deepest levels go first; code blocks and contents-page entries are skipped.
 */
export function docOutline(text: string, max = 80): { line: number; title: string }[] {
	const all = new Map<string, number>();
	const numbered = new Map<string, number>();
	let fenced = false;
	text.split(/\r?\n/).forEach((raw, i) => {
		const l = raw.trim();
		if (l.startsWith("```")) { fenced = !fenced; return; }
		if (fenced) return;
		const heading = /^#{1,3}\s+/.test(l) ? l.replace(/^#{1,3}\s+/, "") : /^\d+(?:\.\d+)*\s+\p{Lu}/u.test(l) && l.length <= 140 ? l : null;
		let h = heading ? cleanHeading(heading) : null;
		if (!h || !/^[\p{L}\d]/u.test(h)) return;
		// A contents-page entry carries its page number ("1 Introduction 5"); without it, the body's heading replaces it.
		h = h.replace(/^(\d+(?:\.\d+)*\s+.*?\S)\s+\d+$/u, "$1");
		if (!/\p{L}{3,}/u.test(h.replace(/^[\d.]+\s+/, ""))) return; // "3 MB", "8 B": a size in a figure, not a section
		all.set(h, i + 1);
		if (/^\d+(?:\.\d+)*\s/.test(h)) numbered.set(h, i + 1);
	});
	// A document with numbered sections is outlined by them; its other "headings" are mostly figure labels and page text.
	const chosen = numbered.size >= 5 ? numbered : all;
	let out = [...chosen].map(([title, line]) => ({ line, title })).sort((a, b) => a.line - b.line);
	const depth = (t: string) => /^(\d+(?:\.\d+)*)\s/.exec(t)?.[1]?.split(".").length ?? 1;
	for (let d = 4; out.length > max && d > 1; d--) out = out.filter((h) => depth(h.title) < d);
	return out.slice(0, max);
}

const skeletonSchema = Type.Object({ skeleton: Type.Unknown({ description: "The plan skeleton, as one JSON object." }) });
const moduleSchema = Type.Object({ module: Type.Unknown({ description: "One module's part, as one JSON object." }) });
const revisionSchema = Type.Object({
	skeleton: Type.Unknown({ description: "The revised plan skeleton, whole, as one JSON object." }),
	rewrite: Type.Optional(Type.Array(Type.String(), { description: "Ids of unchanged modules whose parts must be written again; usually empty." })),
});
const MAX_SENT_BACK = 3;
/** Turns for reading the evidence before the skeleton (the prompt says "read what you need before you write"). */
const READ_TURNS = 16;
/** A module agent: a few turns of reading, the submit, and some for fixing what its own checks send back. */
const MODULE_READ_TURNS = 4;
const MODULE_FIX_TURNS = 3;
/** Module agents running at once: each CLI process holds about 1 GB and the machine is shared. */
export const MODULE_CONCURRENCY = 3;
/** One model turn of the plan may stream this long; past it the turn is ended. The longest healthy turn in the 7 Nov log took 103 s. */
export const PLAN_TURN_MAX_MS = 4 * 60_000;
/** The planner thinks at most at this level while it plans: at "max" one outline turn thought for 9.6 min until the output limit (64000 tokens, 7 Nov). */
export const PLAN_MAX_LEVEL = "high" as const;
const LENGTH_NOTE = "Your last reply was cut off before you submitted anything. Do not think at length or write the plan as text. Call the submit tool now with a compact version: short strings, only what the checks require.";
export const SKELETON_TOOL = "submit_plan_skeleton";
export const MODULE_TOOL = "submit_plan_module";
export const SKELETON_REVISION_TOOL = "submit_plan_skeleton_revision";

/** A tool argument as an object, also when the model wrote it as a JSON string. */
const asObject = (v: unknown): unknown => {
	if (typeof v !== "string") return v;
	try { return JSON.parse(v); } catch { return v; }
};

/** Runs `work` over `items` with at most `limit` in flight, results in the order of `items`. The first failure stops new starts and is thrown once the running ones end. */
export async function inPool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	let failure: { error: unknown } | undefined;
	const worker = async () => {
		while (!failure && next < items.length) {
			const i = next++;
			try { out[i] = await work(items[i]!); } catch (error) { failure ??= { error }; }
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	if (failure) throw failure.error;
	return out;
}

const describeModule = (m: SkeletonModule) => `${m.skillCount} skills ${skillIdsOf(m)[0]} to ${skillIdsOf(m).at(-1)}, at most ${m.budgetMin} min`;

/**
 * What every module writer shares, byte for byte: the instructions, the evidence, the accepted skeleton and the list of all modules.
 * It goes in the SYSTEM prompt: the Claude Code CLI caches the tools and system prompt as a unit, so writers 2..N read it from
 * cache; the same text in the user message is rewritten by every writer (13 x 39k tokens in the 7 Nov Computer Graphics trial).
 * Nothing writer-specific may enter it (a test holds this).
 */
export function moduleSystemPrompt(evidence: string, skeleton: PlanSkeleton, deep = false): string {
	return [
		coursePlanPrompt(deep),
		setupPrompt("course-plan-module.md"),
		evidence,
		"# The accepted skeleton (the contract; the modules are written at the same time by other writers)",
		JSON.stringify(skeleton),
		"# All the modules, to tie to",
		...skeleton.modules.map((o) => `- ${o.id} (${o.title}): ${o.why}`),
	].join("\n\n");
}

/** The module agent's task, the only part that differs between writers: which module is its own and (on a send-back) its earlier version with what the checks found. */
function modulePrompt(m: SkeletonModule, sendBack?: { part: ModulePart; problems: string[] }): string {
	return [
		`# Your module: module id: "${m.id}"`,
		`Write module ${m.id} (${m.title}) only: ${describeModule(m)}. Its entry in the skeleton:`,
		JSON.stringify(m),
		...(sendBack
			? ["# Your earlier version, sent back", JSON.stringify(sendBack.part), "The checks of the whole plan found these problems:", ...sendBack.problems.map((p) => `- ${p}`), `Send ${m.id} again with ${MODULE_TOOL}, whole, with exactly these fixed.`]
			: [`Read what this module needs, then send it with ${MODULE_TOOL}.`]),
	].join("\n");
}

/** A value as JSON with its keys sorted, so a module re-sent with its keys in another order is not taken for a changed one. */
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** The outline reviser's task: the problems no module can fix, the skeleton as it stands and the skills each module has now. */
function revisionPrompt(evidence: string, sk: PlanSkeleton, parts: ReadonlyMap<string, ModulePart>, whole: readonly string[]): string {
	return [
		evidence,
		"# The accepted skeleton",
		JSON.stringify(sk),
		"# The skills each module has now (id: statement | concepts | map)",
		...sk.modules.flatMap((m) => [`## ${m.id} (${m.title})`, ...(parts.get(m.id)?.skills ?? []).map((s) => `- ${s.id}: ${s.statement} | ${s.concepts.join(", ")}${s.map?.length ? ` | ${s.map.join(", ")}` : ""}`)]),
		"# What the checks of the whole plan found",
		...whole.map((p) => `- ${p}`),
		[
			"No module can fix these alone: which skills exist, and how many minutes each module has, is the skeleton's decision. Revise the skeleton so they are fixed.",
			"A missing exam skill becomes a skill of the module it fits (raise that module's skillCount and budgetMin, and say in its why or wayIn what it adds), or a new module where none fits. Hours are fixed by the budgets, or by a risks line starting \"Cuts:\".",
			"Keep every module you do not need to change exactly as it is: an unchanged module keeps its written part, a changed or new one is written again. Change as few modules as fix the problems.",
			`In \`rewrite\` name an unchanged module only when its written part must change too (for example its experiences); otherwise leave it empty. Submit with ${SKELETON_REVISION_TOOL}.`,
		].join(" "),
	].join("\n\n");
}

/**
 * The plan is written in parts: one agent reads and submits a skeleton (story, dates, budgets; checked on arrival), then one
 * agent per module writes that module's part, MODULE_CONCURRENCY at a time, each checked on arrival (core/plan-parts.ts). The parts
 * merge in the skeleton's order; the merged plan gets the full rules: a problem that names modules goes back to those modules, one
 * that names none (coverage, hours) goes to the outline, and only the modules the revised outline changes are written again.
 * A correction that leaves exactly the same problems ends the stage at once.
 * The result is the same CoursePlan as ever.
 */
export async function writeCoursePlan(args: {
	folder: string;
	slug: string;
	evidence: string;
	context: PlanContext;
	engine?: PiEngine;
	onProblems?: (problems: string[]) => void;
	/** The agent runner for the module agents (tests put a fake here). */
	submitAgent?: typeof runSubmitAgent;
	/** Plain words for what the plan is doing now. */
	onProgress?: (text: string) => void;
	/** Called on every model turn and every finished part. */
	onBeat?: () => void;
	/** Test seams: the wall cap of one model turn and how often a streaming turn reports life (ms). */
	turnMaxMs?: number;
	turnTickMs?: number;
	/** Ends the model processes. */
	signal?: AbortSignal;
	/** A plan that got partway (its skeleton and the modules written): the work goes on from there. */
	draft?: { skeleton: PlanSkeleton; parts: Record<string, ModulePart> };
	/** Called with the draft each time the skeleton or a module is accepted. */
	onDraft?: (draft: { skeleton: PlanSkeleton; parts: Record<string, ModulePart> }) => void;
	/** A course made from a topic of their own: the deep-dive prompt, and web_search and web_fetch for the skeleton and the module
	 *  writers, recording into `research` (what the plan's experiences may point at, PlanContext.citable). */
	deep?: { research: ResearchLog };
}): Promise<CoursePlan> {
	const engine = args.engine ?? engineForSession("planner", PLAN_MAX_LEVEL);
	if (!engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
	const deep = Boolean(args.deep);
	const webTools = args.deep ? researchTools(args.deep.research, searchProvider) : {};
	const extraTurns = args.deep ? RESEARCH_TURNS : 0;
	const submitAgent = args.submitAgent ?? runSubmitAgent;
	let skeleton: PlanSkeleton | undefined = args.draft?.skeleton;
	let step = 0;
	const parts = new Map<string, ModulePart>(Object.entries(args.draft?.parts ?? {}));
	const saveDraft = () => { if (skeleton) args.onDraft?.({ skeleton, parts: Object.fromEntries(parts) }); };
	const beat = () => args.onBeat?.();
	let lastProblems: string[] = [];
	const logTurn = turnLogger(args.folder, "plan");
	const onProblems = (problems: string[], module?: string, turn = step) => {
		lastProblems = problems;
		logRun(args.folder, { stage: "plan", ...(module ? { module } : {}), turn, note: `sent back: ${problems.join(" | ").slice(0, 400)}` });
		args.onProblems?.(problems);
	};

	args.onProgress?.(planProgressText({ phase: "reading" }));
	try {
		await (skeleton ? Promise.resolve() : runSubmitAgent<{ skeleton: unknown }>({
			role: "teacher",
			toolName: SKELETON_TOOL,
			toolDescription: "Submit the plan skeleton (everything but each module's skills and long brief), once, after reading. The modules are written afterwards, each by its own writer.",
			parameters: skeletonSchema,
			fill: (input) => ({ skeleton: asObject(input.skeleton) }),
			systemPrompt: coursePlanPrompt(deep),
			prompt: args.evidence,
			engine,
			signal: args.signal,
			turnMaxMs: args.turnMaxMs ?? PLAN_TURN_MAX_MS,
			...(args.turnTickMs ? { turnTickMs: args.turnTickMs } : {}),
			lengthNote: LENGTH_NOTE,
			onTurnTick: (ms) => { beat(); args.onProgress?.(outlineWritingText(ms)); },
			onStep: (u, _m, n, stop, tools) => { step = n; beat(); logTurn(n, tools, u.output, stop); },
			neverSubmitted: "The model did not submit the course plan skeleton.",
			extraTools: { read: readTool, grep: grepTool, ...webTools },
			maxTurns: READ_TURNS + extraTurns + 1 + MAX_SENT_BACK,
			done: () => skeleton !== undefined,
			budgetNote: { turnsLeft: 3, text: `Three turns are left. Stop reading and call ${SKELETON_TOOL} now with what you have; say in the plan what you could not check.` },
			nudge: () => (skeleton ? undefined : `You have not submitted the skeleton yet. Call ${SKELETON_TOOL}.`),
			validate: (a) => {
				if (skeleton) return "The skeleton is already accepted.";
				const problems = skeletonProblems(a.skeleton, args.context);
				if (problems.length) { onProblems(problems); return `The skeleton does not pass these checks. Fix exactly these and submit the whole skeleton again:\n${problems.map((p) => `- ${p}`).join("\n")}`; }
				skeleton = a.skeleton as PlanSkeleton;
				saveDraft();
				return null;
			},
			accepted: () => "Skeleton accepted. The modules are written next, by their own writers.",
		}));
	} catch (e) {
		if (lastProblems.length) throw new Error(`${(e as Error).message}\nThe last problems found:\n${lastProblems.map((p) => `- ${p}`).join("\n")}`);
		throw e;
	}
	let sk = skeleton!;
	// The module writers share one system prompt (cached): the evidence and, for a deep dive, what the skeleton's research found, fixed now.
	const moduleEvidence = args.deep ? [args.evidence, researchNotes(args.deep.research)].filter(Boolean).join("\n\n") : args.evidence;

	let warm = () => {};
	/** One module agent, with the same model and effort as the skeleton agent. Its turns are logged under its module id. */
	const writeModule = async (m: SkeletonModule, sendBack?: { part: ModulePart; problems: string[] }): Promise<ModulePart> => {
		let moduleStep = 0;
		const logModuleTurn = turnLogger(args.folder, "plan", m.id);
		const got = await submitAgent<{ module: unknown }>({
			role: "teacher",
			toolName: MODULE_TOOL,
			toolDescription: `Submit module ${m.id}'s part of the plan (its skills and the rest of its brief), once.`,
			parameters: moduleSchema,
			fill: (input) => ({ module: asObject(input.module) }),
			systemPrompt: moduleSystemPrompt(moduleEvidence, sk, deep),
			prompt: modulePrompt(m, sendBack),
			engine,
			signal: args.signal,
			turnMaxMs: args.turnMaxMs ?? PLAN_TURN_MAX_MS,
			...(args.turnTickMs ? { turnTickMs: args.turnTickMs } : {}),
			lengthNote: LENGTH_NOTE,
			onTurnTick: () => beat(),
			onStep: (u, _m, n, stop, tools) => { moduleStep = n; beat(); logModuleTurn(n, tools, u.output, stop); warm(); },
			neverSubmitted: `The model did not submit module ${m.id}.`,
			extraTools: { read: readTool, grep: grepTool, ...webTools },
			maxTurns: MODULE_READ_TURNS + (deep ? 2 : 0) + 1 + MODULE_FIX_TURNS,
			validate: (a) => {
				const part = a.module as { id?: unknown } | null;
				if (part && typeof part === "object" && part.id !== m.id) return `Your module is ${m.id}; the part's id must be ${m.id}, not ${String(part.id)}.`;
				const problems = moduleProblems(a.module, sk, parts, args.context);
				if (!problems.length) return null;
				onProblems(problems, m.id, moduleStep);
				return `This module does not pass these checks. Fix exactly these and send ${m.id} again whole:\n${problems.map((p) => `- ${p}`).join("\n")}`;
			},
			accepted: () => `Module ${m.id} accepted.`,
		});
		return got.module as ModulePart;
	};
	/** What the stage line says while modules are written: a first pass (`modules`) or a correction round (`fixing`). A module counts
	 *  as done only once its part is submitted and accepted, so "all written" never shows while one is still being written. */
	const shown = { phase: "modules" as "modules" | "fixing", total: 0, done: 0, writing: 0 };
	const showProgress = () => args.onProgress?.(planProgressText({ ...shown }));
	/** A failed module agent is tried once more; a second failure names the module and the reason. A run stopped for repeating
	 *  the same problems is not tried again: the same ask would get the same answer. */
	const writeModuleTwice = async (m: SkeletonModule, sendBack?: { part: ModulePart; problems: string[] }): Promise<void> => {
		let reason = "";
		for (let attempt = 1; attempt <= 2; attempt++) {
			shown.writing++;
			showProgress();
			try {
				parts.set(m.id, await writeModule(m, sendBack));
				shown.writing--;
				shown.done++;
				saveDraft();
				beat();
				showProgress();
				return;
			} catch (e) {
				shown.writing--;
				reason = (e as Error).message;
				logRun(args.folder, { stage: "plan", module: m.id, note: `module agent failed (attempt ${attempt} of 2): ${reason.slice(0, 400)}` });
				if (e instanceof RepeatedProblemsError) throw new RepeatedProblemsError(`The plan stage stopped: module ${m.id} (${m.title}) was sent back with the same problems twice.\n${e.problems}`, e.problems);
			}
		}
		throw new Error(`The plan stage failed: module ${m.id} (${m.title}) could not be written after 2 tries. Reason: ${reason}`);
	};
	/** Writes the listed modules; `sendBack` gives a module its earlier version and the problems to fix in it. */
	const writeModules = async (list: readonly SkeletonModule[], sendBack: (m: SkeletonModule) => { part: ModulePart; problems: string[] } | undefined = () => undefined) => {
		// The first writer goes alone until its first model call is back: that call writes the shared system prompt to the cache,
		// and writers started at the same moment cannot read what is not written yet (each would pay the full write).
		let release!: () => void;
		const warmed = new Promise<void>((r) => { release = r; });
		warm = release;
		await inPool(list, MODULE_CONCURRENCY, async (m) => {
			if (m !== list[0]) await warmed;
			try { await writeModuleTwice(m, sendBack(m)); } finally { if (m === list[0]) release(); }
		});
	};

	/**
	 * The outline revised for whole-plan problems (exam coverage, hours, the grade ladder): which skills exist is the skeleton's
	 * decision, so no module rewrite can fix them (13 Nov: a coverage problem sent to all 10 modules, three rounds, 54 calls, 71%
	 * every time). The reviser changes the modules that must change (more skills, other budgets) or adds modules; it may also name
	 * unchanged modules whose parts must be written again. Returns the modules to write, each with what it is to fix.
	 */
	const reviseSkeleton = async (whole: string[]): Promise<Map<string, string[]>> => {
		let revised: { skeleton: PlanSkeleton; rewrite: string[] } | undefined;
		let reviseStep = 0;
		const logReviseTurn = turnLogger(args.folder, "plan", "outline");
		args.onProgress?.(planProgressText({ phase: "outline" }));
		await submitAgent<{ skeleton: unknown; rewrite: string[] }>({
			role: "teacher",
			toolName: SKELETON_REVISION_TOOL,
			toolDescription: "Submit the revised plan skeleton, whole, once: the modules you leave as they are keep their written parts; changed and new modules are written again.",
			parameters: revisionSchema,
			fill: (input) => ({ skeleton: asObject(input.skeleton), rewrite: Array.isArray(input.rewrite) ? input.rewrite.filter((x: unknown): x is string => typeof x === "string") : [] }),
			systemPrompt: coursePlanPrompt(deep),
			prompt: revisionPrompt(moduleEvidence, sk, parts, whole),
			engine,
			signal: args.signal,
			turnMaxMs: args.turnMaxMs ?? PLAN_TURN_MAX_MS,
			...(args.turnTickMs ? { turnTickMs: args.turnTickMs } : {}),
			lengthNote: LENGTH_NOTE,
			onTurnTick: () => beat(),
			onStep: (u, _m, n, stop, tools) => { reviseStep = n; beat(); logReviseTurn(n, tools, u.output, stop); },
			neverSubmitted: "The model did not submit the revised skeleton.",
			extraTools: { read: readTool, grep: grepTool },
			maxTurns: MODULE_READ_TURNS + 1 + MODULE_FIX_TURNS,
			validate: (a) => {
				const problems = skeletonProblems(a.skeleton, args.context);
				const ids = Array.isArray((a.skeleton as PlanSkeleton | null)?.modules) ? (a.skeleton as PlanSkeleton).modules.map((m) => m?.id) : [];
				const unknown = a.rewrite.filter((id) => !ids.includes(id));
				if (unknown.length) problems.push(`rewrite names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is not a module" : "are not modules"} of the skeleton.`);
				if (problems.length) { onProblems(problems, undefined, reviseStep); return `The revised skeleton does not pass these checks. Fix exactly these and submit it again whole:\n${problems.map((p) => `- ${p}`).join("\n")}`; }
				revised = { skeleton: a.skeleton as PlanSkeleton, rewrite: a.rewrite };
				return null;
			},
			accepted: () => "Revised skeleton accepted. The changed modules are written next.",
		});
		if (!revised) throw new Error("The model did not submit the revised skeleton.");
		const next: PlanSkeleton = revised.skeleton;
		const rewrite = revised.rewrite;
		const before = new Map(sk.modules.map((m) => [m.id, m]));
		const out = new Map<string, string[]>();
		for (const m of next.modules) {
			const old = before.get(m.id);
			if (!old) out.set(m.id, [...whole, `${m.id} is a new module of the revised outline.`]);
			else if (canonical(old) !== canonical(m)) out.set(m.id, [...whole, `The outline of ${m.id} changed to fix these: it now has ${describeModule(m)} (its entry above). Write it to the new entry.`]);
			else if (rewrite.includes(m.id)) out.set(m.id, whole);
		}
		for (const id of before.keys()) if (!next.modules.some((m) => m.id === id)) parts.delete(id);
		logRun(args.folder, { stage: "plan", module: "outline", note: `outline revised: ${out.size ? `writing ${[...out.keys()].join(", ")} again` : "no module changed"}` });
		sk = next;
		saveDraft();
		return out;
	};

	// A resumed plan keeps the modules already written; only the missing ones are written now.
	shown.total = sk.modules.length;
	shown.done = sk.modules.filter((m) => parts.has(m.id)).length;
	await writeModules(sk.modules.filter((m) => !parts.has(m.id)));
	let plan = mergePlan(sk, parts, args.slug);
	let problems = planProblems(plan, args.context);
	for (let round = 1; problems.length && round <= MAX_SENT_BACK; round++) {
		onProblems(problems);
		const sent = problems;
		// A problem that names modules goes to those modules only; one that names none (coverage, hours) is the outline's to fix.
		const toWrite = new Map<string, string[]>();
		const add = (id: string, list: readonly string[]) => { const have = toWrite.get(id) ?? []; toWrite.set(id, [...have, ...list.filter((p) => !have.includes(p))]); };
		const whole: string[] = [];
		for (const p of problems) {
			const named = modulesNamedIn([p], sk);
			if (!named.length) whole.push(p);
			for (const id of named) add(id, [p]);
		}
		if (whole.length) for (const [id, list] of await reviseSkeleton(whole)) add(id, list);
		const list = sk.modules.filter((m) => toWrite.has(m.id));
		// The earlier parts are taken out while their modules are rewritten: the others are checked against the outline's stubs, not stale skills.
		const earlier = new Map(list.flatMap((m) => (parts.has(m.id) ? [[m.id, parts.get(m.id)!] as const] : [])));
		for (const m of list) parts.delete(m.id);
		Object.assign(shown, { phase: "fixing", total: list.length, done: 0, writing: 0 });
		await writeModules(list, (m) => (earlier.has(m.id) ? { part: earlier.get(m.id)!, problems: toWrite.get(m.id)! } : undefined));
		plan = mergePlan(sk, parts, args.slug);
		problems = planProblems(plan, args.context);
		// Repeat stop: a correction that left exactly the same problems will not do better a second time; it ends here, no further round.
		if (problems.length && sameProblems(sent, problems)) {
			throw new RepeatedProblemsError(`The plan still fails the same checks after a correction, so it was stopped instead of trying again:\n${problems.map((p) => `- ${p}`).join("\n")}`, problems.join("\n"));
		}
	}
	if (problems.length) throw new Error(`The plan still fails its checks after ${MAX_SENT_BACK} corrections:\n${problems.map((p) => `- ${p}`).join("\n")}`);
	if (!plan.revisions.length) plan.revisions.push({ at: new Date().toISOString(), by: "opus", reason: "First plan from the evidence.", summary: `${plan.modules.length} modules` });
	return plan;
}
