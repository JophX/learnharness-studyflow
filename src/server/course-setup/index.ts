/**
 * C10: the course setup pipeline (DESIGN 5.5) as resumable stages over one course folder. Each stage leaves its result in
 * the files its own module writes (exam bank, skill map, blueprint) or in the setup state, so a stage that finished is never
 * repeated; one that failed or was killed (left "running") is repeated from its start, with the ones after it.
 * Three phases the learner sees (user, 12 Nov): 1 gather the course (roles to blueprint, by itself); 2 create the plan, a button
 * that opens the course check (a chat with probe_next over the skill map) and, when it ends, writes the plan fitted to it;
 * 3 preview and the yes. So the pipeline halts for the learner twice: before phase 2 (awaiting "probe": the press, then the
 * check) and at the preview (nothing is written before the yes). Planning without the check happens only when the learner
 * says so (skipProbe); the plan is then marked not fitted and the lessons fit it.
 * State: data/setup/<folder>.json. Assignments and dates are StudyFlow's: the plan reads them from it and nothing here collects them. The StudyFlow side goes through a port (core/passport-patch.ts), so a test needs no StudyFlow.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import type { CoursePlan } from "../../core/contracts/course-plan.ts";
import type { DocRole } from "../../core/doc-role.ts";
import { passportPatchOf, moduleRef, linkSummary, type DryRun, type ExistingPart, type PartLink, type PassportPatch, type StudyflowPort } from "../../core/passport-patch.ts";
import type { PiEngine } from "../../agent/models.ts";
import { getFolder, savedPlan, savePlan, updateFolderMeta } from "../../store/folders.ts";
import { checkConcluded, checkResult, fitToCheck } from "../../store/know-check.ts";
import { markUnfitted } from "../../core/plan-fit.ts";
import { getProfile } from "../../store/learner.ts";
import { checkOf } from "../learner-model.ts";
import { retrievedContext } from "../../store/learner-facts.ts";
import type { TopicSeed } from "../../core/topic-seed.ts";
import { courseTopicEvidence } from "../lesson-plan/topic-path.ts";
import { studyDocs } from "../../store/library.ts";
import { classifyUnsureRoles } from "../doc-roles.ts";
import { inferCourseName } from "../course-name.ts";
import { buildExamBank, examDocs } from "./exams.ts";
import { calendarEntriesFor, planContextFor, planEvidence, readStudyflowParts, writeCoursePlan } from "./plan.ts";
import { ensureStudyflowCourse, studyflowPort, studyflowToday, type StudyflowToday } from "../studyflow.ts";
import { buildBlueprint, draftSkillMap, MATERIAL_ROLES, readSkillMap, tagExamBank } from "./skill-map.ts";
import { readBank } from "./exams.ts";
import type { ModulePart, PlanSkeleton } from "../../core/plan-parts.ts";
import { createWatchdog, markStale, STAGE_STALL_MS, plainDuration, plainFailure } from "./watch.ts";
import { withFeature } from "../../agent/call-guard.ts";
import { logRun } from "./run-log.ts";

export const STAGES = ["roles", "exams", "skills", "tags", "blueprint", "probe", "plan", "preview"] as const;
export type Stage = (typeof STAGES)[number];

export interface StageState {
	status: "pending" | "running" | "done" | "failed" | "waiting" | "skipped";
	at?: string;
	error?: string;
	/** The raw error behind `error`, for a collapsed "details" only. */
	detail?: string;
	/** What the stage is doing or found, one line. */
	note?: string;
	/** The last time the stage did anything (a model turn, a finished module); a stage quiet for too long is stopped. */
	beatAt?: string;
}
/** The plan as far as it got: a failed or stopped plan stage resumes from these instead of from the start. */
export interface PlanDraft { skeleton: PlanSkeleton; parts: Record<string, ModulePart> }
export interface SetupOptions {
	/** Minutes the learner can study before the exam; the hours rule is skipped without it. */
	capacityMin?: number;
	goal?: string;
	/** Plan without taking the probe. */
	skipProbe?: boolean;
	/** The learner's own course (made from a topic): planned as a deep dive (setup/course-plan-deep.md), saved straight as the course, and nothing of it goes to StudyFlow. */
	own?: boolean;
	/** Where the topic came from (core/topic-seed.ts): the chat, the passage, the detours. Kept on the plan for each lesson's planner. */
	seed?: TopicSeed;
}
export interface Preview {
	dryRun: DryRun;
	patch: PassportPatch;
	/** `link` is the StudyFlow part the module is tied to (its hours stay StudyFlow's); absent: the module is added as a new part. */
	modules: { id: string; title: string; ref: string; hours: number; link?: PartLink }[];
}
export interface SetupState {
	version: 1;
	folder: string;
	startedAt: string;
	updatedAt: string;
	options: SetupOptions;
	stages: Record<Stage, StageState>;
	/** What the learner has to do before it goes on: "probe", press Create the plan and take the check; "confirm", the yes. */
	awaiting?: "probe" | "confirm";
	/** The course check's chat, once it is open. */
	probeChat?: string;
	plan?: CoursePlan;
	/** Kept while the plan stage is unfinished; cleared when it finishes or the material changes. */
	planDraft?: PlanDraft;
	preview?: Preview;
	applied?: { at: string; courseId: string; key: string };
}

export interface StageContext {
	folder: string;
	state: SetupState;
	deps: SetupDeps;
	progress(note: string): void;
	/** Something happened (a model turn, a tool): keeps the stage from being stopped as silent. */
	beat(): void;
	/** Aborted when the stage is stopped; passing it on ends the model child process with its whole tree. */
	signal: AbortSignal;
}
export type StageFn = (ctx: StageContext) => Promise<void | { skipped: string }>;
export interface SetupDeps {
	studyflow: StudyflowPort;
	engines?: { extractor?: PiEngine; planner?: PiEngine };
	/** Reads StudyFlow's calendar for the plan; default is the live StudyFlow. For tests. */
	today?: () => Promise<StudyflowToday>;
	/** Makes sure the course exists in StudyFlow and the folder is tied to it; default registers it (ensureStudyflowCourse). For tests. */
	ensureCourse?: (folder: string) => Promise<{ code?: string; created: boolean }>;
	/** Replaces a stage's work; for tests. */
	stages?: Partial<Record<Stage, StageFn>>;
	/** Silence that stops a stage, in ms; default STAGE_STALL_MS. For tests. */
	stallMs?: number;
	/** Gather the course only (roles to blueprint, the check's wait), never the plan, and write nothing to StudyFlow: what material arriving runs (material/pipeline.ts). */
	gatherOnly?: boolean;
}

// ─── State ────────────────────────────────────────────────────────────────

const stateFile = (folder: string) => path.join(PATHS.data, "setup", `${folder.replace(/[^\p{L}\p{N}_-]+/gu, "-")}.json`);

export function readSetup(folder: string): SetupState | null {
	try {
		const s = JSON.parse(fs.readFileSync(stateFile(folder), "utf8")) as SetupState;
		return s.version === 1 ? s : null;
	} catch {
		return null;
	}
}
export function writeSetup(state: SetupState): void {
	const file = stateFile(state.folder);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	state.updatedAt = new Date().toISOString();
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(state, null, 1) + "\n");
	fs.renameSync(tmp, file);
}
function freshState(folder: string, options: SetupOptions): SetupState {
	const now = new Date().toISOString();
	return { version: 1, folder, startedAt: now, updatedAt: now, options, stages: Object.fromEntries(STAGES.map((s) => [s, { status: "pending" }])) as Record<Stage, StageState> };
}

// ─── The stages ───────────────────────────────────────────────────────────

const hasRole = (folder: string, roles: readonly DocRole[]) => studyDocs(folder).some((d) => d.role && roles.includes(d.role));

/** Study minutes before the exam from the probe's weekly hours and the folder's exam date, when both are known. */
function defaultCapacity(folder: string): number | undefined {
	const weekly = checkOf(folder).assessment?.goal?.weeklyHours;
	const exam = getFolder(folder)?.examDate;
	if (!weekly || !exam) return undefined;
	const weeks = (Date.parse(exam) - Date.now()) / (7 * 86_400_000);
	return weeks > 0 ? Math.round(weekly * 60 * weeks) : undefined;
}

const DEFAULT_STAGES: Record<Exclude<Stage, "probe" | "preview">, StageFn> = {
	roles: async ({ folder, deps }) => {
		await classifyUnsureRoles(folder, deps.engines?.extractor);
	},
	exams: async ({ folder, deps, progress }) => {
		if (!examDocs(folder).length) return { skipped: "No old exams." };
		const bank = await buildExamBank(folder, deps.engines?.extractor, { onProgress: (n, of, title) => progress(`${n} of ${of}: ${title}`) });
		if (bank.failed.length) progress(`${bank.failed.length} exam file(s) could not be read`);
	},
	skills: async ({ folder, deps }) => {
		if (!hasRole(folder, MATERIAL_ROLES)) return { skipped: "No lecture material." };
		if (!readSkillMap(folder)) await draftSkillMap(folder, deps.engines?.extractor);
	},
	tags: async ({ folder, deps }) => {
		if (!readBank(folder)?.exams.length || !readSkillMap(folder)) return { skipped: "Needs old exams and a skill map." };
		await tagExamBank(folder, deps.engines?.extractor);
	},
	blueprint: async ({ folder }) => {
		if (!readBank(folder)?.exams.length) return { skipped: "No exam bank." };
		buildBlueprint(folder);
	},
	plan: async ({ folder, state, deps, progress, beat, signal }) => {
		const capacityMin = state.options.capacityMin ?? defaultCapacity(folder);
		const own = Boolean(state.options.own);
		// Assignments and dates are StudyFlow's: read from it, never taken from the documents. A course of the learner's own has none.
		const calendar = own ? [] : calendarEntriesFor(folder, await (deps.today ?? studyflowToday)());
		// The course's parts in StudyFlow (a pure read); without it the plan is made without them and the evidence says so.
		const studyflowParts = own ? undefined : await readStudyflowParts(getFolder(folder)?.studyflowCode, deps.studyflow);
		if (studyflowParts && "unavailable" in studyflowParts) progress(`Planned without StudyFlow's parts: ${studyflowParts.unavailable}`);
		const title = getFolder(folder)?.title ?? folder;
		// A course of their own is a deep dive (12 Nov core audit, finding 1): who they are, where it came from, their projects and a research pass.
		const deep = own ? courseTopicEvidence([title, state.options.goal].filter(Boolean).join(". "), state.options.seed, { profile: getProfile, remembered: (t) => retrievedContext({ title: t, folder }, new Date(), undefined, "", 1400) }) : undefined;
		const unfitted = !own && state.stages.probe.status === "skipped";
		const others = own ? "" : await import("../learner-model.ts").then((m) => m.modelLadderText(folder)).catch(() => "");
		const evidence = planEvidence(folder, { calendar, ...(others ? { others } : {}), ...(studyflowParts ? { studyflowParts } : {}), ...(own ? { own } : {}), ...(unfitted ? { unfitted } : {}), ...(capacityMin !== undefined ? { capacityMin } : {}), ...(state.options.goal ? { goal: state.options.goal } : {}), ...(deep ? { deep: deep.md } : {}) });
		const context = planContextFor(folder, { calendar, ...(studyflowParts ? { studyflowParts } : {}), ...(capacityMin !== undefined ? { capacityMin } : {}) });
		if (deep) Object.assign(context, { deepDive: true, citable: { urls: deep.research.urls, paths: deep.paths } });
		const plan = await writeCoursePlan({ folder, slug: folder, evidence, context, ...(deps.engines?.planner ? { engine: deps.engines.planner } : {}), onProblems: (p) => progress(`Sent back: ${p.length} problem(s)`), onProgress: progress, onBeat: beat, signal, ...(state.planDraft ? { draft: state.planDraft } : {}), onDraft: (d) => { state.planDraft = d; writeSetup(state); }, ...(deep ? { deep: { research: deep.research } } : {}) });
		// Fitted by code to the check as well (core/plan-fit.ts): what they hold is cut to a short check whatever the writer did,
		// and a plan finished from modules written before the check (a resumed draft) is fitted all the same.
		const fitted = own ? undefined : fitToCheck(folder, plan);
		if (fitted) progress(fitted.summary);
		const done = own ? plan : fitted?.plan ?? markUnfitted(plan);
		state.plan = { ...done, title: done.title || title };
		delete state.planDraft;
	},
};

/** A course of the learner's own has no StudyFlow side to preview or confirm: the plan is the course as soon as it is written. */
async function ownFinishStage({ folder, state }: StageContext): Promise<void> {
	if (!state.plan) throw new Error("There is no plan to save.");
	const plan: CoursePlan = structuredClone(state.plan);
	plan.revisions.push({ at: new Date().toISOString(), by: "code", reason: "Made from a topic.", summary: `${plan.modules.length} modules` });
	// Each lesson's planner reads where the course came from (lesson-plan/topic-path.ts seed.md).
	if (state.options.seed) plan.seed = state.options.seed;
	savePlan(folder, plan);
	state.plan = plan;
	// The course page opens on what it is for. No "I assumed ..." line about them (opening policy item 4): the first lesson finds out.
	updateFolderMeta(folder, { goal: plan.goal.statement.trim() });
	// The first lesson is prepared now, so it is there when the learner opens the course.
	void import("../lesson-plan/triggers.ts").then((m) => m.courseFirstTouched(folder)).catch(() => undefined);
}

async function previewStage({ folder, state, deps }: StageContext): Promise<void> {
	if (!state.plan) throw new Error("There is no plan to preview.");
	const courseId = getFolder(folder)?.studyflowCode;
	// A module linked to a StudyFlow part: the part must still be there (read again now), and it stays StudyFlow's.
	let parts: ExistingPart[] = [];
	let linkProblem: string | undefined;
	if (state.plan.modules.some((m) => m.studyflowPart) && courseId && deps.studyflow.parts) {
		try {
			parts = (await deps.studyflow.parts(courseId)) ?? [];
			const gone = state.plan.modules.filter((m) => m.studyflowPart && !parts.some((p) => p.id === m.studyflowPart));
			if (gone.length) linkProblem = `StudyFlow no longer has the part linked to ${gone.map((m) => `${m.id} (${m.title})`).join(", ")}; nothing is written. Run the plan again.`;
		} catch (e) {
			linkProblem = `StudyFlow's parts could not be read to check the links: ${e instanceof Error ? e.message : String(e)}`;
		}
	}
	const patch = passportPatchOf(state.plan, folder, courseId, parts);
	let dryRun: DryRun;
	if (linkProblem) dryRun = { ok: false, summary: linkProblem, warnings: [] };
	else if (!patch.items.length) dryRun = { ok: true, summary: linkSummary(patch), warnings: [] };
	else {
		try {
			dryRun = await deps.studyflow.dryRun(patch);
		} catch (e) {
			dryRun = { ok: false, summary: e instanceof Error ? e.message : String(e), warnings: [] };
		}
		if (patch.links?.length) dryRun = { ...dryRun, summary: `${linkSummary(patch)} ${dryRun.summary}` };
	}
	const linkOf = (ref: string) => patch.links?.find((l) => l.ref === ref);
	state.preview = {
		dryRun,
		patch,
		modules: state.plan.modules.map((m) => {
			const ref = moduleRef(folder, m.id);
			const link = linkOf(ref);
			return { id: m.id, title: m.title, ref, hours: link ? parts.find((p) => p.id === link.partId)?.hours ?? 0 : patch.items.find((i) => i.ref === ref)?.hours ?? 0, ...(link ? { link } : {}) };
		}),
	};
}

// ─── Running ──────────────────────────────────────────────────────────────

// Kept on globalThis: the dev server loads this module once per route bundle and again after a reload, and a second copy
// with its own empty map would say "not running" for a setup that is, so the page would stop watching it.
const running: Map<string, Promise<SetupState>> = ((globalThis as { __lhSetupRunning?: Map<string, Promise<SetupState>> }).__lhSetupRunning ??= new Map());

/** Starts or resumes the pipeline and resolves when it halts (for the probe or the yes), fails, or finishes. */
export function runSetup(folder: string, deps: SetupDeps, options: SetupOptions = {}): Promise<SetupState> {
	const going = running.get(folder);
	if (going) return going;
	const p = run(folder, deps, options).finally(() => running.delete(folder));
	running.set(folder, p);
	return p;
}
/** Whether a run is going in this process. */
export const isRunning = (folder: string) => running.has(folder);

/** The saved state as the page should see it: a stage left "running" by a server that died shows as stopped (and is saved so). */
export function viewSetup(folder: string): SetupState | null {
	const saved = readSetup(folder);
	const view = markStale(saved, isRunning(folder));
	if (view && view !== saved) writeSetup(view);
	return view;
}

async function run(folder: string, deps: SetupDeps, options: SetupOptions): Promise<SetupState> {
	const state = readSetup(folder) ?? freshState(folder, options);
	state.options = { ...state.options, ...options };
	const awaitingBefore = state.awaiting;
	delete state.awaiting;
	// A new course is created in StudyFlow too, so the setup never stops at "not tied to a StudyFlow course". A failure here is left for the preview to say.
	// Not on a gather by itself (material arriving): StudyFlow is written only when the learner sets the course up.
	if (!state.options.own && !deps.gatherOnly) try { await (deps.ensureCourse ?? ensureStudyflowCourse)(folder); } catch (e) { logRun(folder, { stage: "roles", note: `StudyFlow course not created: ${e instanceof Error ? e.message : String(e)}`.slice(0, 600) }); }
	// The course's full name, when StudyFlow gives only its code: read from the gathered course PM, kept here (never written to StudyFlow).
	inferCourseName(folder);
	const save = () => writeSetup(state);
	const ctxOf = (stage: Stage, signal: AbortSignal, onBeat: () => void): StageContext => ({
		folder, state, deps, signal,
		progress: (note) => { state.stages[stage].note = note; state.stages[stage].beatAt = new Date().toISOString(); onBeat(); save(); },
		beat: () => { onBeat(); const now = Date.now(); const last = Date.parse(state.stages[stage].beatAt ?? ""); if (!(now - last < 5000)) { state.stages[stage].beatAt = new Date(now).toISOString(); save(); } },
	});

	/** False when the stage failed. A stage left "running" by a killed run counts as not done. */
	const exec = async (stage: Stage, fn: StageFn): Promise<boolean> => {
		const st = state.stages[stage];
		if (st.status === "done" || st.status === "skipped") return true;
		// A stage that failed or was left running is carried on (Resume, a restart): its run keeps the budget it already spent (call-guard.ts).
		const resume = st.status === "failed" || st.status === "running";
		Object.assign(st, { status: "running", at: new Date().toISOString(), beatAt: new Date().toISOString() });
		delete st.error;
		delete st.detail;
		delete st.note;
		save();
		// A stage that does nothing for too long is stopped with a plain reason, and its model child is ended (the abort).
		const stallMs = deps.stallMs ?? STAGE_STALL_MS;
		const abort = new AbortController();
		let stalled: (e: Error) => void = () => {};
		const stall = new Promise<never>((_, reject) => { stalled = reject; });
		const dog = createWatchdog(stallMs, () => {
			const e = new Error(`Stopped: nothing happened for ${plainDuration(stallMs)} (${st.note ?? "no step reported"}). Press Resume to carry on${stage === "plan" ? " from the last finished module" : ""}.`);
			abort.abort(e);
			stalled(e);
		});
		try {
			const work = withFeature(`setup:${stage}`, `setup:${folder}:${stage}`, () => fn(ctxOf(stage, abort.signal, dog.beat)), { resume });
			work.catch(() => {}); // after a stop its late failure is not news
			const out = await Promise.race([work, stall]);
			if (out && "skipped" in out) Object.assign(st, { status: "skipped", note: out.skipped });
			else st.status = "done";
			save();
			return true;
		} catch (e) {
			const raw = e instanceof Error ? e.message : String(e);
			const plain = plainFailure(raw, stage);
			if (plain !== raw) logRun(folder, { stage, note: `failed: ${raw.slice(0, 600)}` });
			Object.assign(st, { status: "failed", error: plain, ...(plain !== raw ? { detail: raw.slice(0, 600) } : {}) });
			save();
			return false;
		} finally {
			dog.stop();
		}
	};
	const fnOf = (stage: Stage): StageFn => deps.stages?.[stage] ?? (DEFAULT_STAGES as Record<string, StageFn>)[stage]!;

	if (!(await exec("roles", fnOf("roles")))) return state;
	// The exam bank and the skill map read different documents; two at a time.
	const pair = await Promise.all((["exams", "skills"] as const).map((s) => exec(s, fnOf(s))));
	if (pair.includes(false)) return state;
	for (const stage of ["tags", "blueprint"] as const) if (!(await exec(stage, fnOf(stage)))) return state;

	const probe = state.stages.probe;
	// Setups saved by the version that skipped the check by itself (11 Nov) never had the learner's say: before a plan exists they
	// wait for phase 2 like any other. (The 11 Nov complaint was a self-rating form and a course-page button, not this check.)
	if (probe.status === "skipped" && !state.options.skipProbe && !state.options.own && !state.plan && !state.applied) {
		Object.assign(probe, { status: "pending" });
		delete probe.note;
	}
	if (probe.status !== "done" && probe.status !== "skipped") {
		if (state.options.own) Object.assign(probe, { status: "skipped", note: "A course of your own: the lessons find out what you know." });
		else if (state.options.skipProbe) Object.assign(probe, { status: "skipped", note: "Planned without the check: not fitted to what you know yet; the lessons fit it." });
		else {
			// Phase 2 waits for the learner: Create the plan opens the check (createPlan, openCheck); its end carries on (checkFinished).
			Object.assign(probe, { status: "waiting" });
			if (!state.probeChat) probe.note = "Press Create the plan: a short conversation about what you already know comes first.";
			state.awaiting = "probe";
			save();
			return state;
		}
		save();
	}
	// Material arriving gathers the course and stops: the plan is written only when the learner asks (a plan that exists shows as stale).
	if (deps.gatherOnly) { if (awaitingBefore && !state.awaiting) state.awaiting = awaitingBefore; save(); return state; }
	if (!(await exec("plan", fnOf("plan")))) return state;
	if (!(await exec("preview", deps.stages?.preview ?? (state.options.own ? ownFinishStage : previewStage)))) return state;
	if (state.options.own) { delete state.awaiting; save(); return state; }
	if (state.applied?.key !== applyKey(state)) state.awaiting = "confirm";
	save();
	return state;
}

/** The same plan and facts give the same key, so a repeated yes writes nothing twice. */
function applyKey(state: SetupState): string {
	const patch = state.preview?.patch;
	return `setup:${state.folder}:${crypto.createHash("sha1").update(JSON.stringify(patch ?? null)).digest("hex").slice(0, 16)}`;
}

/** The yes: writes the passport once, reads the node ids back into the plan, and saves the plan as the course. */
export async function applySetup(folder: string, deps: SetupDeps): Promise<SetupState> {
	const state = readSetup(folder);
	if (!state?.preview || !state.plan) throw new Error("There is no preview to apply yet: run the setup first.");
	const key = applyKey(state);
	if (state.applied?.key === key) return state;
	if (!state.preview.dryRun.ok) throw new Error(`StudyFlow's dry run did not pass: ${state.preview.dryRun.summary}`);
	const patch = state.preview.patch;
	// Only the modules with no part in StudyFlow are written; with none, StudyFlow is not called at all.
	const result = patch.items.length ? await deps.studyflow.apply(patch, key) : { courseId: patch.courseId ?? "", nodes: [] };
	if (!result.courseId) throw new Error("This folder is not tied to a StudyFlow course; nothing was saved in the course.");
	const plan: CoursePlan = structuredClone(state.plan);
	for (const m of plan.modules) {
		const ref = moduleRef(folder, m.id);
		const link = patch.links?.find((l) => l.ref === ref);
		if (link) { m.studyflow = { courseId: result.courseId, nodeId: link.partId, ref }; continue; }
		const node = result.nodes.find((n) => n.ref === ref);
		if (!node?.nodeId) throw new Error(`StudyFlow did not return a node for module ${m.id} (${m.title}); nothing was saved in the course.`);
		m.studyflow = { courseId: result.courseId, nodeId: node.nodeId, ref };
	}
	plan.revisions.push({ at: new Date().toISOString(), by: "code", reason: "Written to StudyFlow after the learner's yes.", summary: `${plan.modules.length} modules tied to nodes in ${result.courseId} (${patch.links?.length ?? 0} linked to existing parts, ${patch.items.length} added)` });
	savePlan(folder, plan);
	state.plan = plan;
	state.applied = { at: new Date().toISOString(), courseId: result.courseId, key };
	delete state.awaiting;
	writeSetup(state);
	// T3 (docs 3.2): the course's setup finished, so its first lesson is prepared now.
	void import("../lesson-plan/triggers.ts").then((m) => m.courseFirstTouched(folder)).catch(() => undefined);
	return state;
}

/** Which stages a new file of this role feeds. The plan and the preview follow all of them. */
const FEEDS: Record<DocRole, Stage[]> = {
	course_pm: [],
	web_page: [],
	other: [],
	reading: ["skills", "tags", "blueprint"],
	assignment_instructions: [],
	lecture_notes: ["skills", "tags", "blueprint"],
	lecture_slides: ["skills", "tags", "blueprint"],
	exercise: ["skills", "tags", "blueprint"],
	formula_sheet: ["skills", "tags", "blueprint"],
	old_exam: ["exams", "tags", "blueprint"],
	exam_solutions: ["exams", "tags", "blueprint"],
	// Code, and the learner's own work, teach no new skill: own work is evidence about them (material/connect.ts), read after the skills.
	course_code: [],
	own_work: [],
	feedback: [],
};

/** A new file in a folder that is set up: only what it feeds is run again, then the plan and the preview. */
export function addFileToSetup(folder: string, role: DocRole | undefined, deps: SetupDeps, options: SetupOptions = {}): Promise<SetupState> {
	return addFilesToSetup(folder, [role], deps, options);
}

/** Several new files at once (a whole search for course material): the stages any of their roles feeds run again, once. A file without a role starts from the roles stage. */
export function addFilesToSetup(folder: string, roles: readonly (DocRole | undefined)[], deps: SetupDeps, options: SetupOptions = {}): Promise<SetupState> {
	const state = readSetup(folder);
	if (state) {
		const stages = new Set<Stage>(["plan", "preview"]);
		for (const role of roles.length ? roles : [undefined]) for (const s of role ? FEEDS[role] : (["roles"] as Stage[])) stages.add(s);
		for (const stage of stages) state.stages[stage] = { status: "pending" };
		delete state.planDraft; // the material changed: a half-written plan no longer fits it
		if (stages.has("skills")) delete (state.stages as Partial<Record<Stage, StageState>>).skills?.note;
		delete state.awaiting;
		writeSetup(state);
	}
	return runSetup(folder, deps, options);
}

/**
 * Material arrived (material/pipeline.ts): the stages its roles feed run again, then the setup stops before the plan. A course
 * never set up is gathered as far as phase 2 (it then waits for Create the plan, as any other); a course with a plan keeps it,
 * and the course page shows it as older than the material. `roles` absent: every stage that has not finished.
 */
export function gatherCourse(folder: string, roles: readonly (DocRole | undefined)[] | undefined, deps: SetupDeps): Promise<SetupState> {
	const state = readSetup(folder);
	if (state && roles) {
		const stages = new Set<Stage>();
		for (const role of roles) for (const s of role ? FEEDS[role] : []) stages.add(s);
		for (const stage of stages) state.stages[stage] = { status: "pending" };
		if (stages.size) delete state.planDraft; // the material changed: a half-written plan no longer fits it
		writeSetup(state);
	}
	return runSetup(folder, { ...deps, gatherOnly: true });
}

// ─── Phase 2: the course check, then the plan ─────────────────────────────

/** The live StudyFlow: what the setup page and the check's end run with. */
export const setupDeps = (): SetupDeps => ({ studyflow: studyflowPort() });

/** The check's result in one line ("You already hold 4 of 18 concepts"). */
const resultLine = (folder: string) => checkResult(folder)?.summary.text.split(":")[0] ?? "Check done.";

/**
 * The learner pressed Create the plan. With a finished check the plan is written from it now; without one the check comes
 * first: `{ check: true }`, and the page opens the check's chat (the one already open, `chat`, or a new one; see openCheck).
 */
export function createPlan(folder: string, deps: SetupDeps): { check: true; chat?: string } | { check: false } {
	const state = readSetup(folder);
	if (!state) throw new Error("Gather the course first.");
	if (!checkConcluded(folder)) return { check: true, ...(state.probeChat ? { chat: state.probeChat } : {}) };
	void checkFinished(folder, deps).catch(() => undefined);
	return { check: false };
}

/** The check's chat was opened from the setup page: the page links back to it while it runs. */
export function openCheck(folder: string, chatId: string): SetupState | null {
	const state = readSetup(folder);
	if (!state) return null;
	state.probeChat = chatId;
	Object.assign(state.stages.probe, { status: "waiting", note: "The check is open: answer in the chat; the plan is written when it ends." });
	state.awaiting = "probe";
	writeSetup(state);
	return state;
}

/**
 * The course check ended (probe_next stopped, or the plan button found one finished). What happens depends on where the course is:
 *  - setup before the yes: the check completes phase 2's first half and the plan is written from it. A plan stage that stopped
 *    partway resumes from the modules already written (its draft) and is fitted by code at the end; a plan already written
 *    without the check is fitted by code and previewed again. Neither writes the plan again.
 *  - a course already set up: its saved plan is fitted by code (pitch, start, minutes), its content kept. No model call.
 * A setup still running is left to finish first; this runs again when it does.
 */
export async function checkFinished(folder: string, deps: SetupDeps = setupDeps()): Promise<"queued" | "setup" | "refit" | "lesson"> {
	const going = running.get(folder);
	if (going) {
		void going.finally(() => checkFinished(folder, deps)).catch(() => undefined);
		return "queued";
	}
	const state = readSetup(folder);
	if (state && !state.applied && !state.options.own) {
		Object.assign(state.stages.probe, { status: "done", at: new Date().toISOString(), note: resultLine(folder) });
		delete state.options.skipProbe;
		delete state.awaiting;
		const written = Boolean(state.plan && state.stages.plan.status === "done");
		if (written) {
			const fitted = fitToCheck(folder, state.plan!);
			if (fitted) { state.plan = fitted.plan; state.stages.plan.note = fitted.summary; }
			state.stages.preview = { status: "pending" };
		}
		writeSetup(state);
		runSetup(folder, deps).catch(() => undefined); // failures live in the setup state the page shows
		return written ? "refit" : "setup";
	}
	const plan = savedPlan(folder);
	const fitted = plan ? fitToCheck(folder, plan) : null;
	if (fitted) {
		savePlan(folder, fitted.plan);
		if (state) {
			state.plan = fitted.plan;
			Object.assign(state.stages.probe, { status: "done", at: new Date().toISOString(), note: resultLine(folder) });
			writeSetup(state);
		}
	}
	// The next lesson is prepared now, from the fitted plan and the check's skill states.
	void import("../lesson-plan/triggers.ts").then((m) => m.courseFirstTouched(folder)).catch(() => undefined);
	return fitted ? "refit" : "lesson";
}
