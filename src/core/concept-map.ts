/**
 * The concept map's pure parts: where a concept sits (UMAP of its gloss vector, computed once and cached; a new
 * concept is placed from its nearest cached neighbours, never by refitting), which links the map draws and how much
 * each is trusted, and what lights up when one concept is selected.
 *
 * Positions come from meaning, not from the course: two courses that share an idea put it in the same cloud.
 */
import type { ConceptSummary } from "./contracts/chat.ts";

export type MapLinkType = "needs" | "contrast" | "part" | "overlaps" | "related";
/** held: stated by a person/teacher/verified; suggested: proposed by a model, not yet vouched; text: only a word match or co-occurrence. */
export type MapTrust = "held" | "suggested" | "text";

export interface MapNode {
	id: string;
	label: string;
	summary: string;
	/** Topic (or course fallback) it lives in. */
	p: string | null;
	/** More groups it belongs to. */
	a: string[];
	/** Course slugs. */
	c: string[];
	/** Other names it goes by ("also called": acronyms, Swedish terms); searched like the name. */
	al?: string[];
	state: ConceptSummary["state"];
	/** 0..1: how well it is held. */
	can: number;
	/** UMAP position, or null while it has no vector yet. */
	u: [number, number] | null;
	/** Recall now (0..1) for a concept that was held and is due or fading; absent when not tracked. */
	r?: number;
	/** The learner chose "let it fade": it stays on the map as a quiet summary. */
	quiet?: boolean;
}
export interface MapGroup { id: string; l: string; s: string; lv: "theme" | "topic"; p: string | null; size: number }
/** For "needs", `a` is the prerequisite and `b` the concept that needs it. */
export interface MapLink { a: string; b: string; t: MapLinkType; h: string; ev: MapTrust; s: number }
export interface ConceptMapData { nodes: MapNode[]; groups: MapGroup[]; links: MapLink[]; courses: Record<string, string> }

export const STATE_CAN: Record<ConceptSummary["state"], number> = { solid: 0.95, learning: 0.55, shaky: 0.3, planned: 0.06 };

// ─── links ───────────────────────────────────────────────────────────────

const RANK: Record<MapLinkType, number> = { contrast: 5, needs: 4, part: 3, overlaps: 2, related: 1 };
const TRUST_RANK: Record<MapTrust, number> = { text: 0, suggested: 1, held: 2 };
const TYPE: Record<string, MapLinkType> = { contrast: "contrast", "needs": "needs", "leads-to": "needs", "part-of": "part", "has-part": "part", uses: "part", "used-for": "part", "same-as": "overlaps", related: "related" };

/** How far a link may be believed (link-trust.ts): a word match or co-occurrence is weak, a model's cross-course guess is faint until both ends are solid. */
export function trustOf(l: { evidence?: string; source?: string; role?: string }, self: ConceptSummary["state"], other: ConceptSummary["state"]): MapTrust {
	if (l.evidence === "statistical" || (l.source === "text" && l.role !== "same-as")) return "text";
	if (l.evidence === "suggested") return self === "solid" && other === "solid" ? "held" : "suggested";
	return "held";
}

/** One link per pair (the most meaningful type wins), drawn from the concept index; no cap. */
export function mapLinks(concepts: readonly ConceptSummary[]): MapLink[] {
	const state = new Map(concepts.map((c) => [c.name, c.state]));
	const out = new Map<string, MapLink>();
	for (const c of concepts) {
		for (const l of c.links) {
			const other = state.get(l.other);
			if (other === undefined || l.other === c.name) continue;
			const role = l.role ?? "related", t = TYPE[role];
			if (!t) continue;
			// needs: the other comes first. leads-to: this comes first.
			const first = role === "leads-to" ? c.name : role === "needs" ? l.other : null;
			const a = first ?? (c.name < l.other ? c.name : l.other), b = first ? (first === c.name ? l.other : c.name) : (a === c.name ? l.other : c.name);
			const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
			const next: MapLink = { a, b, t, h: l.how ?? "", ev: trustOf(l, c.state, other), s: l.strength ?? (t === "related" ? 0.3 : 0.6) };
			const cur = out.get(key);
			if (!cur || RANK[t] > RANK[cur.t] || (RANK[t] === RANK[cur.t] && TRUST_RANK[next.ev] > TRUST_RANK[cur.ev])) out.set(key, cur && !next.h ? { ...next, h: cur.h } : next);
			else if (!cur.h && next.h) cur.h = next.h;
		}
	}
	return [...out.values()];
}

// ─── selection ───────────────────────────────────────────────────────────

export interface Lit {
	/** What it needs, all the way down (transitive). */
	needs: Set<string>;
	/** What needs it, all the way up (transitive). */
	opens: Set<string>;
	/** Steps away from the selected concept (1 = direct), for fading. */
	needsDepth: Map<string, number>;
	opensDepth: Map<string, number>;
	/** Everything else it is linked to directly. */
	near: Set<string>;
}

/** Selecting a concept lights its prerequisites (what to know first) and what builds on it; neighbours of other kinds stay visible. */
export function lightUp(links: readonly { a: string; b: string; t: MapLinkType }[], id: string): Lit {
	const pre = new Map<string, string[]>(), post = new Map<string, string[]>(), near = new Set<string>();
	for (const l of links) {
		if (l.t === "needs") {
			(pre.get(l.b) ?? pre.set(l.b, []).get(l.b)!).push(l.a);
			(post.get(l.a) ?? post.set(l.a, []).get(l.a)!).push(l.b);
		}
		if (l.a === id) near.add(l.b); else if (l.b === id) near.add(l.a);
	}
	// Breadth first, so each concept gets its shortest distance.
	const walk = (g: Map<string, string[]>) => {
		const depth = new Map<string, number>();
		let layer = [id], d = 0;
		while (layer.length) {
			d++;
			const next: string[] = [];
			for (const x of layer) for (const n of g.get(x) ?? []) if (n !== id && !depth.has(n)) { depth.set(n, d); next.push(n); }
			layer = next;
		}
		return depth;
	};
	const needsDepth = walk(pre), opensDepth = walk(post);
	const needs = new Set(needsDepth.keys()), opens = new Set(opensDepth.keys());
	for (const n of [...needs, ...opens]) near.delete(n);
	return { needs, opens, needsDepth, opensDepth, near };
}

// ─── layout ──────────────────────────────────────────────────────────────

export type Vec = readonly number[];
export interface LayoutCache { v: 1; pts: Record<string, [number, number]>; sig: Record<string, string> }
export const emptyLayout = (): LayoutCache => ({ v: 1, pts: {}, sig: {} });
/** A fitter turns vectors into 2-d points (UMAP in the server; a stand-in in tests). */
export type Fit = (vectors: number[][]) => number[][] | Promise<number[][]>;

/** What identifies a stored vector: a changed embedding gets a new signature and is placed again. */
export function vecSig(v: Vec): string {
	let h = 2166136261;
	for (let i = 0; i < v.length; i += 7) h = Math.imul(h ^ Math.round(v[i]! * 1e4), 16777619) >>> 0;
	return `${v.length}:${h.toString(36)}`;
}

const dot = (a: Vec, b: Vec) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };
const hash01 = (s: string, salt: number) => { let h = 2166136261 ^ salt; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h / 4294967296; };
const FIT_MIN = 12;

export interface LayoutResult { pts: Record<string, [number, number]>; cache: LayoutCache; fitted: boolean; placed: string[]; reused: number }

/**
 * Positions for every concept that has a vector. With a cache, only concepts it does not hold (or whose vector changed)
 * are placed, each between its nearest cached neighbours in meaning: O(new x cached). Without one, a single fit.
 */
export async function layoutConcepts(vectors: ReadonlyMap<string, Vec>, cache: LayoutCache | null, fit: Fit, k = 5): Promise<LayoutResult> {
	const ids = [...vectors.keys()];
	const sigs = new Map(ids.map((id) => [id, vecSig(vectors.get(id)!)]));
	const kept = new Map<string, [number, number]>();
	for (const id of ids) { const p = cache?.pts[id]; if (p && cache?.sig[id] === sigs.get(id)) kept.set(id, p); }
	const fresh = ids.filter((id) => !kept.has(id));
	let fitted = false;
	if (kept.size < FIT_MIN && ids.length >= FIT_MIN) {
		const Y = await fit(ids.map((id) => [...vectors.get(id)!]));
		ids.forEach((id, i) => kept.set(id, [Y[i]![0]!, Y[i]![1]!]));
		fitted = true;
	} else if (fresh.length) {
		const xs = [...kept.values()].map((p) => p[0]), ys = [...kept.values()].map((p) => p[1]);
		const span = xs.length ? Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) : 1;
		const anchors = [...kept.keys()];
		for (const id of fresh) {
			const v = vectors.get(id)!;
			const near = anchors.map((o) => ({ o, s: dot(v, vectors.get(o)!) })).sort((x, y) => y.s - x.s).slice(0, k);
			let sx = 0, sy = 0, sw = 0;
			for (const { o, s } of near) { const w = Math.max(s, 0.01) ** 3, p = kept.get(o)!; sx += p[0] * w; sy += p[1] * w; sw += w; }
			// A small, repeatable offset so two new neighbours do not land on one spot.
			const r = span * 0.012, a = hash01(id, 1) * 6.2832;
			kept.set(id, sw ? [sx / sw + Math.cos(a) * r * (0.4 + hash01(id, 2)), sy / sw + Math.sin(a) * r * (0.4 + hash01(id, 2))] : [hash01(id, 3) * 2 - 1, hash01(id, 4) * 2 - 1]);
		}
	}
	const pts: Record<string, [number, number]> = {}, sig: Record<string, string> = {};
	for (const id of ids) { const p = kept.get(id); if (p) { pts[id] = p; sig[id] = sigs.get(id)!; } }
	return { pts, cache: { v: 1, pts, sig }, fitted, placed: fitted ? ids : fresh, reused: ids.length - (fitted ? ids.length : fresh.length) };
}
