/**
 * The lesson planner (docs/LESSON_ARCHITECTURE.md 3.1-3.8): Opus on the `planner` session role writes one runbook from the
 * evidence pack, checked by the shape check and validateRunbook inside its own turns. A failed check comes back in words and is repaired with a patch of
 * only the flagged fields (`patch_runbook`, hundreds of tokens, not a rewrite of the whole plan); a third failure ends the
 * attempt, marks the runbook failed and leaves the lesson on today's path. Never a loop: one submit, at most two repairs
 * (one more whole submit is tolerated), then a 10-minute backoff for that lesson. One planner run at a time app-wide; a run for a key already running is joined.
 * A runbook whose input key is unchanged is served from data/runbooks/ with no model call.
 *
 * Every run ends, within a bounded time, in a saved runbook or in a failure whose reason is logged (<lesson>.log.jsonl),
 * kept in the course index (`error`) and shown in the app's status (status.ts). 10 Nov: a submit cut off at a 4-minute
 * turn cap left a lesson taught with no plan, and no reason anywhere a person could see it.
 */
import { EventEmitter } from "node:events";
import { Type } from "typebox";
import type { Runbook } from "../../core/contracts/runbook.ts";
import { completeRunbook, runbookShapeProblems } from "../../core/runbook-shape.ts";
import { applyRunbookPatches, MAX_PATCHES, type RunbookPatch } from "../../core/runbook-patch.ts";
import { validateRunbook } from "../../core/runbook-validate.ts";
import { setupPrompt } from "../../agent/setup-prompts.ts";
import { learnerPage } from "../../agent/prompt-segments.ts";
import { effectiveSettings } from "../stores.ts";
import { runSubmitAgent } from "../../agent/subagents/submit-agent.ts";
import type { PiEngine } from "../../agent/models.ts";
import { withFeature } from "../../agent/call-guard.ts";
import { readTool } from "../../agent/tools/read.ts";
import { grepTool } from "../../agent/tools/grep.ts";
import { searchProvider } from "../search.ts";
import { researchTools, researchToolsLine } from "./research.ts";
import { RESEARCH_TURNS } from "./topic-path.ts";
import { appendRunbookLog, readRunbook, readRunbookIndex, setRunbookStatus, writeRunbook } from "../../store/runbooks.ts";
import { engineForSession } from "../chat-handler.ts";
import { createWatchdog, plainDuration } from "../course-setup/watch.ts";
import { buildEvidence, KIT_VERSION, PROMPT_VERSION, type EvidencePack, type EvidenceRequest } from "./evidence.ts";
import { machineHas } from "./machine-probe.ts";
import { endRun, resetPlannerStatus, trackRun, updateRun } from "./status.ts";

export const PLAN_EFFORT = "high" as const;
/** One model turn may stream this long. The runbook is one submit of at most PLANNER_MAX_OUTPUT_TOKENS (32k): at a slow
 *  70 tokens a second that is 7.6 minutes. 10 Nov: runbooks with help ladders reach 25k tokens, and a 4-minute cap ended
 *  one at 240 s. The call guard's own cap (TURN_MAX_MS, 10 minutes) stays above it. */
export const LESSON_TURN_MAX_MS = 8 * 60_000;
/** No model turn has finished for this long: the run has stalled (a stream that never ends, a tool that never returns, an
 *  abort that never lands) and is stopped. A healthy turn ends within LESSON_TURN_MAX_MS. */
export const PLAN_STALL_MS = LESSON_TURN_MAX_MS + 2 * 60_000;
/** The whole run (reading, the submit, its one send-back) is stopped after this, whatever it is doing. */
export const PLAN_RUN_MAX_MS = 30 * 60_000;
/** Reading turns, the submit, and the repairs. */
const READ_TURNS = 14;
/** Checks that may fail before the run is over: the first submit and two repairs. */
export const MAX_ATTEMPTS = 3;
/** Whole submits allowed (the first, and one rewrite if the model ignores the patch tool); every further fix is a patch. */
const MAX_FULL_SUBMITS = 2;
/** After a failure the same lesson is not planned again for this long (ms). */
export const BACKOFF_MS = 10 * 60_000;
const SUBMIT_TOOL = "submit_runbook";
const PATCH_TOOL = "patch_runbook";

/** The planner's prompt: how this learner wants to be taught (their own words, the same page that tops the teacher's prompt),
 *  then the planning doctrine and the lab rules. `switches`: the prompt-override switches, so an edited page reaches both.
 *  `topic`: a topic of their own (topic-path.ts), which adds how such a lesson is planned (where it came from, their projects, research). */
export const lessonPlanPrompt = (switches: Record<string, boolean> = {}, topic = false): string => [learnerPage(switches), setupPrompt("lesson-plan.md"), ...(topic ? [setupPrompt("lesson-plan-topic.md", switches)] : []), setupPrompt("lab-spec.md")].filter(Boolean).join("\n\n");
export const promptSwitches = (): Record<string, boolean> => {
	try {
		return effectiveSettings().agent.prompts ?? {};
	} catch {
		return {};
	}
};

export type PrepareOutcome =
	| { status: "cached"; runbook: Runbook }
	| { status: "generated"; runbook: Runbook; attempts: number }
	| { status: "failed"; error: string; problems: string[]; attempts: number }
	| { status: "backoff"; retryInMs: number };

export interface PrepareArgs extends EvidenceRequest {
	/** normal: the next lesson, ahead of time. urgent: a lesson that is starting now (logged; the same single attempt rules). */
	mode?: "normal" | "urgent";
	/** Why this run is wanted, for the log (for example "prompt version 3 → 4"); by default it is worked out from the index. */
	reason?: string;
	engine?: PiEngine;
	submitAgent?: typeof runSubmitAgent;
	/** Called once with the saved runbook (labs are built from it by code). Errors are logged, never thrown. */
	afterSave?: (rb: Runbook) => void | Promise<void>;
	signal?: AbortSignal;
	now?: () => number;
	/** Test seams for the bounds (default PLAN_STALL_MS and PLAN_RUN_MAX_MS). */
	stallMs?: number;
	runMaxMs?: number;
}

interface PlannerMem { inflight: Map<string, Promise<PrepareOutcome>>; failedAt: Map<string, number>; queue: Promise<unknown>; saved: EventEmitter }
/** globalThis-backed: one queue and one set of runs for every Next module entry (a route, the StudyFlow timer). */
const mem: PlannerMem = ((globalThis as typeof globalThis & { __lhLessonPlanner?: PlannerMem }).__lhLessonPlanner ??= { inflight: new Map(), failedAt: new Map(), queue: Promise.resolve(), saved: new EventEmitter() });
mem.saved.setMaxListeners(0);
/** For tests. */
export function resetLessonPlanState(): void { mem.inflight.clear(); mem.failedAt.clear(); mem.queue = Promise.resolve(); mem.saved.removeAllListeners(); resetPlannerStatus(); }

const keyOf = (a: { course: string; lesson: string }) => `${a.course}/${a.lesson}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The plan for one lesson: from the cache when its input key is unchanged, otherwise from one planner run. Never throws. */
export function prepareRunbook(args: PrepareArgs): Promise<PrepareOutcome> {
	const k = keyOf(args);
	const running = mem.inflight.get(k);
	if (running) return running;
	const p = prepare(args).catch((e): PrepareOutcome => ({ status: "failed", error: message(e), problems: [], attempts: 0 })).finally(() => { mem.inflight.delete(k); });
	mem.inflight.set(k, p);
	return p;
}

/**
 * The plan for one lesson the moment it is saved (its labs may still be building), or why there is none. `start` asks for
 * it (it joins a run already going for the lesson); the saved signal of any run for the lesson answers first. Never throws.
 */
export function planSaved(course: string, lesson: string, start: () => Promise<PrepareOutcome>): Promise<{ runbook: Runbook } | { failed: string }> {
	const k = keyOf({ course, lesson });
	return new Promise((resolve) => {
		let done = false;
		const onSaved = (rb: Runbook) => finish({ runbook: rb });
		const finish = (v: { runbook: Runbook } | { failed: string }) => { if (done) return; done = true; mem.saved.off(k, onSaved); resolve(v); };
		mem.saved.on(k, onSaved);
		Promise.resolve().then(start).then(
			(out) => finish(out.status === "generated" || out.status === "cached" ? { runbook: out.runbook } : { failed: out.status === "failed" ? out.error : `A plan for this lesson failed a few minutes ago; it is tried again after ${plainDuration(out.retryInMs)}.` }),
			(e) => finish({ failed: message(e) }),
		);
	});
}

async function prepare(args: PrepareArgs): Promise<PrepareOutcome> {
	const now = args.now ?? Date.now;
	const k = keyOf(args);
	const mode = args.mode ?? "normal";
	let pack: EvidencePack;
	try {
		pack = await buildEvidence(args);
	} catch (e) {
		// No run started: the reason is logged and kept, the status of a plan already on disk is left as it is.
		const error = `The material for the plan could not be gathered: ${message(e)}`;
		appendRunbookLog(args.course, args.lesson, { event: "failed", mode, error: error.slice(0, 400), problems: [] });
		const entry = readRunbookIndex(args.course)[args.lesson];
		setRunbookStatus(args.course, args.lesson, entry ? { status: entry.status, error } : { status: "failed", error });
		return { status: "failed", error, problems: [], attempts: 0 };
	}
	const entry = readRunbookIndex(args.course)[args.lesson];
	const existing = readRunbook(args.course, args.lesson);
	if (existing && entry && (entry.status === "ready" || entry.status === "opening-ready") && entry.inputKey === pack.key) return { status: "cached", runbook: existing };

	const last = mem.failedAt.get(k);
	if (last !== undefined && now() - last < BACKOFF_MS) return { status: "backoff", retryInMs: BACKOFF_MS - (now() - last) };

	const reason = args.reason ?? (!existing ? "no plan yet" : existing.provenance?.promptVersion !== PROMPT_VERSION ? `prompt version ${existing.provenance?.promptVersion ?? "?"} → ${PROMPT_VERSION}` : entry?.inputKey && entry.inputKey !== pack.key ? "its inputs changed" : "a fresh plan");
	// A runbook already on disk keeps being taught from by a lesson in progress; it is only marked stale while the new one is written.
	setRunbookStatus(args.course, args.lesson, { status: existing ? "stale" : "preparing", inputKey: pack.key, error: undefined, ...(args.kind === "exam" ? { kind: "exam" as const } : {}), run: { startedAt: new Date(now()).toISOString(), pid: process.pid, mode, reason } });
	appendRunbookLog(args.course, args.lesson, { event: "start", mode, reason, inputKey: pack.key.slice(0, 12) });
	trackRun({ key: k, course: args.course, lesson: args.lesson, title: args.title, mode, startedAt: now(), phase: "waiting", turns: 0 });

	let out: PrepareOutcome;
	try {
		// One Opus run at a time across the app.
		const turn = mem.queue.then(() => bounded(args, pack, existing), () => bounded(args, pack, existing));
		mem.queue = turn.catch(() => undefined);
		out = await turn;
	} catch (e) {
		out = { status: "failed", error: message(e), problems: [], attempts: 0 };
	}
	if (out.status === "generated") {
		try {
			if (args.kind === "exam") out.runbook.kind = "exam";
			writeRunbook(out.runbook, out.runbook.stage === "opening" ? "opening-ready" : "ready");
			appendRunbookLog(args.course, args.lesson, { event: "ready", attempts: out.attempts, steps: out.runbook.steps.length });
		} catch (e) {
			out = { status: "failed", error: `The plan could not be saved: ${message(e)}`, problems: [], attempts: out.attempts };
		}
	}
	if (out.status === "generated") {
		mem.failedAt.delete(k);
		mem.saved.emit(k, out.runbook);
		updateRun(k, { phase: "labs" });
		try { await args.afterSave?.(out.runbook); } catch (e) { appendRunbookLog(args.course, args.lesson, { event: "after-save-failed", error: message(e) }); }
		endRun(k);
		return out;
	}
	const failed = out as Extract<PrepareOutcome, { status: "failed" }>;
	mem.failedAt.set(k, now());
	appendRunbookLog(args.course, args.lesson, { event: "failed", mode, error: failed.error.slice(0, 400), problems: failed.problems.slice(0, 12) });
	setRunbookStatus(args.course, args.lesson, { status: existing ? "stale" : "failed", error: failed.error.slice(0, 400), run: undefined });
	endRun(k, { error: failed.error });
	return failed;
}

/**
 * One planner run inside its bounds: no finished turn for `stallMs` (a stall) or longer than `runMaxMs` in all, and it is
 * stopped. The stop ends the model child (abort) and the run's outcome at once, whatever the run itself still does: a late
 * answer from a stopped run is never saved, and the queue moves on (the course setup's watchdog, course-setup/watch.ts).
 */
async function bounded(args: PrepareArgs, pack: EvidencePack, previous: Runbook | null): Promise<PrepareOutcome> {
	const k = keyOf(args);
	updateRun(k, { phase: "writing" });
	const stallMs = args.stallMs ?? PLAN_STALL_MS;
	const runMaxMs = args.runMaxMs ?? PLAN_RUN_MAX_MS;
	const abort = new AbortController();
	const outer = () => { abort.abort(); stopWith("The plan was stopped before it was done."); };
	if (args.signal?.aborted) abort.abort();
	args.signal?.addEventListener("abort", outer, { once: true });
	let stopWith: (error: string) => void = () => {};
	const stopped = new Promise<PrepareOutcome>((resolve) => { stopWith = (error) => resolve({ status: "failed", error, problems: [], attempts: 0 }); });
	if (args.signal?.aborted) stopWith("The plan was stopped before it was done.");
	const dog = createWatchdog(stallMs, () => stopWith(`No step of the planner finished for ${plainDuration(stallMs)}, so it was stopped.`));
	const cap = setTimeout(() => stopWith(`The plan was not done after ${plainDuration(runMaxMs)}, so it was stopped.`), runMaxMs);
	cap.unref?.();
	let live = true;
	let turns = 0;
	try {
		const work = generate(args, pack, previous, { signal: abort.signal, live: () => live, beat: () => { dog.beat(); updateRun(k, { turns: ++turns }); } });
		work.catch(() => undefined); // after a stop its late failure is not news
		return await Promise.race([work, stopped]);
	} finally {
		live = false;
		dog.stop();
		clearTimeout(cap);
		abort.abort(); // the model child ends with the run, whichever way it ended
		args.signal?.removeEventListener("abort", outer);
	}
}

const runbookSchema = Type.Object({ runbook: Type.Unknown({ description: "The whole runbook, as one JSON object." }) });
const patchSchema = Type.Object({
	patches: Type.Array(Type.Object({
		path: Type.String({ description: 'A field of the submitted runbook, by step id or index: "steps.s2.poor", "steps[1].check.items[2].options", "opening.say".' }),
		value: Type.Optional(Type.Unknown({ description: "What the field becomes (a string, a list or an object); leave out to remove the field." })),
	}), { minItems: 1, maxItems: MAX_PATCHES }),
});
const asObject = (v: unknown): unknown => {
	if (typeof v !== "string") return v;
	try { return JSON.parse(v); } catch { return v; }
};

/** The problems the shape check and validateRunbook find in a submitted runbook; code fills what only code knows first. */
export function problemsOf(raw: unknown, pack: Pick<EvidencePack, "evidence" | "skillIds" | "machine" | "blockMinutes"> & { unprobed?: readonly string[]; labLibrary?: ReadonlySet<string> }, assembled: (raw: Record<string, unknown>) => Runbook): { problems: string[]; runbook?: Runbook; /** Every problem is about wording only (length, one question, logistics, probe talk): the plan is sound. */ soft?: boolean } {
	const completed = completeRunbook(raw);
	const shape = runbookShapeProblems(completed);
	if (shape.length) return { problems: shape.slice(0, 25) };
	const runbook = assembled(completed);
	try {
		// choiceAllowed: the teacher always carries the choice tool now (a picture to pick from is one of the varied check forms, 10 Nov).
		const softOut = new Set<string>();
		const problems = validateRunbook(runbook, { softOut, ...(pack.skillIds ? { skillIds: pack.skillIds } : {}), evidence: pack.evidence, machineHas: (need) => machineHas(pack.machine, need), blockMinutes: pack.blockMinutes, choiceAllowed: true, ...(pack.unprobed ? { unprobed: pack.unprobed } : {}), ...(pack.labLibrary?.size ? { labLibrary: pack.labLibrary } : {}) });
		return problems.length ? { problems, ...(problems.every((p) => softOut.has(p)) ? { runbook, soft: true } : {}) } : { problems: [], runbook };
	} catch (e) {
		return { problems: [`The runbook is malformed: ${message(e)}`] };
	}
}

const failedChecks = (n: number, problems: readonly string[]) => `The runbook failed the checks ${n} times: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ""}`;

/** The planner's turns. It writes only its turn and send-back lines to the log; the outcome is saved and logged by `prepare`. */
async function generate(args: PrepareArgs, pack: EvidencePack, previous: Runbook | null, run: { signal: AbortSignal; live: () => boolean; beat: () => void }): Promise<PrepareOutcome> {
	const engine = args.engine ?? engineForSession("planner", PLAN_EFFORT);
	if (!engine) return { status: "failed", error: "No model is set up for the planner. Choose one in Settings.", problems: [], attempts: 0 };
	const submitAgent = args.submitAgent ?? runSubmitAgent;
	const key = keyOf(args);
	const modelName = `${engine.model.provider}:${engine.model.id}`;
	let failures = 0;
	let fullSubmits = 0;
	const repaired = new WeakSet<object>();
	let gaveUp = false;
	let accepted: Runbook | undefined;
	let lastProblems: string[] = [];
	let step = 0;
	let t0 = Date.now();

	const assemble = (raw: Record<string, unknown>): Runbook => ({
		...(raw as unknown as Runbook),
		version: 1,
		key,
		course: args.course,
		lesson: { ...(raw.lesson as Runbook["lesson"]), id: args.lesson },
		provenance: { model: modelName, effort: PLAN_EFFORT, at: new Date().toISOString(), inputKey: pack.key, promptVersion: PROMPT_VERSION, kitVersion: KIT_VERSION },
	});

	const prompt = [
		`Plan the lesson "${args.title}" (id ${args.lesson}) of the course ${args.course}. Topic: ${args.topic}.`,
		pack.digest,
		previous ? "An earlier runbook for this lesson exists but its inputs changed (the material, the learner or the machine): write a fresh one." : "",
		pack.research ? `This is a topic of their own: read seed.md and projects.md first (and the project files they list), then find and read the real sources with ${researchToolsLine(searchProvider)}, then plan.` : "",
		args.soFar?.trim()
			? `Read the evidence you need with read and grep, then call ${SUBMIT_TOOL} once with the whole runbook.`
			: `Write STAGE 1 of the plan (see "Two stages"): "stage": "opening", the opening and the first step in full, and "outline" for every later step; endCheck []. Read only the evidence you need with read and grep, then call ${SUBMIT_TOOL} once. Keep the JSON under about 4,000 tokens.`,
	].filter(Boolean).join("\n\n");

	try {
		await withFeature("lesson-plan", `lesson-plan:${key}`, () => submitAgent<{ runbook: unknown }>({
			role: "teacher",
			toolName: SUBMIT_TOOL,
			toolDescription: `Submit the whole lesson runbook, once, after reading the evidence. A runbook that fails the checks comes back with the problems in words; fix those with ${PATCH_TOOL} (only the flagged fields), never by submitting the whole plan again.`,
			parameters: runbookSchema,
			fill: (input) => ({ runbook: asObject(input.runbook) }),
			systemPrompt: lessonPlanPrompt(promptSwitches(), Boolean(pack.research)),
			prompt,
			engine,
			signal: run.signal,
			turnMaxMs: LESSON_TURN_MAX_MS,
			onStep: (u, _m, n, stop, tools) => {
				if (!run.live()) return;
				run.beat();
				step = n;
				appendRunbookLog(args.course, args.lesson, { event: "turn", turn: n, tools, outputTokens: u.output, ms: Date.now() - t0, stop });
				t0 = Date.now();
			},
			neverSubmitted: "The planner did not submit a runbook.",
			// A topic of their own also searches and reads the web (topic-path.ts); what it finds may then be cited.
			extraTools: { read: readTool, grep: grepTool, ...(pack.research ? researchTools(pack.research, searchProvider) : {}) },
			maxTurns: READ_TURNS + (pack.research ? RESEARCH_TURNS : 0) + MAX_ATTEMPTS + 1,
			done: () => accepted !== undefined || gaveUp || !run.live(),
			budgetNote: { turnsLeft: 3, text: `Three turns are left. Stop reading and call ${SUBMIT_TOOL} now with what you have.` },
			nudge: () => (accepted || gaveUp ? undefined : `You have not submitted the runbook yet. Call ${SUBMIT_TOOL}.`),
			repair: {
				toolName: PATCH_TOOL,
				toolDescription: `Fix a runbook the checks sent back: give only the flagged fields, each as { path, value }. A path names a field by step id or index ("steps.s2.poor", "steps[1].check.items[2].options", "opening.say"); value is what it becomes (a string, a list or an object), left out to remove the field. The patched runbook is checked again like a submit.`,
				parameters: patchSchema,
				apply: (input: { patches: RunbookPatch[] }, previous) => {
					const patches = input.patches.map((p) => (typeof p.value === "string" && /^\s*[\[{]/.test(p.value) ? { ...p, value: asObject(p.value) } : p));
					const r = applyRunbookPatches(previous.runbook, patches);
					if (!r.ok) {
						// A patch that cannot be applied is an attempt too: the bound holds whatever the model sends.
						failures++;
						appendRunbookLog(args.course, args.lesson, { event: "patch-refused", attempt: failures, turn: step, error: r.error.slice(0, 200) });
						if (failures >= MAX_ATTEMPTS) gaveUp = true;
						return r.error;
					}
					const next = { runbook: r.runbook };
					repaired.add(next);
					return next;
				},
			},
			validate: (v) => {
				if (accepted) return "The runbook is already accepted.";
				if (!run.live()) return "This planner run was stopped.";
				if (!repaired.has(v) && ++fullSubmits > MAX_FULL_SUBMITS) {
					failures++;
					if (failures >= MAX_ATTEMPTS) gaveUp = true;
					return `The whole runbook was already submitted ${MAX_FULL_SUBMITS} times. Fix the flagged fields with ${PATCH_TOOL} only.`;
				}
				const r = problemsOf(v.runbook, pack, assemble);
				if (!r.problems.length && r.runbook) { accepted = r.runbook; return null; }
				failures++;
				lastProblems = r.problems;
				appendRunbookLog(args.course, args.lesson, { event: "sent-back", attempt: failures, turn: step, problems: r.problems.slice(0, 12) });
				// A wording check never throws a whole plan away: on the last try a plan with only wording problems is used, and the notes are logged.
				if (failures >= MAX_ATTEMPTS && r.soft && r.runbook) {
					appendRunbookLog(args.course, args.lesson, { event: "accepted-with-notes", notes: r.problems.slice(0, 12) });
					accepted = r.runbook;
					return null;
				}
				if (failures >= MAX_ATTEMPTS) { gaveUp = true; return "The runbook failed the checks a second time; it is not used."; }
				return `The runbook does not pass these checks. Fix exactly these and submit the whole runbook again (this is your only retry):\n${r.problems.map((p) => `- ${p}`).join("\n")}`;
			},
			accepted: () => "Runbook accepted.",
		}));
	} catch (e) {
		// A run that ended because the checks failed says so, with the first problems, not "did not submit".
		return { status: "failed", error: gaveUp ? failedChecks(failures, lastProblems) : message(e), problems: lastProblems, attempts: Math.max(failures, 1) };
	}
	if (!accepted) return { status: "failed", error: gaveUp ? failedChecks(failures, lastProblems) : "The planner did not submit a runbook.", problems: lastProblems, attempts: failures };
	return { status: "generated", runbook: { ...accepted, version: 1 }, attempts: failures + 1 };
}
