/**
 * New ideas sort themselves (user feedback, 12 Nov: "why cant i sort things my self, why do i have to come here to ask?").
 * After material arrives and its concepts are written, three steps run for the NEW concepts only, in one debounced pass:
 *   1 embed  the glosses that have no vector yet                (no model prompts)
 *   2 tree   newcomers join the nearest saved topic             (the cheap model names only topics that are still unnamed)
 *   3 links  neighbours of the concepts that have no link yet   (capped prompts per pass; never the full-library scan)
 * One pass at a time, one pass per burst of writes, and nothing starts while the PC's commit charge is high. The Concepts page's
 * "Sort now" runs the same pass and reads its progress from conceptSortStatus().
 */
import { commitChargePct } from "../agent/llm-proc-gate.ts";
import { emit } from "../core/events.ts";
import type { Embedder } from "../core/embed-port.ts";
import { loadTreeState } from "../store/concept-tree.ts";
import { storedLinks } from "../store/concepts.ts";
import { chosenEmbedder, runCuration, runEmbed, treeConcepts, type Ask, type CurationRun } from "./concept-curation.ts";

/** Prompts one pass may spend on links (12 pairs each); the next pass carries on with what is left. */
export const LINK_PROMPTS_PER_PASS = 12;
/** Glosses one pass may embed. */
export const EMBEDS_PER_PASS = 600;

export interface SortDeps {
	ask?: Ask;
	embedder?: Embedder;
	/** Whether there is memory to start now; default: commit charge under 85%. */
	room?: () => Promise<boolean>;
	linkPrompts?: number;
}
export type SortPhase = "idle" | "waiting" | "embedding" | "placing" | "linking";
export interface SortStatus { running: boolean; phase: SortPhase; step: number; steps: number; waiting: boolean; error?: string; last?: { at: string; embedded: number; placed: number; linked: number } }

interface G { status: SortStatus; timer?: ReturnType<typeof setTimeout>; current: Promise<SortStatus["last"]> | null; deps: SortDeps | null }
const g: G = ((globalThis as { __lhSort?: G }).__lhSort ??= { status: { running: false, phase: "idle", step: 0, steps: 3, waiting: false }, current: null, deps: null });

/** For tests: stand-ins for the model, the embedder and the memory check, and scheduling turned on (off under NODE_ENV=test without them). */
export function setSortDeps(deps: SortDeps | null): void { g.deps = deps; }
const enabled = () => process.env.NODE_ENV !== "test" || g.deps !== null;
export const conceptSortStatus = (): SortStatus => ({ ...g.status });

const defaultRoom = async () => { const pct = await commitChargePct(); return pct === null || pct < 85; };
const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); });

/** Concepts with a gloss vector but no home topic in the saved tree, and concepts no live link touches. */
export function unplacedConcepts(): string[] {
	const state = loadTreeState();
	return treeConcepts().map((c) => c.name).filter((n) => !state || !Object.hasOwn(state.home, n) || !state.topics.some((t) => t.id === state.home[n]));
}
export function unlinkedConcepts(): Set<string> {
	const linked = new Set<string>();
	for (const l of storedLinks()) if (!l.removed) { linked.add(l.a); linked.add(l.b); }
	return new Set(treeConcepts().map((c) => c.name).filter((n) => !linked.has(n)));
}

/** One sort pass. Joins a pass already running. Never throws: a failed step is noted and the next step still runs. */
export function runConceptSort(deps: SortDeps = {}): Promise<SortStatus["last"]> {
	if (g.current) return g.current;
	const d = { ...g.deps, ...deps };
	const set = (p: Partial<SortStatus>) => { g.status = { ...g.status, ...p }; };
	g.current = (async () => {
		const out = { at: "", embedded: 0, placed: 0, linked: 0 };
		set({ running: true, phase: "waiting", step: 0, waiting: false, error: undefined });
		try {
			let waited = 0;
			while (!(await (d.room ?? defaultRoom)())) { set({ waiting: true }); if (++waited > 40) throw new Error("The computer is short of memory; sorting will try again later."); await sleep(30_000); }
			set({ waiting: false });
			const errors: string[] = [];
			const step = async (phase: SortPhase, n: number, fn: () => Promise<void>) => { set({ phase, step: n }); try { await fn(); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); } };
			const embedder = d.embedder ?? chosenEmbedder();
			await step("embedding", 1, async () => { const r: CurationRun = await runEmbed({ embedder, limit: EMBEDS_PER_PASS }); out.embedded = r.recorded; });
			await step("placing", 2, async () => {
				if (!loadTreeState()) return; // no map yet: the first full build is the learner's to start
				const before = unplacedConcepts().length;
				await runCuration("tree", { ...(d.ask ? { ask: d.ask } : {}) });
				out.placed = Math.max(0, before - unplacedConcepts().length);
			});
			await step("linking", 3, async () => {
				const only = unlinkedConcepts();
				if (!only.size) return;
				const r = await runCuration("links", { ...(d.ask ? { ask: d.ask } : {}), only, limit: d.linkPrompts ?? LINK_PROMPTS_PER_PASS });
				out.linked = r.recorded;
			});
			out.at = new Date().toISOString();
			set({ running: false, phase: "idle", step: 0, ...(errors.length ? { error: errors[0]! } : { error: undefined }), last: out });
			if (out.embedded || out.placed || out.linked) emit("chats-changed", {}); // the open map reloads
		} catch (e) {
			set({ running: false, phase: "idle", step: 0, waiting: false, error: e instanceof Error ? e.message : String(e) });
		}
		return g.status.last;
	})().finally(() => { g.current = null; });
	return g.current;
}

/** After material or concepts were written: one sort pass once the writes settle (a burst becomes one pass). */
export function scheduleConceptSort(delayMs = 20_000): void {
	if (!enabled()) return;
	if (g.timer) clearTimeout(g.timer);
	g.timer = setTimeout(() => {
		g.timer = undefined;
		if (g.current) { scheduleConceptSort(delayMs); return; }
		void runConceptSort();
	}, delayMs);
	g.timer.unref?.();
}
