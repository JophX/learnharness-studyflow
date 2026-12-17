/**
 * What happens after material arrives (docs/design/material-lifecycle.md; the user, 12 Nov: "after uploading the files, what
 * happens after?"). One pipeline for every door, run by itself in the background, one course at a time:
 *   1 arrive     content keys and the set-aside pass (store/library.ts sweepFolder)
 *   2 read       done when the file was added
 *   3 sort       the roles, by the model (doc-roles.ts), own work and feedback included
 *   4 understand the course's ideas and old exams (course-setup gatherCourse: roles to blueprint, never the plan)
 *   5 connect    what it says about the learner, through the trust ladder (material/connect.ts), and its ideas into the knowledge
 *                graph (material/graph-stage.ts: idea-bearing roles only, by content, a capped number of files per pass; the rest next pass)
 * and each arrival keeps a receipt of how far it got and what came of it (store/arrivals.ts, core/material-receipt.ts).
 * Model calls go through the background gate (agent/llm-proc-gate.ts); a run waits while the PC's commit charge is high.
 */
import type { PiEngine } from "../../agent/models.ts";
import { commitChargePct } from "../../agent/llm-proc-gate.ts";
import { noteArrival, readArrivals, updateArrival, type Arrival, type ArrivalDoor } from "../../store/arrivals.ts";
import { getFolder } from "../../store/folders.ts";
import { studyDocs, sweepFolder, listDocs } from "../../store/library.ts";
import type { DocRole } from "../../core/doc-role.ts";
import { classifyUnsureRoles } from "../doc-roles.ts";
import { STAGES, gatherCourse, setupDeps, type SetupDeps } from "../course-setup/index.ts";
import { readSkillMap } from "../course-setup/skill-map.ts";
import { connectMaterial, type PassedFacts } from "./connect.ts";
import { graphPass, graphProgress, type GraphImporter } from "./graph-stage.ts";
import { passedExamsOf } from "../../core/passport-facts.ts";

export interface MaterialDeps {
	/** The model for the sort, the course map and the connections; default: the extractor role's. */
	engine?: PiEngine;
	/** The setup's dependencies (StudyFlow port); default: the live ones. */
	setup?: () => SetupDeps;
	/** What StudyFlow says was passed; default: the cached StudyFlow facts. */
	passed?: (folder: string) => Promise<PassedFacts | undefined>;
	/** Whether there is memory to start a model step now; default: commit charge under 85%. */
	room?: () => Promise<boolean>;
	/** Reads one file into the knowledge graph; default: the app's extraction pipeline. Under NODE_ENV=test without one, the graph step is skipped. */
	graph?: GraphImporter;
	/** How many files one pass reads into the graph; default GRAPH_CAP. */
	graphCap?: number;
	/** How long after the last file a run starts; default 5 s. */
	delayMs?: number;
}

interface G { queue: string[]; running: string | null; timers: Map<string, ReturnType<typeof setTimeout>>; deps: MaterialDeps | null; idle: Promise<void>; settle: () => void }
const g: G = ((globalThis as { __lhMaterial?: G }).__lhMaterial ??= { queue: [], running: null, timers: new Map(), deps: null, idle: Promise.resolve(), settle: () => {} });

/** For tests: the stand-ins, and scheduling turned on (it is off under NODE_ENV=test without them, so no test reaches a real model). */
export function setMaterialDeps(deps: MaterialDeps | null): void { g.deps = deps; }
const enabled = () => process.env.NODE_ENV !== "test" || g.deps !== null;
const deps = (): MaterialDeps => g.deps ?? {};

/** Resolves when nothing is queued or running (for tests). */
export function materialIdle(): Promise<void> { return g.running || g.queue.length || g.timers.size ? g.idle : Promise.resolve(); }
export const materialRunning = (folder: string): boolean => g.running === folder || g.queue.includes(folder) || g.timers.has(folder);

/** Material came in through a door: noted on the course's open arrival, and the pipeline runs a few seconds after the last file. */
export function materialArrived(folder: string, door: ArrivalDoor, part: { docs?: readonly string[]; same?: readonly string[]; refused?: readonly { name: string; why: string }[] }): Arrival | null {
	if (!part.docs?.length && !part.same?.length && !part.refused?.length) return null;
	const a = noteArrival(folder, door, part);
	schedule(folder, deps().delayMs ?? 5000);
	return a;
}

function schedule(folder: string, ms: number): void {
	if (!enabled()) return;
	if (!g.timers.size && !g.running && !g.queue.length) g.idle = new Promise((r) => { g.settle = r; });
	clearTimeout(g.timers.get(folder));
	const t = setTimeout(() => { g.timers.delete(folder); enqueue(folder); }, ms);
	t.unref?.();
	g.timers.set(folder, t);
}

function enqueue(folder: string): void {
	if (!enabled()) return;
	if (!g.timers.size && !g.running && !g.queue.length) g.idle = new Promise((r) => { g.settle = r; });
	if (g.running !== folder && !g.queue.includes(folder)) g.queue.push(folder);
	pump();
}

function pump(): void {
	if (g.running) return;
	const next = g.queue.shift();
	if (!next) { if (!g.timers.size) g.settle(); return; }
	g.running = next;
	void runFolder(next).catch(() => undefined).finally(() => {
		g.running = null;
		// The course's ideas are written: sort the new ones into the map by themselves (debounced, new concepts only).
		void import("../concept-autosort.ts").then((m) => m.scheduleConceptSort()).catch(() => undefined);
		pump();
	});
}

/**
 * The next course-page view (and the server start, resumeMaterial) runs the pass: keys and set-aside, then anything not yet
 * done. Material that came before arrivals were recorded (the MATRIS upload of 12 Nov) becomes one arrival, "earlier", so it is
 * sorted again under the current roles and gets its receipt like any other.
 */
export function materialPass(folder: string): void {
	if (!getFolder(folder)) return;
	sweepFolder(folder);
	const arrivals = readArrivals(folder);
	const covered = new Set(arrivals.flatMap((a) => a.docs));
	const uncovered = listDocs(folder).filter((d) => d.kind !== "note" && !covered.has(d.id));
	if (uncovered.length && !arrivals.some((a) => a.door === "earlier")) noteArrival(folder, "earlier", { docs: uncovered.map((d) => d.id) });
	const open = readArrivals(folder).some((a) => a.stage !== "done" && a.stage !== "failed");
	if ((open || graphImporter() && graphProgress(folder).left > 0) && !materialRunning(folder)) enqueue(folder);
}

/** Server start: arrivals a stopped server left unfinished carry on. */
export function resumeMaterial(): void {
	const folders = new Set(readArrivals().filter((a) => a.stage !== "done" && a.stage !== "failed").map((a) => a.folder));
	if (graphImporter()) for (const f of new Set(readArrivals().map((a) => a.folder))) if (getFolder(f) && graphProgress(f).left > 0) folders.add(f);
	for (const f of folders) enqueue(f);
}

/** A failed arrival, once more (the receipt's "Try again"). */
export function retryArrival(folder: string): void {
	for (const a of readArrivals(folder)) if (a.stage === "failed") updateArrival(a.id, { stage: "waiting", error: undefined, note: undefined });
	enqueue(folder);
}

/** The importer, or null when the graph step is off (tests without a stand-in never reach a real model). */
const graphImporter = (): GraphImporter | null => deps().graph ?? (process.env.NODE_ENV === "test" ? null : defaultGraph);
const defaultGraph: GraphImporter = async (input) => (await (await import("../chat-handler.ts")).extraction.importNotes(input));

const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); });
const defaultRoom = async () => { const pct = await commitChargePct(); return pct === null || pct < 85; };
const plainError = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function runFolder(folder: string): Promise<void> {
	const open = readArrivals(folder).filter((a) => a.stage !== "done" && a.stage !== "failed");
	const d = deps();
	if (!open.length) {
		// No arrival is open: a capped pass of the graph step carries on with what an earlier pass left.
		const importer = graphImporter();
		if (importer && graphProgress(folder).left > 0) await graphPass(folder, importer, { ...(d.graphCap ? { cap: d.graphCap } : {}), room: async () => { while (!(await (d.room ?? defaultRoom)())) await sleep(30_000); } }).catch(() => undefined);
		return;
	}
	const set = (stage: Arrival["stage"], note?: string) => { for (const a of open) updateArrival(a.id, { stage, note }); };
	const room = async () => { let waited = false; while (!(await (d.room ?? defaultRoom)())) { if (!waited) set(open[0]!.stage, "Waiting for the computer to have memory free"); waited = true; await sleep(30_000); } };
	try {
		sweepFolder(folder);
		const earlier = open.some((a) => a.door === "earlier");
		const docIds = new Set(open.flatMap((a) => a.docs));
		const before = new Map(studyDocs(folder).map((x) => [x.id, x.role]));
		await room();
		set("sorting", "Sorting the files");
		await classifyUnsureRoles(folder, d.engine, { onProgress: (n, of) => set("sorting", `Sorting the files: ${n} of ${of}`) });
		// The stages to run again: those fed by what came and by every role the sort changed (the old role and the new one).
		const roles = new Set<DocRole | undefined>();
		for (const x of studyDocs(folder)) {
			if (docIds.has(x.id)) roles.add(x.role);
			const was = before.get(x.id);
			if (was !== x.role) { roles.add(was); roles.add(x.role); }
		}
		const ideasBefore = readSkillMap(folder)?.skills.length ?? 0;
		await room();
		set("understanding", "Reading the course: its ideas and old exams");
		const base = (d.setup ?? setupDeps)();
		// A stage of reading the course that fails (12 Nov, MATRIS: the exam tags) does not stop what the material says about the learner:
		// connecting needs only the course's units, which the skill map stage left. The arrival is still marked failed with its reason,
		// so "Try again" runs it all once more (connecting writes nothing twice).
		let understandError: string | undefined;
		try {
			const state = await gatherCourse(folder, earlier ? undefined : [...roles], { ...base, ...(d.engine ? { engines: { ...base.engines, extractor: d.engine } } : {}) });
			const failed = STAGES.map((s) => state.stages[s]).find((s) => s.status === "failed");
			if (failed) understandError = failed.error ?? "Reading the course stopped.";
		} catch (e) { understandError = plainError(e); }
		const ideasAfter = readSkillMap(folder)?.skills.length ?? 0;
		await room();
		set("connecting", "Connecting it to what you know");
		const passed = await (d.passed ?? defaultPassed)(folder).catch(() => undefined);
		const c = await connectMaterial(folder, { ...(earlier ? {} : { docs: [...docIds] }), ...(passed ? { passed } : {}), ...(d.engine ? { engine: d.engine } : {}) });
		const importer = graphImporter();
		if (importer) {
			set("connecting", "Adding its ideas to your knowledge graph");
			// A failure here (no model set up) leaves the files for the next pass; the arrival itself is still done.
			await graphPass(folder, importer, { ...(d.graphCap ? { cap: d.graphCap } : {}), room, onProgress: (n, of) => set("connecting", `Adding its ideas to your knowledge graph: file ${n} of ${of} in this pass`) }).catch(() => undefined);
		}
		const at = new Date().toISOString();
		const result = { familiar: c.familiar.map((f) => ({ name: f.name, why: f.why })), linked: c.linked.map((l) => ({ name: l.name, idea: l.idea })), ideasBefore, ideasAfter, ...(c.coursePassed ? { coursePassed: true } : {}) };
		for (const a of open) updateArrival(a.id, understandError ? { stage: "failed", note: undefined, error: plainError(understandError), result } : { stage: "done", note: undefined, doneAt: at, error: undefined, result });
	} catch (e) {
		for (const a of open) updateArrival(a.id, { stage: "failed", error: plainError(e) });
	}
}

async function defaultPassed(folder: string): Promise<PassedFacts | undefined> {
	const { studyflowFacts } = await import("../course-facts.ts");
	const r = (await studyflowFacts(folder)).reading;
	return r ? { passed: r.passed, unpassed: r.unpassed, partsTotal: r.partsTotal, passedExams: passedExamsOf(r) } : undefined;
}
