/** The concept map as the page reads it: tree + concept index + cached UMAP positions. */
import { onGraph } from "../core/concept-visibility.ts";
import { layoutConcepts, mapLinks, STATE_CAN, type ConceptMapData, type Fit, type MapGroup, type MapNode } from "../core/concept-map.ts";
import type { ConceptSummary } from "../core/contracts/chat.ts";
import type { ConceptTree } from "../core/contracts/concept-tree.ts";
import { conceptIndex } from "./learner-model.ts";
import { listChats } from "./chats.ts";
import { listFolders } from "../store/folders.ts";
import { shownCourseName } from "../core/course-name.ts";
import { loadMapLayout, loadVectors, saveMapLayout } from "../store/concept-tree.ts";
import { buildConceptTree } from "./concept-curation.ts";
import { retentionFor } from "./retention.ts";
import { retentionChoices } from "../store/retention-choice.ts";
import { indexInputsKey } from "../store/concepts.ts";
import { createHash } from "node:crypto";

/** Recall for what was held and is fading or due, and the concepts the learner let fade. Never fails the map. */
function retentionOf(index: ReadonlyMap<string, ConceptSummary>) {
	const R = new Map<string, number>(), fade = new Set<string>();
	try {
		const plan = retentionFor(index);
		for (const i of [...plan.due, ...plan.upcoming, ...plan.fading]) R.set(i.name, i.R);
		for (const [name, c] of Object.entries(retentionChoices())) if (c === "fade") fade.add(name);
	} catch { /* the map does not depend on retention */ }
	return { R, fade };
}

/** UMAP over cosine distance (gloss vectors are unit length), seeded so a fit is repeatable. */
export const umapFit: Fit = async (X) => {
	const { UMAP } = await import("umap-js");
	let s = 12345;
	const random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
	const cos = (a: number[], b: number[]) => { let d = 0; for (let i = 0; i < a.length; i++) d += a[i]! * b[i]!; return 1 - d; };
	const u = new UMAP({ nComponents: 2, nNeighbors: Math.min(10, X.length - 1), minDist: 0.3, spread: 1.2, nEpochs: 500, random, distanceFn: cos });
	return await u.fitAsync(X);
};

const clean = (s: string) => s.replace(/^[\s▶•\-–]+/, "").trim();

/** Pure assembly: nodes (with positions), groups, links. */
export function assembleMap(concepts: readonly ConceptSummary[], tree: ConceptTree | null, pts: Readonly<Record<string, [number, number]>>, courses: Record<string, string>, retention: { R: ReadonlyMap<string, number>; fade: ReadonlySet<string> } = { R: new Map(), fade: new Set() }): ConceptMapData {
	const byName = new Map(concepts.map((c) => [c.name, c]));
	let groups: MapGroup[];
	let nodes: MapNode[];
	if (tree) {
		groups = tree.nodes.filter((n) => n.level !== "concept").map((n) => ({ id: n.id, l: n.label, s: n.summary, lv: n.level as "theme" | "topic", p: n.parent, size: n.size }));
		nodes = tree.nodes.filter((n) => n.level === "concept").map((n) => {
			const c = byName.get(n.id), state = c?.state ?? "planned";
			return { id: n.id, label: n.label, summary: clean(n.summary), p: n.parent, a: n.alsoIn ?? [], c: n.courses.filter((x) => x !== "mixed-review"), state, can: n.can ?? STATE_CAN[state], u: pts[n.id] ?? null };
		});
	} else {
		// No meaning tree yet: one region per course.
		const folderOf = (c: ConceptSummary) => c.folders?.[0] ?? "none";
		const slugs = [...new Set(concepts.map(folderOf))];
		groups = slugs.map((s) => ({ id: `course:${s}`, l: courses[s] ?? s, s: "", lv: "theme" as const, p: null, size: concepts.filter((c) => folderOf(c) === s).length }));
		nodes = concepts.map((c) => ({ id: c.name, label: c.name, summary: "", p: `course:${folderOf(c)}`, a: [], c: c.folders ?? [], state: c.state, can: STATE_CAN[c.state], u: pts[c.name] ?? null }));
	}
	for (const n of nodes) { const al = byName.get(n.id)?.aliases; if (al?.length) n.al = [...al]; }
	for (const n of nodes) { const r = retention.R.get(n.id); if (r !== undefined) n.r = r; if (retention.fade.has(n.id)) n.quiet = true; }
	const have = new Set(nodes.map((n) => n.id));
	return { nodes, groups, links: mapLinks(concepts.filter((c) => have.has(c.name))).filter((l) => have.has(l.a) && have.has(l.b)), courses };
}

let pending: Promise<ConceptMapData> | null = null;
/** The map built from one concept index: conceptIndex returns the same Map until its inputs (mind/, courses, chats...) change or 30 s pass. */
const built = ((globalThis as { __lhMapBuilt?: { index: object | null; value: ConceptMapData | null } }).__lhMapBuilt ??= { index: null, value: null });

/** The whole map. The first call fits UMAP once and stores it (mind/map-layout.json); later calls place only new concepts. */
export function buildConceptMap(): Promise<ConceptMapData> {
	const current = conceptIndex(listChats());
	if (built.value && built.index === current) return Promise.resolve(built.value);
	return (pending ??= (async () => {
		try {
			const index = current;
			// The graph shows what has substance or keeps coming up; a one-off passing topic stays stored but off the map.
			const concepts = [...index.values()].filter(onGraph);
			const tree = buildConceptTree();
			const stored = loadVectors();
			const vectors = new Map<string, number[]>();
			for (const c of concepts) { const v = Object.hasOwn(stored, c.name) ? stored[c.name] : undefined; if (v && v.v.length === v.dim) vectors.set(c.name, v.v); }
			const cache = loadMapLayout();
			const r = await layoutConcepts(vectors, cache, umapFit);
			if (r.fitted || r.placed.length || Object.keys(cache?.pts ?? {}).length !== Object.keys(r.cache.pts).length) saveMapLayout(r.cache);
			const value = assembleMap(concepts, tree, r.pts, Object.fromEntries(listFolders().map((f) => [f.slug, shownCourseName(f)])), retentionOf(index));
			built.index = index; built.value = value;
			return value;
		} finally {
			pending = null;
		}
	})());
}

// ---- the map, cached and versioned (12 Nov: "why are they not cached, i have to load them everytime")

/** Longest a served map is reused: recall (the dots fading) depends on the clock, everything else on files that change the key. */
export const MAP_MAX_AGE_MS = 5 * 60_000;
interface Served { key: string; at: number; etag: string; body: string }
const served = ((globalThis as { __lhMapServed?: { v: Served | null; pending: Promise<Served> | null; builds: number } }).__lhMapServed ??= { v: null, pending: null, builds: 0 });
/** How many times the map was really built (for tests and timing). */
export const mapBuilds = (): number => served.builds;
/** For tests: forget the served map. */
export function resetMapCache(): void { served.v = null; served.pending = null; served.builds = 0; }

const etagOf = (key: string) => `"${createHash("sha1").update(key).digest("base64url")}"`;

/**
 * The map as JSON text plus its ETag, kept until something it is built from changes (the same file fingerprint the concept index uses:
 * mind/, review/, learner/, courses/, chats/... sizes and mtimes) or MAP_MAX_AGE_MS passes. A repeat request costs the fingerprint
 * (a stat of each file), not the 3 s build. Building writes map-layout.json, which moves the fingerprint: the build is stored under the
 * fingerprint it left behind, and only when no other input changed meanwhile.
 */
export async function conceptMapVersioned(now: () => number = Date.now): Promise<{ etag: string; body: string }> {
	const before = indexInputsKey(listChats());
	const v = served.v;
	if (v && v.key === before && now() - v.at < MAP_MAX_AGE_MS) return v;
	const mine = (served.pending ??= (async () => {
		try {
			served.builds++;
			const value = await buildConceptMap();
			const body = JSON.stringify(value);
			const after = indexInputsKey(listChats());
			// A build that changed only its own layout file leaves a new fingerprint, stable from here; keep it under that one.
			const s: Served = { key: after, at: now(), etag: etagOf(after), body };
			served.v = s;
			return s;
		} finally {
			served.pending = null;
		}
	})());
	return mine;
}
