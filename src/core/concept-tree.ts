/**
 * The meaning tree: concepts grouped by what they mean, not what they are called.
 *
 * 1. Every concept has a gloss, one sentence of what its course says it is (the defining sentence of its
 *    documents). Identity and similarity are decided on the gloss, so "vector" in C++ and "vector" in
 *    graphics are two concepts and "interleaved vertex data" sits beside "array of structs".
 * 2. A local multilingual embedder turns glosses into vectors (server/concept-embed.ts). Everything here is
 *    pure and takes the vectors as input, so it runs on a fake embedder in tests.
 * 3. Themes and topics are seeded by clustering the gloss vectors: agglomerative clustering with average
 *    linkage (UPGMA, Sokal and Michener 1958; the dendrogram idea behind hierarchical topic trees such as
 *    RAPTOR, Sarthi et al. 2024, which clusters chunks and summarises each cluster). The tree is cut top-down,
 *    so topics nest inside themes by construction. The cheap model only names and summarises each cluster
 *    (TnT-LLM, Wan et al. 2024, uses the same split: the model labels, it does not sort).
 * 4. A concept has one home topic (navigation, layout) and up to two other topics it is also in (a polyhierarchy,
 *    as SKOS "broader" and ISO 25964 allow), taken from strong similarity to other topics' centroids.
 * 5. Links between concepts are retrieve-then-verify: the nearest neighbours by gloss are the candidates, and
 *    the cheap model confirms each pair, types it (contrast, overlaps, needs, kind-of, part-of) and writes the
 *    one-line "how". The model never sees all pairs.
 * 6. New concepts join the nearest topic without a model call; a topic that grows past SPLIT_AT is re-clustered
 *    and only its new parts need naming. Nothing else is rebuilt.
 */

import type { ConceptBridge, ConceptBridgeType, ConceptContext, ConceptTree, ConceptTreeNode } from "./contracts/concept-tree.ts";
import { dupKey, type Prompt } from "./concept-curation.ts";
import { own, setOwn } from "./own.ts";

export type Vec = number[];

export const SPLIT_AT = 24;
export const MAX_THEMES = 12;
export const MAX_TOPICS = 12;

export function normalize(v: readonly number[]): Vec {
	let m = 0;
	for (const x of v) m += x * x;
	m = Math.sqrt(m) || 1;
	return v.map((x) => x / m);
}

/** Cosine of two unit vectors. */
export const dot = (a: readonly number[], b: readonly number[]): number => {
	let s = 0;
	for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
	return s;
};

const centroid = (vs: readonly Vec[]): Vec => {
	const c = new Array<number>(vs[0]?.length ?? 0).fill(0);
	for (const v of vs) for (let i = 0; i < c.length; i++) c[i]! += v[i]!;
	return normalize(c);
};

// ─── Clustering ────────────────────────────────────────────────────────────

export interface Dendro { items: number[]; height: number; left?: Dendro; right?: Dendro }

/**
 * Ward-linkage agglomerative clustering (Ward 1963) over unit vectors, by Lance-Williams update on squared
 * Euclidean distance (2 - 2 cos for unit vectors). Ward merges the pair that adds least variance, so clusters
 * come out compact and similar in size; average linkage peels off outliers and leaves one giant cluster.
 * O(n^3) worst case; fine for a few hundred.
 */
export function agglomerate(vs: readonly Vec[]): Dendro | null {
	const n = vs.length;
	if (!n) return null;
	const nodes: (Dendro | null)[] = vs.map((_, i) => ({ items: [i], height: 0 }));
	const d: number[][] = vs.map((a, i) => vs.map((b, j) => (i === j ? 0 : 2 - 2 * dot(a, b))));
	const size = new Array<number>(n).fill(1);
	let alive = n;
	while (alive > 1) {
		let bi = -1, bj = -1, best = Infinity;
		for (let i = 0; i < n; i++) {
			if (!nodes[i]) continue;
			for (let j = i + 1; j < n; j++) if (nodes[j] && d[i]![j]! < best) { best = d[i]![j]!; bi = i; bj = j; }
		}
		const merged: Dendro = { items: [...nodes[bi]!.items, ...nodes[bj]!.items], height: Math.max(best, nodes[bi]!.height, nodes[bj]!.height), left: nodes[bi]!, right: nodes[bj]! };
		for (let k = 0; k < n; k++) {
			if (!nodes[k] || k === bi || k === bj) continue;
			const v = ((size[bi]! + size[k]!) * d[bi]![k]! + (size[bj]! + size[k]!) * d[bj]![k]! - size[k]! * best) / (size[bi]! + size[bj]! + size[k]!);
			d[bi]![k] = v;
			d[k]![bi] = v;
		}
		size[bi] = size[bi]! + size[bj]!;
		nodes[bi] = merged;
		nodes[bj] = null;
		alive--;
	}
	return nodes.find(Boolean) ?? null;
}

/** Cut a (sub)dendrogram into at most k clusters by undoing its highest merges, so the cuts nest. */
export function cut(root: Dendro, k: number): Dendro[] {
	const parts = [root];
	while (parts.length < k) {
		let at = -1, h = -1;
		parts.forEach((p, i) => { if (p.left && p.height > h) { h = p.height; at = i; } });
		if (at < 0) break;
		const p = parts[at]!;
		parts.splice(at, 1, p.left!, p.right!);
	}
	return parts;
}

/** 5-12 themes, the first cut where none holds over a third of the concepts; else the cut with the smallest biggest theme. */
export function balancedCut(root: Dendro, n: number, lo = 5, hi = MAX_THEMES): Dendro[] {
	const biggest = (ps: Dendro[]) => Math.max(...ps.map((p) => p.items.length));
	let best = cut(root, Math.min(lo, n));
	for (let k = Math.min(lo, n); k <= Math.min(hi, n); k++) {
		const parts = cut(root, k);
		if (biggest(parts) <= n / 3) return parts;
		if (biggest(parts) < biggest(best)) best = parts;
	}
	return best;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// ─── The tree's state ──────────────────────────────────────────────────────

export interface TreeNodeState { id: string; label: string; summary: string }
export interface TreeState {
	themes: TreeNodeState[];
	topics: (TreeNodeState & { theme: string })[];
	/** Concept name -> home topic id. */
	home: Record<string, string>;
	/** Concept name -> up to two more topic ids. */
	also: Record<string, string[]>;
	/** Concept name -> topic id the learner put it in by hand. Every tree run keeps these homes; clustering never moves them. */
	manual?: Record<string, string>;
}
export const emptyTreeState = (): TreeState => ({ themes: [], topics: [], home: {}, also: {} });

/** The learner's own placements win over clustering: a manual home is set whenever its topic still exists, else forgotten. */
export function applyManual(state: TreeState): void {
	if (!state.manual) return;
	const ids = new Set(state.topics.map((t) => t.id));
	for (const [name, topic] of Object.entries(state.manual)) {
		if (ids.has(topic)) setOwn(state.home, name, topic); else delete state.manual[name];
	}
	if (!Object.keys(state.manual).length) delete state.manual;
}

/** Put a concept in a topic by hand (topic null: hand it back to clustering). False when the topic does not exist. */
export function placeByHand(state: TreeState, name: string, topic: string | null): boolean {
	if (topic === null) { if (state.manual) { delete state.manual[name]; if (!Object.keys(state.manual).length) delete state.manual; } return true; }
	if (!state.topics.some((t) => t.id === topic)) return false;
	setOwn(state.manual ??= {}, name, topic);
	setOwn(state.home, name, topic);
	const also = own(state.also, name);
	if (also?.includes(topic)) setOwn(state.also, name, also.filter((t) => t !== topic));
	return true;
}

export interface StructureOptions { alsoMargin?: number; themes?: number }

/**
 * Themes and topics from the vectors. With a prior state the structure is kept: new concepts join the
 * nearest topic, vanished ones leave, empty nodes go, and a topic over SPLIT_AT is re-clustered into new
 * unnamed topics. Without one, the whole dendrogram is cut: themes first, then topics inside each.
 */
export function buildStructure(names: readonly string[], vectors: readonly Vec[], prior: TreeState | null, opts: StructureOptions = {}): TreeState {
	const idx = new Map(names.map((n, i) => [n, i]));
	let state: TreeState;
	if (!prior || !prior.topics.length) {
		state = emptyTreeState();
		const root = agglomerate(vectors);
		if (root) {
			const themes = opts.themes ? cut(root, opts.themes) : names.length < 12 ? cut(root, 1) : balancedCut(root, names.length, clamp(Math.round(names.length / 45), 5, MAX_THEMES));
			themes.forEach((t, ti) => {
				const themeId = `theme:${ti}`;
				state.themes.push({ id: themeId, label: "", summary: "" });
				const topics = cut(t, clamp(Math.round(t.items.length / 8), 1, MAX_TOPICS));
				topics.forEach((p, pi) => {
					const topicId = `topic:${ti}.${pi}`;
					state.topics.push({ id: topicId, label: "", summary: "", theme: themeId });
					for (const i of p.items) setOwn(state.home, names[i]!, topicId);
				});
			});
		}
	} else {
		state = { themes: prior.themes.map((t) => ({ ...t })), topics: prior.topics.map((t) => ({ ...t })), home: {}, also: {}, ...(prior.manual ? { manual: { ...prior.manual } } : {}) };
		for (const [name, topic] of Object.entries(prior.home)) if (idx.has(name)) setOwn(state.home, name, topic);
		applyManual(state);
		const members = (topic: string) => names.filter((n) => own(state.home, n) === topic);
		const cents = state.topics.map((t) => ({ id: t.id, c: members(t.id).length ? centroid(members(t.id).map((n) => vectors[idx.get(n)!]!)) : null }));
		for (const n of names) {
			if (own(state.home, n)) continue;
			let best = "", sim = -2;
			for (const c of cents) if (c.c) { const s = dot(c.c, vectors[idx.get(n)!]!); if (s > sim) { sim = s; best = c.id; } }
			if (best) setOwn(state.home, n, best);
		}
		// A topic grown too big is cut into smaller ones; its parts are new and unnamed.
		for (const t of [...state.topics]) {
			const ms = members(t.id);
			if (ms.length <= SPLIT_AT) continue;
			const root = agglomerate(ms.map((n) => vectors[idx.get(n)!]!));
			if (!root) continue;
			state.topics = state.topics.filter((x) => x.id !== t.id);
			cut(root, Math.ceil(ms.length / 8)).forEach((p, i) => {
				const id = `${t.id}/${i}`;
				state.topics.push({ id, label: "", summary: "", theme: t.theme });
				for (const j of p.items) setOwn(state.home, ms[j]!, id);
			});
		}
		applyManual(state);
		const used = new Set(Object.values(state.home));
		state.topics = state.topics.filter((t) => used.has(t.id));
		const themesUsed = new Set(state.topics.map((t) => t.theme));
		state.themes = state.themes.filter((t) => themesUsed.has(t.id));
	}
	// Also-in: a clear second home. The concept must sit closer to another topic's centroid than to its own
	// centroid with itself left out (otherwise its own vector flatters its home), by `alsoMargin` or more.
	const sums = new Map<string, Vec>();
	const count = new Map<string, number>();
	for (const n of names) {
		const h = own(state.home, n);
		if (!h) continue;
		const v = vectors[idx.get(n)!]!;
		const acc = sums.get(h) ?? new Array<number>(v.length).fill(0);
		for (let i = 0; i < v.length; i++) acc[i]! += v[i]!;
		sums.set(h, acc);
		count.set(h, (count.get(h) ?? 0) + 1);
	}
	const margin = opts.alsoMargin ?? 0;
	for (const n of names) {
		const v = vectors[idx.get(n)!]!;
		const h = own(state.home, n);
		const mine = h ? sums.get(h) : undefined;
		const homeSim = mine && (count.get(h!) ?? 0) > 1 ? dot(normalize(mine.map((x, i) => x - v[i]!)), v) : 0;
		const also = [...sums].filter(([id]) => id !== h).map(([id, sum]) => ({ id, s: dot(normalize(sum), v) })).filter((c) => c.s >= homeSim + margin).sort((x, y) => y.s - x.s).slice(0, 2).map((c) => c.id);
		if (also.length) setOwn(state.also, n, also);
	}
	return state;
}

// ─── Naming the clusters ───────────────────────────────────────────────────

export const NAME_SYSTEM = [
	"You name groups of course concepts for a student. Each topic below is a cluster of concepts that mean related things; each concept has a sentence of what it means. The student reads your labels as the headings of the concept map: they find a concept by the heading it sits under, so a heading must say what the group is about.",
	"For every topic give a short label (2-5 words) that says what the group is about in plain words, never a code or a list of the member names, and a one-sentence summary. Then do the same for the theme that holds all the topics (a broader subject, 2-4 words, spanning more than one topic).",
	"Good: a topic whose members are 'cache line', 'cache miss', 'write back' and 'associativity' is 'How caches work', summary 'How a cache stores recent memory and what happens when the data is not there.' Bad: 'Cache line, miss, write back' (a list), 'Topic 3' (a code), 'Memory stuff' (vague), 'Computer architecture' for a small group (a subject, not a topic).",
	"Topics in one theme need different labels; a label may not repeat its theme's label. Use the vocabulary of the concepts' own sentences, not synonyms. A topic of mixed members: name what most of them share and let the summary mention the rest; if no group name fits, name the largest idea.",
	"Never use 'miscellaneous', 'other', 'various' or 'general'. Use the topic ids exactly as given.",
].join("\n");

export interface Gloss { name: string; gloss: string; course?: string }

const sample = <T>(xs: readonly T[], n: number): T[] => {
	if (xs.length <= n) return [...xs];
	const step = xs.length / n;
	return Array.from({ length: n }, (_, i) => xs[Math.floor(i * step)]!);
};

/** One prompt per theme that has an unnamed part. */
export function namePrompts(state: TreeState, glossOf: ReadonlyMap<string, Gloss>): Prompt[] {
	const out: Prompt[] = [];
	for (const theme of state.themes) {
		const topics = state.topics.filter((t) => t.theme === theme.id);
		if (theme.label && topics.every((t) => t.label)) continue;
		const body = topics.map((t) => {
			const ms = Object.keys(state.home).filter((n) => own(state.home, n) === t.id).map((n) => glossOf.get(n)).filter((g): g is Gloss => Boolean(g));
			return `Topic ${t.id}${t.label ? ` (now called "${t.label}")` : ""}:\n${sample(ms, 8).map((g) => `- ${g.name} :: ${g.gloss.replace(/\s+/g, " ").slice(0, 120)}`).join("\n")}`;
		}).join("\n\n");
		out.push({ system: NAME_SYSTEM, folder: theme.id, names: topics.map((t) => t.id), prompt: `Theme ${theme.id}\n\n${body}` });
	}
	return out;
}

/** Apply a naming answer to the state: only listed ids, only non-empty labels. */
export function applyNames(state: TreeState, themeId: string, raw: unknown): number {
	const r = raw as { theme?: { label?: unknown; summary?: unknown }; topics?: unknown };
	let n = 0;
	const text = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, max) : "");
	const theme = state.themes.find((t) => t.id === themeId);
	if (theme && text(r?.theme?.label, 60)) { theme.label = text(r.theme!.label, 60); theme.summary = text(r.theme!.summary, 200); n++; }
	if (Array.isArray(r?.topics)) {
		for (const it of r.topics as { id?: unknown; label?: unknown; summary?: unknown }[]) {
			const t = typeof it?.id === "string" ? state.topics.find((x) => x.id === it.id && x.theme === themeId) : undefined;
			if (t && text(it.label, 60)) { t.label = text(it.label, 60); t.summary = text(it.summary, 200); n++; }
		}
	}
	return n;
}

// ─── Retrieve, then verify ─────────────────────────────────────────────────

export interface Pair { a: string; b: string; sim: number }

/**
 * Candidates for verification: for every concept, its nearest neighbours in EACH course separately (so its own
 * course does not crowd out the others), keeping only those clearly nearer than that course's usual
 * (mean + z standard deviations of this concept's similarities to the course). No global cap; pairs once, best
 * first, minus pairs already decided.
 */
export function candidatePairs(names: readonly string[], vectors: readonly Vec[], courseOf: ReadonlyMap<string, string>, opts: { k?: number; z?: number; skip?: ReadonlySet<string>; /** Only pairs with at least one of these (concepts not yet scanned). */ fresh?: ReadonlySet<string> } = {}): Pair[] {
	const k = opts.k ?? 3, z = opts.z ?? 2;
	const seen = new Map<string, Pair>();
	for (let i = 0; i < names.length; i++) {
		const groups = new Map<string, { j: number; s: number }[]>();
		for (let j = 0; j < names.length; j++) {
			if (j === i) continue;
			const c = courseOf.get(names[j]!) ?? "";
			(groups.get(c) ?? groups.set(c, []).get(c)!).push({ j, s: dot(vectors[i]!, vectors[j]!) });
		}
		for (const g of groups.values()) {
			if (g.length < 2) continue;
			const mean = g.reduce((t, x) => t + x.s, 0) / g.length;
			const sd = Math.sqrt(g.reduce((t, x) => t + (x.s - mean) ** 2, 0) / g.length);
			for (const { j, s } of g.sort((x, y) => y.s - x.s).slice(0, k)) {
				if (s < mean + z * sd) break;
				const [a, b] = names[i]! < names[j]! ? [names[i]!, names[j]!] : [names[j]!, names[i]!];
				const key = pairKey(a, b);
				if (!opts.skip?.has(key) && !seen.has(key) && (!opts.fresh || opts.fresh.has(a) || opts.fresh.has(b))) seen.set(key, { a, b, sim: s });
			}
		}
	}
	return [...seen.values()].sort((x, y) => y.sim - x.sim);
}

export const pairKey = (a: string, b: string) => [a, b].sort().join("\u0000");

export const PAIR_SYSTEM = [
	"You check pairs of course concepts that look close in meaning. Each has a sentence of what its course says it is, and the course it is from.",
	"For each numbered pair decide how they relate, or that they do not:",
	"- contrast: looks alike but is NOT the same, easy to mix up (out-of-order execution versus context switching: both make work look parallel, one inside the CPU between instructions, the other in the operating system between programs). Look for these first; they help a student most.",
	"- overlaps: shares much of its ground, or is the same idea under another name or in another course.",
	"- needs: one must be understood before the other can be: to learn B a student has to already know A. Only when the dependency is real and direct, not just 'comes earlier' or 'goes together'. The field 'direction' is REQUIRED and names the PREREQUISITE, the one learned first: first-is-prerequisite or second-is-prerequisite. 'how' says why B cannot be understood without A.",
	"- kind-of / part-of: one is a kind of, or a part of, the other. The field 'direction' is REQUIRED: first-is-inside or second-is-inside.",
	"- none: only a shared word or loose topic. Be strict; none is a good answer.",
	"'how' is ONE plain sentence naming both ideas that a student would understand, for example: 'Interleaved vertex data in graphics is the array-of-structs layout from performance programming: it keeps what the GPU reads together close in memory.'",
].join("\n");

export function pairPrompts(pairs: readonly Pair[], glossOf: ReadonlyMap<string, Gloss>, titleOf: (course: string) => string, per = 12): Prompt[] {
	const out: Prompt[] = [];
	for (let i = 0; i < pairs.length; i += per) {
		const part = pairs.slice(i, i + per);
		const show = (n: string) => {
			const g = glossOf.get(n);
			return `${n}${g?.course ? ` [${titleOf(g.course)}]` : ""} :: ${(g?.gloss ?? "").replace(/\s+/g, " ").slice(0, 280)}`;
		};
		out.push({ system: PAIR_SYSTEM, names: part.flatMap((p) => [p.a, p.b]), prompt: part.map((p, k) => `${k + 1}.\n  first: ${show(p.a)}\n  second: ${show(p.b)}`).join("\n\n"), pairs: part.map((p) => [p.a, p.b] as [string, string]) });
	}
	return out;
}

export interface PairVerdict { a: string; b: string; type: ConceptBridgeType; how: string }
const BRIDGE_TYPES: readonly ConceptBridgeType[] = ["contrast", "overlaps", "needs", "kind-of", "part-of"];

/** Verdicts on the asked pairs only; "none", a bad type or a missing sentence is dropped. Direction puts the first-named concept where it belongs. */
export function parsePairs(raw: unknown, pairs: readonly (readonly [string, string])[]): PairVerdict[] {
	const items = (raw as { verdicts?: unknown })?.verdicts;
	if (!Array.isArray(items)) return [];
	const out = new Map<number, PairVerdict>();
	for (const it of items) {
		if (typeof it !== "object" || it === null) continue;
		const { n, type, how, direction } = it as Record<string, unknown>;
		const pair = typeof n === "number" ? pairs[n - 1] : undefined;
		if (!pair || !BRIDGE_TYPES.includes(type as ConceptBridgeType) || typeof how !== "string") continue;
		const text = how.replace(/\s+/g, " ").trim();
		if (text.length < 12) continue;
		// needs: a is the prerequisite, b depends on it. part-of / kind-of: a is inside b. Without a direction, a needs / part-of / kind-of is not recorded.
		let a = pair[0], b = pair[1];
		if (type === "needs") {
			if (direction === "second-is-prerequisite") [a, b] = [pair[1], pair[0]];
			else if (direction !== "first-is-prerequisite") continue;
		} else if (type === "part-of" || type === "kind-of") {
			if (direction === "second-is-inside") [a, b] = [pair[1], pair[0]];
			else if (direction === "first-is-inside") [a, b] = [pair[0], pair[1]];
			else continue;
		}
		out.set(n as number, { a, b, type: type as ConceptBridgeType, how: text.slice(0, 280) });
	}
	return [...out.values()];
}

// ─── Assembling the contract ───────────────────────────────────────────────

export interface TreeConcept {
	name: string;
	/** Course slugs it is a term of. */
	courses: string[];
	gloss: string;
	/** 0..1 how well held; undefined when never studied. */
	can?: number;
	contexts: ConceptContext[];
}

export const UNSORTED = "theme:unsorted";

export function assembleTree(state: TreeState, concepts: readonly TreeConcept[], bridges: readonly ConceptBridge[]): ConceptTree {
	const byName = new Map(concepts.map((c) => [c.name, c]));
	const homeOf = (c: TreeConcept) => own(state.home, c.name);
	const topicIds = new Set(state.topics.map((t) => t.id));
	const nodes: ConceptTreeNode[] = [];
	const agg = (cs: readonly TreeConcept[]) => {
		const held = cs.filter((c) => c.can !== undefined);
		return { size: cs.length, courses: [...new Set(cs.flatMap((c) => c.courses))], ...(held.length ? { can: held.reduce((s, c) => s + c.can!, 0) / held.length } : {}) };
	};
	const themeNodes: ConceptTreeNode[] = [], topicNodes: ConceptTreeNode[] = [], conceptNodes: ConceptTreeNode[] = [];
	const unsorted = concepts.filter((c) => !topicIds.has(homeOf(c) ?? ""));
	for (const t of state.topics) {
		const cs = concepts.filter((c) => homeOf(c) === t.id);
		if (!cs.length) continue;
		topicNodes.push({ id: t.id, level: "topic", label: t.label || `${cs[0]!.name} and related`, summary: t.summary, parent: t.theme, ...agg(cs) });
	}
	for (const th of state.themes) {
		const cs = concepts.filter((c) => state.topics.some((t) => t.theme === th.id && t.id === homeOf(c)));
		if (!cs.length) continue;
		themeNodes.push({ id: th.id, level: "theme", label: th.label || "Untitled theme", summary: th.summary, parent: null, ...agg(cs) });
	}
	if (unsorted.length) themeNodes.push({ id: UNSORTED, level: "theme", label: "Not sorted yet", summary: "Concepts that are not placed in the meaning tree yet.", parent: null, ...agg(unsorted) });
	for (const c of concepts) {
		const home = topicIds.has(homeOf(c) ?? "") ? homeOf(c)! : UNSORTED;
		const also = (own(state.also, c.name) ?? []).filter((t) => topicIds.has(t) && t !== home);
		conceptNodes.push({ id: c.name, level: "concept", label: c.name, summary: c.gloss, parent: home, ...(also.length ? { alsoIn: also } : {}), courses: c.courses, contexts: c.contexts, size: 1, ...(c.can !== undefined ? { can: c.can } : {}) });
	}
	nodes.push(...themeNodes, ...topicNodes, ...conceptNodes);
	const ok = (id: string) => byName.has(id);
	return { nodes, bridges: bridges.filter((b) => ok(b.a) && ok(b.b)) };
}

// ─── Near-duplicates ───────────────────────────────────────────────────────

const SPLIT_NAME = /\([^)]+\)$/;

/** Pairs that may be one idea under two names: one name inside the other as whole words, or very close vectors. Split homonyms ("vector (cg)") are different on purpose. */
export function dupCandidates(names: readonly string[], vectors: readonly Vec[], opts: { min?: number; skip?: ReadonlySet<string> } = {}): Pair[] {
	const min = opts.min ?? 0.9;
	const out: Pair[] = [];
	for (let i = 0; i < names.length; i++) {
		if (SPLIT_NAME.test(names[i]!)) continue;
		for (let j = i + 1; j < names.length; j++) {
			if (SPLIT_NAME.test(names[j]!)) continue;
			const s = dot(vectors[i]!, vectors[j]!);
			const inside = ` ${names[j]} `.includes(` ${names[i]} `) || ` ${names[i]} `.includes(` ${names[j]} `);
			if (!(inside || s >= min)) continue;
			const [a, b] = names[i]! < names[j]! ? [names[i]!, names[j]!] : [names[j]!, names[i]!];
			if (!opts.skip?.has(dupKey(a, b))) out.push({ a, b, sim: s });
		}
	}
	return out.sort((x, y) => y.sim - x.sim);
}

export const DUP_SYSTEM = [
	"You decide whether two course concepts are the SAME idea written two ways, so they can be one entry. Each has a sentence of what its course says it is.",
	"same = true only when the two definitions say the SAME thing: whatever one definition states, the other states too, and a student who knows one knows the other. That is a plural, a longer or shorter way to say it, an abbreviation, a spelling ('cspace' and 'cspace representation'; 'robot operation system' and 'robot operating system').",
	"same = false when the definitions differ in what they describe, even if the concepts are closely related: one is a part, kind, user, goal, result or example of the other, one is the method and the other the thing it produces, or they merely go together ('vertex' and 'vertex shader', 'cache' and 'cache miss', 'collision avoidance' and 'obstacle avoidance', 'relational graph' and 'topological map', 'carrot point' and 'goal point', 'short term perception map' and 'local occupancy grid'). Related is not the same. When unsure, false.",
	"Also same = false for a general word and a specific idea ('bandwidth' and 'memory bandwidth'), a word and a phrase it is only part of ('feasible' and 'feasible path'), and an algorithm and the object it is named after ('random graph' and 'rrg', the rapidly-exploring random graph).",
	"When same = true, say in `keep` which name is the proper term, the one a textbook would use as the entry: the full term, not an abbreviation alone ('lookup table', not 'lut'), not a fragment ('feature based localization', not 'feature based'), not a verb or an article ('vectorization', not 'vectorize'; 'carrot point', not 'the carrot'). The other name stays as an alias.",
	"Answer every numbered pair.",
].join("\n");

export function dupPrompts(pairs: readonly Pair[], glossOf: ReadonlyMap<string, Gloss>, per = 25): Prompt[] {
	const out: Prompt[] = [];
	for (let i = 0; i < pairs.length; i += per) {
		const part = pairs.slice(i, i + per);
		const show = (n: string) => `${n} :: ${(glossOf.get(n)?.gloss ?? "").replace(/\s+/g, " ").slice(0, 130)}`;
		out.push({ system: DUP_SYSTEM, names: part.flatMap((p) => [p.a, p.b]), prompt: part.map((p, k) => `${k + 1}.\n  first: ${show(p.a)}\n  second: ${show(p.b)}`).join("\n\n"), pairs: part.map((p) => [p.a, p.b] as [string, string]) });
	}
	return out;
}

export interface DupVerdict { a: string; b: string; same: boolean; /** Which name is the proper term, when the model said. */ keep?: "first" | "second" }

/** Verdicts on the asked pairs only, one per pair. */
export function parseDup(raw: unknown, pairs: readonly (readonly [string, string])[]): DupVerdict[] {
	const items = (raw as { verdicts?: unknown })?.verdicts;
	if (!Array.isArray(items)) return [];
	const out = new Map<number, DupVerdict>();
	for (const it of items) {
		const { n, same, keep } = (it ?? {}) as Record<string, unknown>;
		const pair = typeof n === "number" ? pairs[n - 1] : undefined;
		if (pair && typeof same === "boolean") out.set(n as number, { a: pair[0], b: pair[1], same, ...(keep === "first" || keep === "second" ? { keep } : {}) });
	}
	return [...out.values()];
}

/** Which name stays when the model did not say: the shorter (fewer words, then fewer letters, then alphabetical). The other becomes its alias. */
export const keepOf = (a: string, b: string): [keep: string, fold: string] => {
	const w = (x: string) => x.split(" ").length;
	return w(a) !== w(b) ? (w(a) < w(b) ? [a, b] : [b, a]) : a.length !== b.length ? (a.length < b.length ? [a, b] : [b, a]) : a < b ? [a, b] : [b, a];
};

/**
 * One gloss per concept, no two the same where the concept has another sentence to give. Concepts whose best
 * sentence is also defining for another term (a sentence listing several terms) get their next-best; those
 * with a single option keep it. Defined-first order is the caller's; concepts with fewer options choose first.
 */
export function distinctGlosses<T extends { text: string }>(options: ReadonlyMap<string, readonly T[]>): Map<string, T> {
	const out = new Map<string, T>();
	const used = new Set<string>();
	for (const [name, opts] of [...options].sort((x, y) => x[1].length - y[1].length || (x[0] < y[0] ? -1 : 1))) {
		const pick = opts.find((o) => !used.has(o.text)) ?? opts[0];
		if (!pick) continue;
		used.add(pick.text);
		out.set(name, pick);
	}
	return out;
}
