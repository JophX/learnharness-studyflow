/**
 * Settling free concept names by meaning (the second half of the one resolver, store/concepts.ts). A name the teacher
 * wrote that is no course concept's name, alias, inflection or head ("conflict misses", "replacement policy") is
 * embedded once (mind/name-vectors.json, never asked again), compared with the concepts' gloss vectors, and the nearest
 * concept is taken when it is clearly the nearest: similarity >= MIN_SIM and ahead of the runner-up by MIN_MARGIN.
 * The verdict, either way, goes to mind/resolved-names.json, so reading is a lookup and work is O(new names).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { normalize, type Vec } from "../core/concept-tree.ts";
import type { Embedder, StoredVector } from "../core/embed-port.ts";
import { keysOf } from "../core/study-text.ts";
import { toStored } from "../core/embed-port.ts";
import { conceptName, conceptResolver, decidedName, isKindOf, registerNameSettler, saveDecided } from "../store/concepts.ts";
import { chosenEmbedder } from "./concept-curation.ts";
import { loadVectors } from "../store/concept-tree.ts";
import { libraryConcepts, listDocs } from "../store/library.ts";
import { joinFreeUnits } from "../store/observe.ts";

/**
 * Calibrated on Gemini gemini-embedding-001@768 over the walk's 13 teacher-note names and 15 outside/near-miss names (the
 * numbers are in the commit message). Cosines of short names sit high (0.85-0.93 for unrelated pairs), so the score is the
 * z-score of the nearest name among all the course's concept names, and its gap to the runner-up in z units:
 * a name joins a concept only when it is clearly ahead of the pack AND the concept's gloss vector agrees.
 */
export const MIN_SIM = 0.88;
export const MIN_Z = 4.5;
export const MIN_GAP = 1.5;

const NAME_VECTORS = () => path.join(PATHS.data, "mind", "name-vectors.json");
const readNameVectors = (): Record<string, StoredVector> => { try { return JSON.parse(fs.readFileSync(NAME_VECTORS(), "utf8")); } catch { return {}; } };

const dot = (a: readonly number[], b: readonly number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

export interface Nearest { name: string; sim: number; second: number; z: number; gap: number }
/** The nearest of the given unit vectors to v, with how far ahead of the field it is (z-scores of the cosines). */
export function nearest(v: readonly number[], vectors: Readonly<Record<string, readonly number[]>>, only?: ReadonlySet<string>): Nearest | undefined {
	const sims: [string, number][] = [];
	for (const [name, u] of Object.entries(vectors)) if (u.length === v.length && (!only || only.has(name))) sims.push([name, dot(v, u)]);
	if (sims.length < 3) return undefined;
	sims.sort((a, b) => b[1] - a[1]);
	const mean = sims.reduce((a, [, x]) => a + x, 0) / sims.length;
	const sd = Math.sqrt(sims.reduce((a, [, x]) => a + (x - mean) ** 2, 0) / sims.length) || 1;
	return { name: sims[0]![0], sim: sims[0]![1], second: sims[1]![1], z: (sims[0]![1] - mean) / sd, gap: (sims[0]![1] - sims[1]![1]) / sd };
}
/** The head noun is the last word: "replacement policy" and "eviction policy" are alike, "linear regression" and "linear algebra" are not. */
export const sameHead = (a: string, b: string) => {
	const head = (x: string) => keysOf(x.split(" ").pop() ?? x, "en")[0];
	return head(a) === head(b);
};
export const clearlyNearest = (n: Nearest | undefined): n is Nearest => !!n && n.sim >= MIN_SIM && n.z >= MIN_Z && n.gap >= MIN_GAP;

/**
 * Settles the names not decided yet. Returns the names whose verdict was new. Failure to embed (no key, offline) leaves
 * them undecided, to be tried again later, and is not an error for the caller.
 */
export async function settleNames(raw: readonly string[], embedder: Embedder, folder?: string): Promise<{ settled: Record<string, string>; failed?: string }> {
	const resolve = conceptResolver(folder);
	const lib = libraryConcepts();
	const names = new Set(lib.concepts.map((c) => c.name));
	const todo = [...new Set(raw.map(conceptName).filter(Boolean))].filter((n) => !names.has(n) && resolve(n) === n && decidedName(n) === undefined);
	if (!todo.length) return { settled: {} };
	const own = readNameVectors();
	// The concepts' own names are embedded the same way once, so a name is compared with names, not with glosses.
	const need = [...new Set([...todo, ...names])].filter((n) => own[n]?.model !== embedder.model);
	let failed: string | undefined;
	if (need.length) {
		try {
			const vs = await embedder.embed(need);
			need.forEach((n, i) => { own[n] = toStored(n, embedder.model, vs[i]!); });
			fs.mkdirSync(path.dirname(NAME_VECTORS()), { recursive: true });
			fs.writeFileSync(`${NAME_VECTORS()}.tmp`, JSON.stringify(own));
			fs.renameSync(`${NAME_VECTORS()}.tmp`, NAME_VECTORS());
		} catch (e) { failed = e instanceof Error ? e.message : String(e); }
	}
	const glossAll = loadVectors();
	let only: Set<string> | undefined;
	if (folder) {
		const inFolder = new Set(listDocs().filter((d) => d.folder === folder).map((d) => d.id));
		only = new Set(lib.concepts.filter((c) => c.occurrences.some((o) => inFolder.has(o.doc))).map((c) => c.name));
	}
	const settled: Record<string, string> = {};
	const nameUnits: Record<string, number[]> = {};
	const glossUnits: Record<string, number[]> = {};
	for (const [k, sv] of Object.entries(glossAll)) if (names.has(k) && sv.model === embedder.model) glossUnits[k] = normalize(sv.v);
	for (const n of names) if (own[n]?.model === embedder.model) nameUnits[n] = normalize(own[n]!.v);
	for (const n of todo) {
		const v = own[n];
		if (!v || v.model !== embedder.model) continue;
		const hit = nearest(v.v, nameUnits, only);
		// The concept's gloss vector must agree: the name's nearest gloss is the same concept.
		const g = hit ? nearest(v.v, glossUnits, only) : undefined;
		// A kind of a concept ("scaling matrix" of "matrix") is a concept of its own: never settled onto the concept it ends in.
		settled[n] = clearlyNearest(hit) && sameHead(n, hit.name) && !isKindOf(n, hit.name) && names.has(hit.name) && (!g || g.name === hit.name || (glossUnits[hit.name] && dot(v.v, glossUnits[hit.name]!) >= g.sim - 0.02)) ? hit.name : n;
	}
	if (Object.keys(settled).length) {
		saveDecided(settled);
		if (Object.entries(settled).some(([n, to]) => n !== to)) joinFreeUnits();
	}
	return { settled, ...(failed ? { failed } : {}) };
}

registerNameSettler((names, folder) => settleNames(names, chosenEmbedder(), folder));
