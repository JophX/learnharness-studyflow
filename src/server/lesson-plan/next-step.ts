/**
 * Stage 2 of the two-stage plan (10 Nov review 2, part 10). A runbook saved at stage "opening" holds the opening and the first
 * step in full and an outline for the rest. While one step is taught, the step after it is prepared here, from what the learner
 * has shown so far, by a cheaper model than the planner: one `submit_step` call, checked by the same validators as a whole plan.
 * One attempt (a send-back inside the same run is allowed once); a failure is logged and not retried for a while, and the lesson
 * goes on from the outline step's title (the unprepared card in runbook-context.ts). Never throws.
 */
import { Type } from "typebox";
import type { LabRef, OutlineStep, Runbook, Step } from "../../core/contracts/runbook.ts";
import { completeRunbook, runbookShapeProblems } from "../../core/runbook-shape.ts";
import { validateRunbook } from "../../core/runbook-validate.ts";
import { getPlan } from "../../store/folders.ts";
import { appendRunbookLog, readRunbook, writeRunbook } from "../../store/runbooks.ts";
import { runSubmitAgent } from "../../agent/subagents/submit-agent.ts";
import { readTool } from "../../agent/tools/read.ts";
import { grepTool } from "../../agent/tools/grep.ts";
import { withFeature } from "../../agent/call-guard.ts";
import type { PiEngine } from "../../agent/models.ts";
import { engineForSession } from "../chat-handler.ts";
import { evidenceDir } from "./evidence.ts";
import { isTopicEvidence } from "./topic-path.ts";
import { machineHas, readMachine } from "./machine-probe.ts";
import { buildLabsOf } from "./demo-adapter.ts";
import { lessonPlanPrompt, promptSwitches } from "./index.ts";

const SUBMIT_STEP = "submit_step";
/** Reading turns, the submit and one send-back. */
const STEP_TURNS = 8;
/** A step that failed is not prepared again this soon (the lesson goes on from its title meanwhile). */
export const STEP_BACKOFF_MS = 10 * 60_000;
const STEP_TURN_MAX_MS = 4 * 60_000;

export type NextStepOutcome =
	| { status: "prepared"; runbook: Runbook; stepId: string }
	| { status: "skipped"; why: string }
	| { status: "failed"; error: string };

export interface NextStepArgs {
	course: string;
	lesson: string;
	/** The outline step to prepare. */
	stepId: string;
	/** What the learner said and did in this lesson so far (lessonSoFar), for the step to follow from. */
	soFar?: string;
	engine?: PiEngine;
	submitAgent?: typeof runSubmitAgent;
	/** Tests: skip building new labs. */
	buildLabs?: boolean;
	now?: () => number;
}

interface Mem { inflight: Map<string, Promise<NextStepOutcome>>; failedAt: Map<string, number> }
const mem: Mem = ((globalThis as typeof globalThis & { __lhNextStep?: Mem }).__lhNextStep ??= { inflight: new Map(), failedAt: new Map() });
/** For tests. */
export function resetNextStepState(): void { mem.inflight.clear(); mem.failedAt.clear(); }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const stepSchema = Type.Object({
	step: Type.Unknown({ description: "The one step, as a JSON object with every field a step of `steps` holds." }),
	labs: Type.Optional(Type.Array(Type.Unknown(), { description: "Labs this step shows that the plan does not hold yet, as in `labs`." })),
});
const asObject = (v: unknown): unknown => {
	if (typeof v !== "string") return v;
	try { return JSON.parse(v); } catch { return v; }
};

/** The runbook as it would stand with `step` prepared: the step joins `steps`, leaves the outline, and the stage turns "full" with the last one. */
export function withStepPrepared(rb: Runbook, step: Step, labs: readonly LabRef[] = []): Runbook {
	const rest = (rb.outline ?? []).filter((o) => o.id !== step.id);
	const have = new Set(rb.labs.map((l) => l.id));
	const next: Runbook = { ...rb, steps: [...rb.steps, step], labs: [...rb.labs, ...labs.filter((l) => !have.has(l.id))] };
	if (rest.length) return { ...next, stage: "opening", outline: rest };
	const { outline: _gone, ...full } = next;
	return { ...full, stage: "full" };
}

/** What the model is told: the plan so far, the step to write, the steps still to come, and where the evidence is. */
function promptFor(rb: Runbook, o: OutlineStep, soFar: string | undefined, dir: string): string {
	const done = rb.steps.map((s) => `- ${s.id} "${s.title}" (for ${s.for}, ${s.minutes} min, owner ${s.owner ?? "theirs"}): good: ${s.good.slice(0, 160)}`).join("\n");
	const later = (rb.outline ?? []).filter((x) => x.id !== o.id).map((x) => `- ${x.id} "${x.title}" (for ${x.for}, ${x.minutes} min)`).join("\n");
	return [
		`This request is for ONE STEP of a lesson plan that already exists, not for a plan: ignore "Two stages" and the whole-runbook submission; call ${SUBMIT_STEP} once with the step. Everything else in the planning rules holds for the step.`,
		`Lesson "${rb.lesson.title}" (id ${rb.lesson.id}), goal: ${rb.goal}`,
		`Hard parts:\n${rb.hard.map((h) => `- ${h.id}: ${h.what}`).join("\n")}`,
		`Steps already written:\n${done}`,
		`Write step ${o.id} "${o.title}": serves "${o.for}", about ${o.minutes} minutes${o.owner ? `, owner ${o.owner}` : ""}${o.parent ? `, part of ${o.parent}` : ""}. Keep that id, title, for and minutes.`,
		later ? `Steps still to come (do not write them):\n${later}` : "",
		soFar?.trim() ? `What the learner has said and done in this lesson so far (follow from it, adjust the step to it):\n${soFar.trim().slice(0, 3000)}` : "",
		`The evidence for the lesson is in ${dir} (lesson.json, learner.md, and the material files it lists); read only what this step needs with read and grep. Put any lab this step shows in "labs" unless the plan already holds it.`,
		`Write the step in under 1,200 tokens. Then call ${SUBMIT_STEP}.`,
	].filter(Boolean).join("\n\n");
}

/** Prepares one outline step of a stage-1 plan and saves the runbook with it. Never throws; one run per step at a time. */
export function prepareNextStep(args: NextStepArgs): Promise<NextStepOutcome> {
	const k = `${args.course}/${args.lesson}#${args.stepId}`;
	const running = mem.inflight.get(k);
	if (running) return running;
	const p = run(args, k).catch((e): NextStepOutcome => ({ status: "failed", error: message(e) })).finally(() => { mem.inflight.delete(k); });
	mem.inflight.set(k, p);
	return p;
}

async function run(args: NextStepArgs, k: string): Promise<NextStepOutcome> {
	const now = args.now ?? Date.now;
	const rb = readRunbook(args.course, args.lesson);
	const o = rb?.outline?.find((x) => x.id === args.stepId);
	if (!rb || !o) return { status: "skipped", why: "the step is already prepared, or the plan has no such step" };
	const last = mem.failedAt.get(k);
	if (last !== undefined && now() - last < STEP_BACKOFF_MS) return { status: "skipped", why: "this step failed a few minutes ago" };
	const engine = args.engine ?? engineForSession("teacher", "medium");
	if (!engine) return { status: "failed", error: "No model is set up for the teacher." };
	const submitAgent = args.submitAgent ?? runSubmitAgent;
	const modelName = `${engine.model.provider}:${engine.model.id}`;
	const skillIds = (() => { try { const plan = getPlan(args.course); return plan ? new Set(plan.modules.flatMap((m) => m.skills.map((s) => s.id))) : undefined; } catch { return undefined; } })();
	const machine = readMachine();
	let accepted: { step: Step; labs: LabRef[] } | undefined;
	let failures = 0;
	let lastProblems: string[] = [];
	const t0 = now();
	const check = (v: { step: unknown; labs?: unknown }, final = false): string[] => {
		const raw = asObject(v.step);
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["The step must be one JSON object."];
		// The id, title, hard part and minutes are the outline's: code keeps them, so the plan's map does not move.
		const step = { ...(raw as Record<string, unknown>), id: o.id, title: o.title, for: o.for, minutes: o.minutes, ...(o.owner ? { owner: o.owner } : {}), ...(o.parent ? { parent: o.parent } : {}) } as unknown as Step;
		const labsIn = (Array.isArray(asObject(v.labs)) ? (asObject(v.labs) as LabRef[]) : []);
		const candidate = completeRunbook(withStepPrepared(rb, step, labsIn)) as unknown as Runbook;
		const shape = runbookShapeProblems(candidate);
		if (shape.length) return shape.slice(0, 12);
		try {
			const softOut = new Set<string>();
			const problems = validateRunbook(candidate, { ...(skillIds ? { skillIds } : {}), ...(machine ? { machineHas: (need: string) => machineHas(machine, need) } : {}), blockMinutes: candidate.minutes.full, choiceAllowed: true, softOut } as never);
			// A step that is sound but worded too long or too loose is used on the last try, never thrown away.
			if (problems.length && !(final && problems.every((x) => softOut.has(x)))) return problems.slice(0, 12);
			if (problems.length) appendRunbookLog(args.course, args.lesson, { event: "step-accepted-with-notes", step: o.id, notes: problems.slice(0, 8) });
		} catch (e) { return [`The step is malformed: ${message(e)}`]; }
		accepted = { step, labs: labsIn };
		return [];
	};

	try {
		await withFeature("lesson-plan", `lesson-plan:${k}`, () => submitAgent<{ step: unknown; labs?: unknown }>({
			role: "teacher",
			toolName: SUBMIT_STEP,
			toolDescription: "Submit the one step, once, after reading what you need. A step that fails the checks comes back with the problems in words; fix them and submit the step again (once).",
			parameters: stepSchema,
			fill: (input) => ({ step: asObject(input.step), labs: asObject(input.labs) }),
			systemPrompt: lessonPlanPrompt(promptSwitches(), isTopicEvidence(evidenceDir(args.course, args.lesson))),
			prompt: promptFor(rb, o, args.soFar, evidenceDir(args.course, args.lesson)),
			engine,
			turnMaxMs: STEP_TURN_MAX_MS,
			neverSubmitted: "The step was not submitted.",
			extraTools: { read: readTool, grep: grepTool },
			maxTurns: STEP_TURNS,
			signal: undefined,
			onStep: () => {},
			done: () => accepted !== undefined || failures >= 2,
			budgetNote: { turnsLeft: 2, text: `Two turns are left. Stop reading and call ${SUBMIT_STEP} now.` },
			nudge: () => (accepted || failures >= 2 ? undefined : `You have not submitted the step yet. Call ${SUBMIT_STEP}.`),
			validate: (v) => {
				if (accepted) return "The step is already accepted.";
				const problems = check(v, failures + 1 >= 2);
				if (!problems.length) return null;
				failures++;
				lastProblems = problems;
				appendRunbookLog(args.course, args.lesson, { event: "step-sent-back", step: o.id, attempt: failures, problems: problems.slice(0, 8) });
				return failures >= 2 ? "The step failed the checks a second time; it is not used." : `The step does not pass these checks. Fix exactly these and submit the step again (your only retry):\n${problems.map((x) => `- ${x}`).join("\n")}`;
			},
			accepted: () => "Step accepted.",
		}));
	} catch (e) {
		return failedStep(args, k, o.id, failures >= 2 ? `The step failed the checks: ${lastProblems.slice(0, 3).join(" ")}` : message(e), now);
	}
	if (!accepted) return failedStep(args, k, o.id, failures ? `The step failed the checks: ${lastProblems.slice(0, 3).join(" ")}` : "The step was not submitted.", now);

	// Save on what is on disk now (the plan may have been rewritten while this ran): the step must still be waiting in the outline.
	const fresh = readRunbook(args.course, args.lesson);
	if (!fresh?.outline?.some((x) => x.id === o.id)) return { status: "skipped", why: "the plan changed while the step was written" };
	const next = withStepPrepared(fresh, accepted.step, accepted.labs);
	const stepAlone = { ...next, labs: accepted.labs.filter((l) => !fresh.labs.some((x) => x.id === l.id)) };
	writeRunbook({ ...next, provenance: fresh.provenance ? { ...fresh.provenance } : next.provenance }, next.stage === "opening" ? "opening-ready" : "ready");
	appendRunbookLog(args.course, args.lesson, { event: "step-ready", step: o.id, model: modelName, ms: now() - t0, left: next.outline?.length ?? 0 });
	if (args.buildLabs !== false && stepAlone.labs.length) {
		try { for (const l of await buildLabsOf(stepAlone)) appendRunbookLog(args.course, args.lesson, { event: "lab", lab: l.id, status: l.status }); } catch (e) { appendRunbookLog(args.course, args.lesson, { event: "after-save-failed", error: message(e) }); }
	}
	return { status: "prepared", runbook: next, stepId: o.id };
}

function failedStep(args: NextStepArgs, k: string, stepId: string, error: string, now: () => number): NextStepOutcome {
	mem.failedAt.set(k, now());
	appendRunbookLog(args.course, args.lesson, { event: "step-failed", step: stepId, error: error.slice(0, 400) });
	return { status: "failed", error };
}
