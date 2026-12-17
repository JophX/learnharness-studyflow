/**
 * Runs the concept curation passes (core/concept-curation.ts, core/concept-tree.ts) and records the results.
 * Five modes, run in this order:
 *   quality   drop and merge junk concepts            (cheap model; ~60 concepts of one course per prompt)
 *   rename    give a symbol or identifier its plain term (cheap model; 40 live concepts with their glosses per prompt)
 *   homonyms  split names that mean different things  (cheap model; 8 shared names per prompt)
 *   embed     one vector per concept gloss, through the embedding port (no model prompts)
 *   tree      themes and topics by clustering the vectors; the cheap model only names them (one prompt per theme)
 *   links     nearest neighbours by gloss, verified and typed by the cheap model (12 pairs per prompt)
 * `planPrompts` only counts the prompts, so a run can be sized before it is paid for. A prompt the model
 * fails on records nothing and is asked again next time; what is already judged is never asked twice.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { Type } from "typebox";
import { bridgeTypeOfLink, englishPrompts, needsEnglish, parseEnglish, glossPrompts, homonymPrompts, linkTypeOfBridge, parseGloss, parseHomonyms, parseQuality, parseRenames, qualityPrompts, renamePrompts, type CourseConcept, type GlossItem, type Prompt } from "../core/concept-curation.ts";
import type { IndexedConcept } from "../core/concept-extract.ts";
import { applyNames, assembleTree, placeByHand, buildStructure, candidatePairs, distinctGlosses, dupCandidates, dupPrompts, keepOf, namePrompts, pairKey, pairPrompts, parseDup, parsePairs, type Gloss, type TreeConcept } from "../core/concept-tree.ts";
import type { ConceptBridge, ConceptContext, ConceptTree } from "../core/contracts/concept-tree.ts";
import { own, setOwn } from "../core/own.ts";
import { assertFit, geminiEmbedder, localEmbedder, staleKeys, toStored, type EmbedGuard, type Embedder } from "../core/embed-port.ts";
import { loadCuration, recordCuration } from "../store/concept-curation.ts";
import { addLink, storedLinks } from "../store/concepts.ts";
import { loadTreeState, loadVectors, saveTreeState, saveVectors } from "../store/concept-tree.ts";
import { keyValue } from "./keys.ts";
import { generalFrequencies } from "../store/general-words.ts";
import { keysOf } from "../core/study-text.ts";
import { folderTitle, libraryConcepts, listDocs, rawLibraryConcepts } from "../store/library.ts";

export type CurationMode = "gloss" | "english" | "quality" | "rename" | "homonyms" | "dedupe" | "embed" | "tree" | "links";

/** One question to the model; returns its structured answer. Injected in tests. */
export type Ask = (mode: CurationMode, prompt: Prompt) => Promise<unknown>;

const schemas = {
	gloss: Type.Object({ glosses: Type.Array(Type.Object({ name: Type.String(), gloss: Type.String(), grounded: Type.Boolean() })) }),
	english: Type.Object({ terms: Type.Array(Type.Object({ name: Type.String(), english: Type.String() })) }),
	quality: Type.Object({ verdicts: Type.Array(Type.Object({ name: Type.String(), verdict: Type.String(), into: Type.Optional(Type.String()), reason: Type.Optional(Type.String()) })) }),
	rename: Type.Object({ renames: Type.Array(Type.Object({ name: Type.String(), term: Type.String() })) }),
	homonyms: Type.Object({ names: Type.Array(Type.Object({ name: Type.String(), same: Type.Boolean() })) }),
	dedupe: Type.Object({ verdicts: Type.Array(Type.Object({ n: Type.Number(), same: Type.Boolean(), keep: Type.Optional(Type.Union([Type.Literal("first"), Type.Literal("second")], { description: "When same: which name is the proper term to keep as the entry." })) })) }),
	embed: Type.Object({}),
	tree: Type.Object({ theme: Type.Object({ label: Type.String(), summary: Type.String() }), topics: Type.Array(Type.Object({ id: Type.String(), label: Type.String(), summary: Type.String() })) }),
	links: Type.Object({ verdicts: Type.Array(Type.Object({ n: Type.Number(), type: Type.String(), how: Type.String(), direction: Type.Optional(Type.String()) })) }),
};
const TOOL: Record<CurationMode, string> = { gloss: "submit_concept_glosses", english: "submit_english_names", quality: "submit_concept_verdicts", rename: "submit_concept_renames", homonyms: "submit_homonym_verdicts", dedupe: "submit_duplicate_verdicts", embed: "none", tree: "submit_tree_names", links: "submit_pair_verdicts" };

/** The cheap model, through the same submit-agent seam as the other extractors. */
export function cheapAsk(): Ask {
	return async (mode, p) => {
		const [{ runSubmitAgent }, { engineForSession }] = await Promise.all([import("../agent/subagents/submit-agent.ts"), import("./chat-handler.ts")]);
		const engine = engineForSession("explorer");
		if (!engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
		// runSubagent ends the claude CLI process itself when the run finishes (releaseSession): no abort needed here.
		return await runSubmitAgent<unknown>({
			role: "extractor",
			toolName: TOOL[mode],
			toolDescription: "Submit the answer, once.",
			parameters: schemas[mode],
			fill: (i) => i,
			systemPrompt: p.system,
			prompt: p.prompt,
			engine,
			signal: undefined,
			onStep: () => {},
			neverSubmitted: "The model did not answer.",
			maxTurns: 3,
		});
	};
}

/** Concepts per course (a concept is in every course where a document treats it as a term), with a sentence of what that course says. */
export function courseConcepts(concepts: readonly IndexedConcept[]): CourseConcept[] {
	const folderOf = new Map(listDocs().map((d) => [d.id, d.folder]));
	const out: CourseConcept[] = [];
	for (const c of concepts) {
		for (const folder of new Set(c.docs.map((d) => folderOf.get(d.doc)).filter((f): f is string => Boolean(f)))) {
			const here = c.occurrences.filter((o) => folderOf.get(o.doc) === folder).sort((x, y) => Number(y.defines) - Number(x.defines) || y.count - x.count);
			out.push({ name: c.name, folder, gist: here[0]?.snippet ?? "" });
		}
	}
	return out;
}

type GlossedConcept = TreeConcept & { glossCourse: string };
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** Each live concept's gloss (its best course sentence), its courses and the places it comes up. */
export function treeConcepts(): GlossedConcept[] {
	const lib = libraryConcepts().concepts;
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const per = new Map<string, CourseConcept[]>();
	for (const c of courseConcepts(lib)) (per.get(c.name) ?? per.set(c.name, []).get(c.name)!).push(c);
	// A sentence that names several terms must not stand as the meaning of each: every concept gets a sentence of its own where one exists.
	const folderOf = new Map(listDocs().map((d) => [d.id, d.folder]));
	const chosen = distinctGlosses(new Map(lib.map((c) => [c.name, [...c.occurrences].sort((x, y) => Number(y.defines) - Number(x.defines) || y.count - x.count).flatMap((o) => (o.snippet.trim() && folderOf.has(o.doc) ? [{ text: tidy(o.snippet), folder: folderOf.get(o.doc)! }] : []))])));
	const written = loadCuration().glosses;
	return lib.map((c) => {
		const cs = per.get(c.name) ?? [];
		const best = cs.find((x) => x.gist) ?? cs[0];
		const pick = chosen.get(c.name);
		const contexts: ConceptContext[] = [
			...cs.map((x) => ({ kind: "course" as const, id: x.folder, label: folderTitle(x.folder), ...(x.gist ? { gloss: tidy(x.gist) } : {}) })),
			...c.docs.slice(0, 6).flatMap((d) => { const doc = docs.get(d.doc); return doc ? [{ kind: "document" as const, id: doc.id, label: doc.title }] : []; }),
		];
		return { name: c.name, courses: cs.map((x) => x.folder), gloss: written.get(c.name)?.text ?? (pick ? pick.text : best ? tidy(best.gist) : ""), glossCourse: pick ? pick.folder : best?.folder ?? "", contexts };
	});
}

/** What the model is shown to define each live concept: its best passages per course (never a sentence twice). */
export function glossItems(): GlossItem[] {
	const folderOf = new Map(listDocs().map((d) => [d.id, d.folder]));
	return libraryConcepts().concepts.map((c) => {
		const seen = new Set<string>();
		const passages = [...c.occurrences].sort((x, y) => Number(y.defines) - Number(x.defines) || y.count - x.count).flatMap((o) => {
			const folder = folderOf.get(o.doc), text = tidy(o.snippet);
			if (!folder || !text || seen.has(text)) return [];
			seen.add(text);
			return [{ course: folderTitle(folder), text }];
		});
		return { name: c.name, passages };
	});
}

/** Live concepts whose name is not English (rule 43): they get an English equivalent beside them. Detected from the name and its documents, no list. */
export function namesNeedingEnglish(): string[] {
	const lang = new Map(listDocs().map((d) => [d.id, d.lang as string]));
	const g = generalFrequencies();
	const freq = { en: (w: string) => g.en.get(keysOf(w, "en").at(-1) ?? w) ?? 0, sv: (w: string) => g.sv.get(keysOf(w, "sv").at(-1) ?? w) ?? 0 };
	return libraryConcepts().concepts.filter((c) => needsEnglish(c.name, c.docs.map((d) => lang.get(d.doc) ?? "en"), freq)).map((c) => c.name);
}

/** [name, English] pairs the curation has recorded; the UI shows the English beside the name. */
export const englishConceptNames = (): [string, string][] => [...loadCuration().english];

const glossMap = (cs: readonly GlossedConcept[]) => new Map<string, Gloss>(cs.map((c) => [c.name, { name: c.name, gloss: c.gloss, course: c.glossCourse }]));
const embedText = (c: { name: string; gloss: string }) => (c.gloss ? `${c.name}: ${c.gloss}` : c.name);

function vectorsOf(cs: readonly { name: string }[]): [string[], number[][]] {
	const have = loadVectors();
	const live = cs.filter((c) => own(have, c.name));
	return [live.map((c) => c.name), live.map((c) => own(have, c.name)!.v)];
}

const courseMap = (cs: readonly GlossedConcept[]) => new Map(cs.map((c) => [c.name, c.glossCourse]));
const decided = () => new Set(storedLinks().filter((l) => !l.removed).map((l) => pairKey(l.a, l.b)));
/** A pair is only asked when both have a meaning beyond their name; with nothing to tell them apart the answer is "different". */
const hasMeaning = (c: GlossedConcept | undefined) => Boolean(c && c.gloss.trim() && c.gloss.trim().toLowerCase() !== c.name.toLowerCase());
/**
 * Pairs worth asking: not linked, never answered before, both glosses real. Once a full run has scanned the concepts,
 * only pairs with a concept added since (not scanned) qualify, so new material asks about its own concepts only.
 * `between`: one concept from each of two courses; `within`: both in one course (a concept's course is where its meaning was read).
 */
const pairsToAsk = (cs: readonly GlossedConcept[], scope: { between?: readonly [string, string]; within?: string; only?: ReadonlySet<string> } = {}) => {
	const [names, vecs] = vectorsOf(cs);
	const course = courseMap(cs), by = new Map(cs.map((c) => [c.name, c]));
	const cur = loadCuration();
	const skip = new Set([...decided(), ...cur.judged.pair]);
	// `only` (the auto-sort's unlinked concepts) replaces the scan rule: pairs with one of them, never the whole library.
	const fresh = scope.only ? new Set(names.filter((n) => scope.only!.has(n))) : cur.judged.scan.size ? new Set(names.filter((n) => !cur.judged.scan.has(n))) : undefined;
	const all = candidatePairs(names, vecs, course, { skip, ...(fresh ? { fresh } : {}) }).filter((p) => hasMeaning(by.get(p.a)) && hasMeaning(by.get(p.b)));
	const { between, within } = scope;
	return all.filter((p) => {
		const x = course.get(p.a), y = course.get(p.b);
		if (between) return (x === between[0] && y === between[1]) || (x === between[1] && y === between[0]);
		if (within) return x === within && y === within;
		return true;
	});
};
const dupsToAsk = (cs: readonly GlossedConcept[]) => {
	const [names, vecs] = vectorsOf(cs);
	const by = new Map(cs.map((c) => [c.name, c]));
	return dupCandidates(names, vecs, { skip: loadCuration().judged.dup }).filter((p) => hasMeaning(by.get(p.a)) && hasMeaning(by.get(p.b)));
};

export function planPrompts(mode: CurationMode, rebuild = false, scope: { between?: [string, string]; within?: string } = {}, per?: number): Prompt[] {
	const cur = loadCuration();
	if (mode === "gloss") return glossPrompts(glossItems(), cur.judged.gloss);
	if (mode === "english") return englishPrompts(namesNeedingEnglish(), cur.judged.en);
	if (mode === "rename") {
		// Names the extractor made, not the per-course copies of a homonym ("core (mb)"), which curate() builds and a rename cannot reach.
		const raw = new Set(rawLibraryConcepts().concepts.map((c) => c.name));
		return renamePrompts(treeConcepts().filter((c) => raw.has(c.name)).map((c) => ({ name: c.name, gloss: c.gloss })), cur.judged.rename);
	}
	if (mode === "quality") return qualityPrompts(courseConcepts(rawLibraryConcepts().concepts), folderTitle, cur.judged.quality);
	if (mode === "homonyms") {
		// Judge only names that survived the quality pass, with the raw per-course sentences.
		const alive = rawLibraryConcepts().concepts.filter((c) => !cur.dropped.has(c.name) && !cur.merged.has(c.name));
		return homonymPrompts(courseConcepts(alive), folderTitle, cur.judged.homonym);
	}
	if (mode === "embed") return [];
	const cs = treeConcepts();
	if (mode === "dedupe") return dupPrompts(dupsToAsk(cs), glossMap(cs));
	if (mode === "tree") {
		const [n, v] = vectorsOf(cs);
		return namePrompts(buildStructure(n, v, rebuild ? null : loadTreeState()), glossMap(cs));
	}
	return pairPrompts(pairsToAsk(cs, scope), glossMap(cs), folderTitle, per);
}

/** How many glosses the embed step would send. */
export function plannedEmbeds(model: string): number {
	return staleKeys(new Map(treeConcepts().map((c) => [c.name, embedText(c)])), loadVectors(), model).length;
}

export interface CurationRun { mode: CurationMode; prompts: number; asked: number; failed: number; recorded: number }

/** A tree run saves its placements unless every prompt failed. A run with nothing to name (newcomers joined existing
 *  topics, no model call) still saves where they went; before 7 Nov it did not, so new concepts stayed "Not sorted yet". */
export const treeRunSaves = (run: Pick<CurationRun, "asked" | "failed">): boolean => run.asked === 0 || run.failed < run.asked;
export interface RunOptions { ask?: Ask; limit?: number; embedder?: Embedder; guard?: EmbedGuard; /** tree: cluster afresh instead of keeping the saved structure. */ rebuild?: boolean; /** links: only pairs across these two courses. */ between?: [string, string]; /** links: only pairs with both concepts in this course. */ within?: string; /** links: pairs per prompt. */ per?: number; /** links: only pairs with one of these concepts (and no full-scan record is made). */ only?: ReadonlySet<string> }

/** Gemini (768-d, Matryoshka-truncated) when its key is set, else the local model. LH_EMBEDDER=gemini|local overrides. */
export function chosenEmbedder(): Embedder {
	const key = () => keyValue("GEMINI_API_KEY");
	const which = process.env.LH_EMBEDDER ?? (key() ? "gemini" : "local");
	if (which === "gemini") return geminiEmbedder({ key, dim: 768 });
	return localEmbedder({ guard: machineGuard() });
}

/** Windows commit charge (committed / limit) and whether a Next build holds its lock. */
export function machineGuard(): EmbedGuard {
	return {
		commitCharge: () => {
			try {
				const out = execFileSync("powershell", ["-NoProfile", "-Command", "$o=Get-CimInstance Win32_OperatingSystem; [math]::Round((($o.TotalVirtualMemorySize-$o.FreeVirtualMemory)/$o.TotalVirtualMemorySize),3)"], { encoding: "utf8", timeout: 15000 });
				const v = Number(out.trim());
				return Number.isFinite(v) ? v : 1;
			} catch {
				return 1;
			}
		},
		buildRunning: () => fs.existsSync(path.join(process.cwd(), ".next", "lock")),
	};
}

export async function runEmbed(opts: RunOptions = {}): Promise<CurationRun> {
	const embedder = opts.embedder ?? chosenEmbedder();
	const cs = treeConcepts();
	const have = loadVectors();
	const want = new Map(cs.map((c) => [c.name, embedText(c)]));
	const stale = staleKeys(want, have, embedder.model).slice(0, opts.limit ?? Infinity);
	const run: CurationRun = { mode: "embed", prompts: stale.length, asked: 0, failed: 0, recorded: 0 };
	if (!stale.length) return run;
	if (opts.guard) assertFit(opts.guard);
	run.asked = stale.length;
	const vecs = await embedder.embed(stale.map((k) => want.get(k)!));
	stale.forEach((k, i) => { setOwn(have, k, toStored(want.get(k)!, embedder.model, vecs[i]!)); });
	for (const k of Object.keys(have)) if (!want.has(k)) delete have[k];
	saveVectors(have);
	run.recorded = stale.length;
	return run;
}

export async function runCuration(mode: CurationMode, opts: RunOptions = {}): Promise<CurationRun> {
	if (mode === "embed") return runEmbed(opts);
	const ask = opts.ask ?? cheapAsk();
	const cs = mode === "tree" || mode === "links" || mode === "dedupe" ? treeConcepts() : [];
	let state = null as ReturnType<typeof buildStructure> | null;
	if (mode === "tree") {
		const [n, v] = vectorsOf(cs);
		if (!n.length) throw new Error("Embed the glosses first.");
		state = buildStructure(n, v, opts.rebuild ? null : loadTreeState());
	}
	const pairs = mode === "links" ? pairsToAsk(cs, { between: opts.between, within: opts.within, ...(opts.only ? { only: opts.only } : {}) }) : [];
	const prompts = mode === "gloss" || mode === "english" ? planPrompts(mode) : state ? namePrompts(state, glossMap(cs)) : mode === "links" ? pairPrompts(pairs, glossMap(cs), folderTitle, opts.per) : mode === "dedupe" ? dupPrompts(dupsToAsk(cs), glossMap(cs)) : planPrompts(mode);
	const run: CurationRun = { mode, prompts: prompts.length, asked: 0, failed: 0, recorded: 0 };
	const known = new Set(courseConcepts(rawLibraryConcepts().concepts).map((c) => c.name));
	const seen = decided();
	const course = courseMap(cs);
	for (const p of prompts.slice(0, opts.limit ?? prompts.length)) {
		run.asked++;
		let raw: unknown;
		try {
			// Themes are named one after the other, each told the labels already taken, so two themes cannot get near-identical names.
			const taken = state ? [...state.themes.filter((t) => t.label && t.id !== p.folder).map((t) => t.label)] : [];
			raw = await ask(mode, taken.length ? { ...p, prompt: `${p.prompt}

Theme labels already used by the other themes of this map (yours must name a clearly different subject, sharing no key word with them): ${taken.map((t) => `"${t}"`).join(", ")}` } : p);
		} catch {
			run.failed++;
			continue;
		}
		const listed = new Set(p.names);
		if (mode === "gloss") {
			const lines = parseGloss(raw, listed);
			recordCuration(lines);
			run.recorded += lines.length;
		} else if (mode === "english") {
			const lines = parseEnglish(raw, listed);
			recordCuration(lines);
			run.recorded += lines.filter((l) => l.text).length;
		} else if (mode === "rename") {
			const lines = parseRenames(raw, listed);
			const renamed = new Set(lines.map((l) => l.name));
			recordCuration([...lines, ...p.names.filter((n) => !renamed.has(n)).map((name) => ({ kind: "rename" as const, name, to: "" }))]);
			run.recorded += lines.length;
		} else if (mode === "quality") {
			const verdicts = parseQuality(raw, listed, known);
			const flagged = new Set(verdicts.map((v) => v.name));
			recordCuration([
				...verdicts.map((v) => ({ kind: "quality" as const, name: v.name, verdict: v.verdict, ...(v.into ? { into: v.into } : {}), reason: v.reason })),
				...p.names.filter((n) => !flagged.has(n)).map((name) => ({ kind: "quality" as const, name, verdict: "keep" as const })),
			]);
			run.recorded += verdicts.length;
		} else if (mode === "homonyms") {
			const verdicts = parseHomonyms(raw, listed);
			recordCuration(verdicts.map((v) => ({ kind: "homonym" as const, name: v.name, same: v.same })));
			run.recorded += verdicts.filter((v) => !v.same).length;
		} else if (mode === "tree") {
			run.recorded += applyNames(state!, p.folder ?? "", raw);
		} else if (mode === "dedupe") {
			const verdicts = parseDup(raw, p.pairs ?? []);
			recordCuration(verdicts.map((v) => { const [keep, fold] = v.keep === "first" ? [v.a, v.b] : v.keep === "second" ? [v.b, v.a] : keepOf(v.a, v.b); return { kind: "dup" as const, name: fold, other: keep, same: v.same }; }));
			run.recorded += verdicts.filter((v) => v.same).length;
		} else {
			for (const v of parsePairs(raw, p.pairs ?? [])) {
				const key = pairKey(v.a, v.b);
				if (seen.has(key)) continue;
				seen.add(key);
				// A prerequisite inside one course is what know-check and the learning path read as "needs" (they skip links marked
				// "suggested"); across courses a model's guess stays "suggested" until the learner's answers confirm it.
				const sameCourse = course.get(v.a) === course.get(v.b);
				addLink(v.a, v.b, v.how, linkTypeOfBridge(v.type), "claude", v.type === "needs" && sameCourse ? undefined : "suggested");
				run.recorded++;
			}
			// Every pair of an answered prompt is judged (linked or "none"): never asked again.
			recordCuration((p.pairs ?? []).map(([a, b]) => ({ kind: "pair" as const, name: a, other: b })));
		}
	}
	// One atomic write (temp file, rename) after all names are in, so the live page never sees a half-named tree.
	if (state && treeRunSaves(run)) saveTreeState(state);
	// A full run (no scope) that asked everything has now looked at every concept's neighbours: later runs ask only about newcomers.
	if (mode === "links" && !opts.between && !opts.within && !opts.only && !opts.limit && run.failed === 0) recordCuration(vectorsOf(cs)[0].map((name) => ({ kind: "scan" as const, name })));
	return run;
}

/** Put one concept in a topic by hand (topic null: back to clustering). Saved in tree.json as a manual home that every tree run keeps. */
export function placeConcept(name: string, topic: string | null): boolean {
	const state = loadTreeState();
	if (!state) return false;
	if (!placeByHand(state, name, topic)) return false;
	saveTreeState(state);
	return true;
}

/** The tree as the view reads it, or null when the structure has not been built. */
export function buildConceptTree(): ConceptTree | null {
	const state = loadTreeState();
	if (!state) return null;
	const cs = treeConcepts();
	const course = new Map(cs.map((c) => [c.name, c.courses[0] ?? ""]));
	const bridges: ConceptBridge[] = storedLinks()
		.filter((l) => !l.removed && l.source === "claude" && course.has(l.a) && course.has(l.b) && course.get(l.a) !== course.get(l.b))
		.map((l) => ({ a: l.a, b: l.b, how: l.how, type: bridgeTypeOfLink(l.type), courses: [course.get(l.a)!, course.get(l.b)!] as [string, string], evidence: l.evidence === "suggested" ? "suggested" as const : "held" as const }));
	return assembleTree(state, cs, bridges);
}

/**
 * After documents arrive: judge the shared names that have no homonym verdict yet. Only new names cost anything (judged ones
 * are skipped by the plan), and no new shared name means no model call. Until judged, such a name reads as course-local
 * (core/concept-curation.ts curate), so a failed or skipped check leaves the safe default in place; it fails quietly.
 */
export async function checkNewSharedNames(ask?: Ask): Promise<CurationRun | null> {
	try {
		if (!planPrompts("homonyms").length) return null;
		return await runCuration("homonyms", ask ? { ask } : {});
	} catch {
		return null;
	}
}

let homonymTimer: ReturnType<typeof setTimeout> | undefined;
let homonymRunning = false;
/** Debounced, one at a time: a burst of imports (a whole folder) becomes one check once the writes settle. */
export function scheduleHomonymCheck(delayMs = 8000, ask?: Ask): void {
	if (homonymTimer) clearTimeout(homonymTimer);
	homonymTimer = setTimeout(() => {
		homonymTimer = undefined;
		if (homonymRunning) { scheduleHomonymCheck(delayMs, ask); return; }
		homonymRunning = true;
		void checkNewSharedNames(ask).finally(() => { homonymRunning = false; });
	}, delayMs);
	homonymTimer.unref?.();
}
