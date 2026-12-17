/**
 * The concept map's canvas: a cloud of concepts placed by meaning, regions named from the meaning tree that roll up
 * when zoomed out, colour from how well each concept is held, lines by link type and trust. Plain canvas, no React:
 * the page (concept-map.tsx) and a static test harness both drive it.
 *
 * Reading rules: known concepts are marked but never glow over their surroundings; unknown concepts
 * are drawn open and outlined so they are the easiest thing to see; "needs" links are arrows; lines sit above any
 * glow; a selected concept lights what it needs (fading with distance, unknown steps flagged) and what it unlocks.
 */
import { placeLabel } from "@/src/core/label-place";
import { matchConceptNames, type NameHit } from "@/src/core/concept-search";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import { keepByLift } from "@/src/core/group-links";
import { stronglyConnected } from "@/src/core/concept-cycles";
import { lightUp, type ConceptMapData, type Lit, type MapLinkType, type MapTrust } from "@/src/core";

type RGB = [number, number, number];
interface Region { lvl: 1 | 2; id: string; label: string; ms: N[]; kids: Region[]; parent: Region | null; x: number; y: number; can: number; hue: number }
interface N {
	state: string; id: string; label: string; summary: string; courses: string[]; also: string[]; aliases: string[]; can: number; u: [number, number] | null; rec?: number; quiet?: boolean;
	i: number; deg: number; nb: { n: N; l: L }[]; x: number; y: number; ux: number; uy: number; r: number; imp: number;
	r1: Region | null; r2: Region | null; c1: number; c2: number; hx: number; hy: number;
}
interface L { a: N; b: N; t: MapLinkType; h: string; ev: MapTrust; s: number; cross: boolean; cx: number; cy: number; hard: number; minZ: number; kind: "" | "pre" | "opens" | "near"; depth: number; tr?: boolean }
/** One dependency between two layout units (a concept, or a whole loop condensed into one): the original links it stands for. */
interface Ed { a: N; b: N; kind: "pre" | "opens"; ls: L[]; tr?: boolean }

export interface TipInfo { x: number; y: number; title: string; body: string }
export interface EngineOpts {
	data: ConceptMapData;
	canvas: HTMLCanvasElement;
	mini: HTMLCanvasElement;
	width: number;
	height: number;
	dpr?: number;
	/** Pixels the right-hand panel takes when a concept is selected. */
	panelWidth?: number;
	makeCanvas?: () => HTMLCanvasElement;
	/** Frame scheduler; absent means the caller calls draw() itself (tests). */
	raf?: (cb: (t: number) => void) => void;
	display?: (label: string) => string;
	/** CSS font-family for canvas labels. */
	font?: string;
	onSelect?: (id: string | null) => void;
	onTip?: (t: TipInfo | null) => void;
	onCrumb?: (parts: string[]) => void;
	/** The previous engine's layout and camera (snapshot()), so a reload with changed data keeps where every concept sat
	 *  and where the learner was looking: only new concepts are placed, and the view does not jump. */
	prev?: EngineSnapshot;
}

export interface EngineSnapshot { pos: Map<string, [number, number]>; view: { x: number; y: number; k: number }; zoom: number }

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };

const CSS = (c: RGB, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
// The knowledge colours are the app's --know-* tokens (app/globals.css; tests/concept-map-ui.test.ts keeps them equal). Learning is blue, known well gold, shaky red, not yet studied a hollow ring in its topic's colour.
const KNOW = { none: [138, 156, 214] as RGB, learning: [92, 150, 230] as RGB, solid: [236, 200, 100] as RGB, shaky: [255, 122, 107] as RGB };
function hsl(h: number, s: number, l: number): RGB { s /= 100; l /= 100; const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))); return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))]; }

// Line colours: by type, never by knowledge, so a line reads the same over a bright or a dark region.
const LINE: Record<MapLinkType, RGB> = { needs: [132, 190, 255], contrast: [255, 112, 118], part: [96, 216, 190], overlaps: [186, 150, 255], related: [170, 182, 210] };
const PRE: RGB = [255, 190, 82], OPENS: [number, number, number] = [96, 224, 255];
export const LINE_CSS: Record<MapLinkType, string> = Object.fromEntries(Object.entries(LINE).map(([k, v]) => [k, `rgb(${v.join(",")})`])) as never;
export const PRE_CSS = `rgb(${PRE.join(",")})`, OPENS_CSS = `rgb(${OPENS.join(",")})`;
const TRUST_A: Record<MapTrust, number> = { held: 0.62, suggested: 0.34, text: 0.2 };
/** Dependencies found only from matching words in the text (317 of 588): hidden until about 60 concepts are on screen (zoom ~3.3, where the view holds ~600/3.3^2), or on hover/selection. */
const TEXT_NEEDS_Z = 3.4;
const TRUST_Z: Record<MapTrust, number> = { held: 0.2, suggested: 1.2, text: 1.9 };

export function createMapEngine(o: EngineOpts) {
	const cv = o.canvas, mainCtx = cv.getContext("2d")!, mctx = o.mini.getContext("2d")!;
	let W = o.width, H = o.height; const DPR = o.dpr ?? 1;
	const panelW = o.panelWidth ?? 380;
	let display = o.display ?? ((s: string) => s);
	let ctx = mainCtx;
	let dirty = true, dead = false;
	// FOCUS MODE (v4): fz eases 0..1 over ~250 ms while a concept is selected; fset is the chain that stays sharp.
	let fz = 0, fset = new Set<N>(), pass: "all" | "bg" | "chain" = "all";
	const BS = 0.5, FOCUS_MS = 250, OPEN_MAX = 10;
	const mk = o.makeCanvas ?? (() => document.createElement("canvas"));
	const off = mk();

	// ---- data
	const nodes: N[] = o.data.nodes.map((n, i) => ({ state: n.state, id: n.id, label: n.label, summary: n.summary, courses: n.c, also: n.a, aliases: n.al ?? [], can: n.can, u: n.u, rec: n.r, quiet: n.quiet, i, deg: 0, nb: [], x: 0, y: 0, ux: 0, uy: 0, r: 0, imp: 0, r1: null, r2: null, c1: 0, c2: 0, hx: 0, hy: 0 }));
	const byId = new Map(nodes.map((n) => [n.id, n]));
	/** Draw order of the dots (best known on top), sorted once, not per frame. */
	const byCan = [...nodes].sort((a, b) => b.can - a.can);
	const links: L[] = [];
	for (const l of o.data.links) {
		const A = byId.get(l.a), B = byId.get(l.b);
		if (!A || !B) continue;
		const x: L = { a: A, b: B, t: l.t, h: l.h, ev: l.ev, s: l.s, cross: !A.courses.some((c) => B.courses.includes(c)), cx: 0, cy: 0, hard: 0, minZ: l.t === "needs" && l.ev === "text" ? TEXT_NEEDS_Z : l.t === "needs" || l.t === "contrast" ? TRUST_Z[l.ev] : TRUST_Z[l.ev] + 0.5, kind: "", depth: 0 };
		links.push(x); A.deg++; B.deg++; A.nb.push({ n: B, l: x }); B.nb.push({ n: A, l: x });
	}
	// Loops in the notes: concepts that (through "needs" links) need each other cannot be ordered, so each such strongly
	// connected group is one "learned together" unit in the focus layout. The first member is the unit's face: the least known one.
	const groupOf = new Map<N, N[]>();
	for (const comp of stronglyConnected(nodes, (x) => x.nb.filter((e) => e.l.t === "needs" && e.l.a === x).map((e) => e.n))) {
		if (comp.length < 2) continue;
		comp.sort((p, q) => p.can - q.can || p.i - q.i);
		for (const m of comp) groupOf.set(m, comp);
	}
	const members = (m: N): readonly N[] => groupOf.get(m) ?? [m];
	const rep = (m: N): N => groupOf.get(m)?.[0] ?? m;
	for (const n of nodes) n.r = 3.6 + 1.0 * Math.sqrt(n.deg);
	{ const sorted = [...nodes].sort((a, b) => b.deg - a.deg); sorted.forEach((n, i) => (n.imp = 1 - i / Math.max(1, sorted.length - 1))); }
	const courseLabel = (s: string) => o.data.courses[s] ?? s;

	// ---- positions: UMAP of meaning, then a light relax so no two overlap and linked ideas sit near each other
	{
		const have = nodes.filter((n) => n.u);
		let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
		for (const n of have) { x0 = Math.min(x0, n.u![0]); x1 = Math.max(x1, n.u![0]); y0 = Math.min(y0, n.u![1]); y1 = Math.max(y1, n.u![1]); }
		// Stretch to the canvas aspect (within reason) so the map fills the screen and neighbouring clouds are pushed apart.
		const asp = Math.max(0.6, Math.min(2.4, (o.width * 0.8) / Math.max(1, o.height - 190))), ww = x1 - x0 || 1e-9, hh = y1 - y0 || 1e-9;
		const sxs = have.length ? 2600 / Math.max(ww, (hh * asp), 1e-9) : 1, sys = have.length ? sxs * Math.max(0.55, Math.min(2.2, (ww / hh) / asp)) : 1;
		const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
		for (const n of have) { n.ux = (n.u![0] - cx) * sxs; n.uy = (n.u![1] - cy) * sys; n.x = n.ux; n.y = n.uy; }
		const rr = rng(7);
		for (const n of nodes) if (!n.u) {
			const ps = n.nb.map((e) => e.n).filter((m) => m.u);
			n.ux = (ps.length ? ps.reduce((s, m) => s + m.ux, 0) / ps.length : 0) + (rr() - 0.5) * 30; n.uy = (ps.length ? ps.reduce((s, m) => s + m.uy, 0) / ps.length : 0) + (rr() - 0.5) * 30; n.x = n.ux; n.y = n.uy;
		}
		const LS: Record<MapLinkType, number> = { contrast: 0.05, needs: 0.05, part: 0.06, overlaps: 0.05, related: 0.012 };
		// A reload keeps the previous layout: concepts that sat somewhere stay put (pinned), and the relax runs only when
		// new concepts arrived, briefly, to settle those. The full 300-tick relax over every concept runs once per page.
		const prevPos = o.prev?.pos;
		let fresh = nodes.length;
		if (prevPos) {
			fresh = 0;
			for (const n of nodes) {
				const p = prevPos.get(n.id) as [number, number] | undefined;
				if (p) { n.x = p[0]; n.y = p[1]; (n as { fx?: number }).fx = p[0]; (n as { fy?: number }).fy = p[1]; } else fresh++;
			}
		}
		if (fresh > 0) forceSimulation(nodes as never[])
			.force("x", forceX<N>((n) => n.ux).strength(0.22))
			.force("y", forceY<N>((n) => n.uy).strength(0.22))
			.force("link", forceLink(links.map((l) => ({ source: l.a, target: l.b, t: l.t }))).distance(34).strength((l: { t: MapLinkType }) => LS[l.t] ?? 0.02))
			.force("charge", forceManyBody().strength(-6).distanceMax(80))
			.force("col", forceCollide<N>((n) => n.r + 4).iterations(2))
			.stop().tick(prevPos ? 60 : 300);
		if (prevPos) for (const n of nodes) { delete (n as { fx?: number }).fx; delete (n as { fy?: number }).fy; }
	}
	for (const l of links) {
		const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, len = Math.hypot(dx, dy) || 1, bend = 0.1 * len * ((l.a.i + l.b.i) % 2 ? 1 : -1);
		l.cx = (l.a.x + l.b.x) / 2 - (dy / len) * bend; l.cy = (l.a.y + l.b.y) / 2 + (dx / len) * bend;
		l.hard = Math.sqrt(l.a.can * l.b.can);
	}

	for (const n of nodes) { n.hx = n.x; n.hy = n.y; }
	// ---- regions: the map's own clouds, in two levels (far, then nearer), named from the meaning tree.
	// They follow where the concepts actually sit; a tree theme that holds most of the map cannot name a cloud, a topic can.
	const regions1: Region[] = [], regions2: Region[] = [], regById = new Map<string, Region>();
	const groups = new Map(o.data.groups.map((g) => [g.id, g]));
	function kmeans(pts: N[], k: number, seed: number): number[] {
		const r = rng(seed), n = pts.length; k = Math.max(1, Math.min(k, n));
		if (!n) return [];
		const C = [pts[Math.floor(r() * n)]!].map((p) => ({ x: p.x, y: p.y }));
		while (C.length < k) { const d = pts.map((p) => Math.min(...C.map((c) => (p.x - c.x) ** 2 + (p.y - c.y) ** 2))); let t = r() * d.reduce((a, b) => a + b, 0), i = 0; for (; i < n - 1; i++) { t -= d[i]!; if (t <= 0) break; } C.push({ x: pts[i]!.x, y: pts[i]!.y }); }
		const asg = new Array<number>(n).fill(0);
		for (let it = 0; it < 40; it++) {
			let ch = false;
			pts.forEach((p, i) => { let b = 0, bd = 1e18; C.forEach((c, j) => { const d = (p.x - c.x) ** 2 + (p.y - c.y) ** 2; if (d < bd) { bd = d; b = j; } }); if (asg[i] !== b) { asg[i] = b; ch = true; } });
			C.forEach((c, j) => { let sx2 = 0, sy2 = 0, m = 0; pts.forEach((p, i) => { if (asg[i] === j) { sx2 += p.x; sy2 += p.y; m++; } }); if (m) { c.x = sx2 / m; c.y = sy2 / m; } });
			if (!ch) break;
		}
		return asg;
	}
	{
		// Regions are the meaning tree's own: themes far away, topics nearer, with the tree's names. A concept the tree does
		// not place, or a map with no tree, falls back to clouds found from where the concepts sit, named after their hubs.
		const byRegion = new Map<string, Region>();
		const ensure = (g: { id: string; l: string; lv: string }, lvl: 1 | 2, parent: Region | null) => {
			const key = (lvl === 1 ? "A" : "B") + g.id;
			let R = byRegion.get(key);
			if (!R) { R = { lvl, id: key, label: g.l, ms: [], kids: [], parent, x: 0, y: 0, can: 0, hue: 0 }; byRegion.set(key, R); (lvl === 1 ? regions1 : regions2).push(R); parent?.kids.push(R); }
			return R;
		};
		const loose: N[] = [];
		for (const n of nodes) {
			const g = groups.get(o.data.nodes[n.i]?.p ?? "");
			if (!g || g.id.startsWith("course:")) { loose.push(n); continue; }
			const R1 = g.lv === "theme" ? ensure(g, 1, null) : groups.get(g.p ?? "") ? ensure(groups.get(g.p!)!, 1, null) : ensure({ id: "none", l: "Other", lv: "theme" }, 1, null);
			const R2 = g.lv === "topic" ? ensure(g, 2, R1) : ensure({ id: g.id + ":all", l: g.l, lv: "topic" }, 2, R1);
			R1.ms.push(n); R2.ms.push(n); n.r1 = R1; n.r2 = R2;
		}
		if (loose.length) {
			const hubName = (ms: N[]) => { const hubs = [...ms].sort((x, y) => y.deg - x.deg).slice(0, 2).map((n) => display(n.label)); const nm = hubs.join(" & "); return nm[0]!.toUpperCase() + nm.slice(1); };
			const k = Math.max(1, Math.min(8, Math.round(Math.sqrt(loose.length / 6)))), asg = kmeans(loose, k, 5);
			for (let c = 0; c < k; c++) {
				const ms = loose.filter((_, i) => asg[i] === c); if (!ms.length) continue;
				const R1 = ensure({ id: "loose" + c, l: hubName(ms), lv: "theme" }, 1, null), R2 = ensure({ id: "loose" + c + ":all", l: R1.label, lv: "topic" }, 2, R1);
				for (const n of ms) { R1.ms.push(n); R2.ms.push(n); n.r1 = R1; n.r2 = R2; }
			}
		}
		for (const R of [...regions1, ...regions2]) regById.set(R.id, R);
	}
	// A region is named where its concepts are densest: the median, then twice the median of the closer 60%.
	const core = (ms: N[]) => {
		let xs = ms.map((n) => n.x), ys = ms.map((n) => n.y), cx = med(xs), cy = med(ys), keep = ms;
		for (let i = 0; i < 2 && keep.length > 4; i++) { keep = [...keep].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy)).slice(0, Math.ceil(keep.length * 0.6)); cx = med(keep.map((n) => n.x)); cy = med(keep.map((n) => n.y)); }
		return [cx, cy] as const;
	};
	for (const R of [...regions1, ...regions2]) { [R.x, R.y] = core(R.ms); R.can = R.ms.length ? R.ms.reduce((s, n) => s + n.can, 0) / R.ms.length : 0; }
	{
		// A curated palette (A3.3): eight hues in the blue-violet-teal range plus a warm one, assigned so regions whose centres are near each other differ.
		// The catch-all "Not sorted yet" region gets a neutral grey and is named "Other ideas" at sub-region size.
		const HUES = [205, 228, 252, 276, 318, 168, 140, 32], dh = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
		const named = regions1.filter((R) => !R.id.includes("unsorted")), neutral = regions1.filter((R) => R.id.includes("unsorted"));
		for (const R of neutral) { R.hue = -1; R.label = "Other ideas"; }
		const m = named.length, cost = (as: number[]) => { let c = 0; for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) { const d = Math.hypot(named[i]!.x - named[j]!.x, named[i]!.y - named[j]!.y) || 1, hd = Math.max(8, dh(as[i]!, as[j]!)); c += (1 / (d * d)) * (3600 / (hd * hd)) * 1e4; } return c; };
		let bestA = named.map((_, i) => HUES[i % HUES.length]!), bestC = cost(bestA);
		const rr2 = rng(11);
		for (let t = 0; t < 4000; t++) { const as = [...HUES].sort(() => rr2() - 0.5).slice(0, m), c = cost(as); if (c < bestC) { bestC = c; bestA = as; } }
		named.forEach((R, i) => { R.hue = bestA[i]!; });
		for (const R of regions2) R.hue = R.parent!.hue < 0 ? -1 : (R.parent!.hue + ((R.parent!.kids.indexOf(R) % 5) - 2) * 7 + 360) % 360;
	}
	for (const n of nodes) { n.c1 = n.r1?.can ?? n.can; n.c2 = n.r2?.can ?? n.c1; }
	/** One line per pair of groups that have links between them (counted once, at load): `n` links, `w` its share 0..1 of the busiest pair. */
	type Ribbon = { a: Region; b: Region; n: number; w: number; cx: number; cy: number };
	const ribbons = (key: "r1" | "r2") => {
		const m = new Map<string, { a: Region; b: Region; n: number }>(), deg = new Map<string, number>();
		let total = 0;
		for (const l of links) {
			const a = l.a[key] ?? (key === "r2" ? l.a.r1 : null), b = l.b[key] ?? (key === "r2" ? l.b.r1 : null);
			// The baseline is cross-group links only, and the unsorted region (hue < 0, "Other ideas") never gets a line:
			// it is not a big concept, just what the tree has not placed yet.
			if (!a || !b || a === b || a.hue < 0 || b.hue < 0) continue;
			total++; deg.set(a.id, (deg.get(a.id) ?? 0) + 1); deg.set(b.id, (deg.get(b.id) ?? 0) + 1);
			const [p, q] = a.id < b.id ? [a, b] : [b, a], k = p.id + "|" + q.id;
			(m.get(k) ?? m.set(k, { a: p, b: q, n: 0 }).get(k)!).n++;
		}
		const byId2 = new Map<string, Region>([...regions1, ...regions2].map((R) => [R.id, R]));
		// Tuned on the real map (12 Nov, 7 themes): cross-theme lift runs 0.2-4.1; 1.2 keeps the ties that mean something
		// (path search <-> vehicle motion 4.1, 3D graphics <-> spatial geometry 1.9) and drops the size-driven rest.
		return keepByLift([...m.values()].map((e) => ({ a: e.a.id, b: e.b.id, n: e.n })), deg, total, { minLift: 1.2, perGroup: 2 }).map((e) => {
			const A = byId2.get(e.a)!, B = byId2.get(e.b)!, dx = B.y - A.y, dy = B.x - A.x, len = Math.hypot(dx, dy) || 1, sg = (A.id.length + B.id.length) % 2 ? 1 : -1;
			return { a: A, b: B, n: e.n, w: e.w, cx: (A.x + B.x) / 2 - (dx / len) * 0.08 * len * sg, cy: (A.y + B.y) / 2 + (dy / len) * 0.08 * len * sg } as Ribbon;
		});
	};
	const rib1 = ribbons("r1"), rib2 = ribbons("r2");
	// Which groups touch which (for hovering a group), and how far a group spreads (world units, for hit-testing its blob).
	const ribAdj = (list: Ribbon[]) => { const m = new Map<Region, Set<Region>>(); for (const e of list) { (m.get(e.a) ?? m.set(e.a, new Set()).get(e.a)!).add(e.b); (m.get(e.b) ?? m.set(e.b, new Set()).get(e.b)!).add(e.a); } return m; };
	const adj1 = ribAdj(rib1), adj2 = ribAdj(rib2);
	const reach = new Map<Region, number>();
	for (const R of [...regions1, ...regions2]) reach.set(R, Math.max(24, 1.5 * med(R.ms.map((n) => Math.hypot(n.x - R.x, n.y - R.y)))));

	// ---- view
	let bb = { x0: -1, x1: 1, y0: -1, y1: 1 };
	if (nodes.length) { const xs = nodes.map((n) => n.x).sort((a, b) => a - b), ys = nodes.map((n) => n.y).sort((a, b) => a - b), lo = Math.floor(nodes.length * 0.01), hi = Math.max(lo, Math.ceil(nodes.length * 0.99) - 1); bb = { x0: xs[lo]!, x1: xs[hi]!, y0: ys[lo]!, y1: ys[hi]! }; }
	let K0 = 1;
	let sized = false;
	const view = { x: 0, y: 0, k: 1 };
	const goal: { k: number; anchor: { sx: number; sy: number; wx: number; wy: number } | null; centre: { x: number; y: number; sx: number; sy: number } | null } = { k: 1, anchor: null, centre: null };
	const zoomLevel = () => view.k / K0;
	const KMIN = () => K0 * 0.6, KMAX = () => K0 * 30;
	const pw = () => W - (selected ? panelW : 0);
	function fit(instant = false) {
		const w = pw();
		K0 = Math.min(w / (bb.x1 - bb.x0 + 220), (H - 190) / (bb.y1 - bb.y0 + 220));
		const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
		goal.k = K0; goal.anchor = null; goal.centre = { x: cx, y: cy, sx: w / 2, sy: H / 2 - 10 };
		if (instant) { view.k = K0; view.x = goal.centre.sx - cx * K0; view.y = goal.centre.sy - cy * K0; }
		dirty = true;
	}
	function zoomAt(sx: number, sy: number, f: number) { goal.k = Math.max(KMIN(), Math.min(KMAX(), goal.k * f)); goal.anchor = { sx, sy, wx: (sx - view.x) / view.k, wy: (sy - view.y) / view.k }; goal.centre = null; dirty = true; }
	function flyTo(wx: number, wy: number, k: number, sx?: number) { goal.k = Math.max(KMIN(), Math.min(KMAX(), k)); goal.anchor = null; goal.centre = { x: wx, y: wy, sx: sx ?? pw() / 2, sy: H / 2 }; dirty = true; }
	function stepView(dt: number) {
		const u = 1 - Math.exp(-dt * 9), lk = Math.log(view.k), gk = Math.log(goal.k);
		let moving = Math.abs(lk - gk) > 0.0008;
		view.k = moving ? Math.exp(lk + (gk - lk) * u) : goal.k;
		if (goal.anchor) { const a = goal.anchor; view.x = a.sx - a.wx * view.k; view.y = a.sy - a.wy * view.k; }
		else if (goal.centre) {
			const c = goal.centre, tx = c.sx - c.x * view.k, ty = c.sy - c.y * view.k;
			if (Math.hypot(tx - view.x, ty - view.y) > 0.4) { view.x += (tx - view.x) * u; view.y += (ty - view.y) * u; moving = true; } else { view.x = tx; view.y = ty; }
		}
		return moving;
	}

	// ---- selection, hover, course focus
	let selected: N | null = null, hover: N | null = null, hoverEdge: L | null = null, mx = 0, my = 0, courseFocus: string | null = null;
	let lit: Lit | null = null;
	let active: N | null = null, actSet: Set<N> | null = null;
	/** The only node-to-node links that ever draw: the selected concept's chain, or the hovered concept's own links. Never the whole web. */
	let drawLinks: L[] = [];
	/** The group under the pointer (a label or its blob) and the groups it connects to; null when none. */
	let hoverReg: Region | null = null, hoverSet: Set<Region> | null = null;
	function setActive() {
		active = selected ?? hover; actSet = null;
		if (active) { actSet = new Set([active]); for (const e of active.nb) actSet.add(e.n); }
		if (selected && lit) {
			const sel = selected.id;
			for (const l of links) {
				l.kind = ""; l.depth = 0;
				if (l.t === "needs" && (lit.needs.has(l.a.id)) && (l.b.id === sel || lit.needs.has(l.b.id))) { l.kind = "pre"; l.depth = lit.needsDepth.get(l.a.id) ?? 1; }
				else if (l.t === "needs" && lit.opens.has(l.b.id) && (l.a.id === sel || lit.opens.has(l.a.id))) { l.kind = "opens"; l.depth = lit.opensDepth.get(l.b.id) ?? 1; }
				else if (l.a === selected || l.b === selected) l.kind = "near";
			}
		} else for (const l of links) { l.kind = ""; l.depth = 0; }
		drawLinks = selected && lit ? links.filter((l) => l.kind !== "") : hover ? hover.nb.map((e) => e.l) : [];
	}
	/** The group whose blob the pointer is over (themes when zoomed out, topics once their labels show), nearest centre first. */
	function pickRegion(px: number, py: number): Region | null {
		if (selected) return null;
		const z = zoomLevel(), list = z < 1.4 ? regions1 : regions2;
		let best: Region | null = null, bd = 1;
		for (const R of list) {
			if (R.ms.length < 3) continue;
			const d = Math.hypot(sx(R.x) - px, sy(R.y) - py) / Math.max(30, reach.get(R)! * view.k);
			if (d < bd) { bd = d; best = R; }
		}
		return best;
	}
	function setHoverReg(R: Region | null) {
		if (R === hoverReg) return;
		hoverReg = R;
		hoverSet = R ? new Set([R, ...((R.lvl === 1 ? adj1 : adj2).get(R) ?? [])]) : null;
		dirty = true;
	}
	function select(id: string | null, flyIn = false) {
		const n = id ? byId.get(id) ?? null : null;
		selected = n; lit = n ? lightUp(links.map((l) => ({ a: l.a.id, b: l.b.id, t: l.t })), n.id) : null;
		fset = new Set<N>();
		fpre = new Set<N>();
		if (n && lit) {
			const sr = rep(n), add = (m: N) => { for (const x of members(m)) fset.add(x); };
			add(n);
			for (const id of lit.needs) { const m = byId.get(id); if (m && rep(m) !== sr) { fpre.add(rep(m)); add(m); } }
			// what it opens: best-connected first, at most OPEN_MAX shown; the rest are counted ("+N more"), never drawn as a wall.
			// Walk forward over units (a loop is one unit), so no unit is both a prerequisite and a dependent.
			const od = new Map<N, number>(), seen = new Set<N>([sr]), q: N[] = [sr];
			while (q.length) { const x = q.shift()!, dx = x === sr ? 0 : od.get(x)!; for (const mm of members(x)) for (const e of mm.nb) if (e.l.t === "needs" && e.l.a === mm) { const r = rep(e.n); if (seen.has(r)) continue; seen.add(r); od.set(r, dx + 1); q.push(r); } }
			const unitDeg = (m: N) => members(m).reduce((s, x) => s + x.deg, 0);
			const o2 = [...od.keys()], d1 = o2.filter((m) => od.get(m) === 1).sort((p, q) => unitDeg(q) - unitDeg(p)), d2 = o2.filter((m) => od.get(m) === 2).sort((p, q) => unitDeg(q) - unitDeg(p));
			const shown = d1.slice(0, OPEN_MAX); for (const m of shown) add(m);
			let cnt = shown.length;
			for (const m of d2) { if (cnt >= OPEN_MAX) break; if (members(m).some((mm) => mm.nb.some((e) => e.l.t === "needs" && e.l.b === mm && shown.includes(rep(e.n))))) { add(m); cnt++; } }
			fmoreN = o2.length - cnt;
		}
		setHoverReg(null); setActive();
		if (n && fset.size) layoutChain(rep(n)); o.onSelect?.(n?.id ?? null);
		if (n && flyIn) focusOn(n);
		dirty = true;
	}
	/**
	 * Centres a concept at a mid zoom where its neighbourhood and its chain of prerequisites (and what it opens) are readable:
	 * the camera frames the whole chain with the direct neighbours when that fits between 1.4x and 7x of the fitted view;
	 * a chain too far-flung for that is left to the minimap and the camera frames the concept and its direct neighbours
	 * (2.2x to 7x), keeping the concept itself in the middle.
	 */
	/** Focus mode: fit the view to the chain (what it needs, and what needs it up to two steps), between the top bar and the bottom controls. */
	const fl = new Map<N, { x: number; y: number }>(); let flLinks: L[] = [], fcen = { x: 0, y: 0 }, fk = 1;
	/**
	 * Focus layout (v4). Layered, left to right, so every dependency line points forward:
	 *  - a prerequisite's column is -(its LONGEST path to the chosen concept), so it always sits left of everything that needs it (v3 used the shortest path, which let lines run backwards or sideways);
	 *  - what the concept opens sits to its right (longest path from it);
	 *  - redundant lines (a needs b, b needs c, and a also needs c directly) are dropped in focus: the chain already says it;
	 *  - rows inside a column are ordered by repeated barycenter sweeps over all neighbours (fewest crossings kept), then spaced evenly;
	 *  - spacing comes from the viewport so everything fits; a long list of "opens" is capped and counted instead of drawn.
	 */
	interface FLab { lines: string[]; tag: string; px: number; wt: number; lh: number; w: number; h: number; dx: number; dy: number }
	interface FPill { x0: number; x1: number; y0: number; y1: number }
	const FPAD = 20, FTOP = 70, FBOT = 150, FNODE = 18, FTOPOFF = 20, F_MAXSC = 1.5, F_MINSC = 11 / 14;
	let fLabs = new Map<N, FLab>(), fLabPos = new Map<N, { x: number; y: number }>(), fs = 1, fOverflow = false, fAnchor = { sx: 0, sy: 0 }, fOff = { x: 0, y: 0 }, fPill: FPill | null = null;
	let fmore: { n: number; x: number; y: number } | null = null, fmoreN = 0, fpre = new Set<N>(), chain: Ed[] = [];
	function layoutChain(sel: N) {
		for (const [m] of fl) { m.x = m.hx; m.y = m.hy; }
		fl.clear(); fmore = null;
		for (const l of links) l.tr = false;
		const org = selected!, unit = (m: N) => fset.has(m) && rep(m) === m;
		const byPair = new Map<string, Ed>();
		for (const l of links) {
			if (!(l.kind === "pre" || (l.kind === "opens" && !lit!.needs.has(l.a.id) && !lit!.needs.has(l.b.id))) || !fset.has(l.a) || !fset.has(l.b)) continue;
			const a = rep(l.a), b = rep(l.b); if (a === b) continue;
			const key = a.i + ">" + b.i, e = byPair.get(key) ?? byPair.set(key, { a, b, kind: l.kind === "pre" ? "pre" : "opens", ls: [] }).get(key)!;
			e.ls.push(l);
		}
		const E = [...byPair.values()]; chain = E;
		const out = new Map<N, Ed[]>(); for (const l of E) (out.get(l.a) ?? out.set(l.a, []).get(l.a)!).push(l);
		const reach = (from: N, to: N, skip: Ed) => { const seen = new Set<N>([from]), st = [from]; while (st.length) { const x = st.pop()!; for (const l of out.get(x) ?? []) { if (l === skip || seen.has(l.b)) continue; if (l.b === to) return true; seen.add(l.b); st.push(l.b); } } return false; };
		for (const l of E) if (reach(l.a, l.b, l)) { l.tr = true; for (const o of l.ls) o.tr = true; }
		let R = E.filter((l) => !l.tr);
		const col = new Map<N, number>([[sel, 0]]);
		const memoL = new Map<N, number>([[sel, 0]]);
		const pre = (m: N): number => { if (memoL.has(m)) return memoL.get(m)!; memoL.set(m, 0); let v = 0; for (const l of E) if (l.a === m && l.kind === "pre") v = Math.max(v, 1 + pre(l.b)); memoL.set(m, v); return v; };
		const memoO = new Map<N, number>([[sel, 0]]);
		const opn = (m: N): number => { if (memoO.has(m)) return memoO.get(m)!; memoO.set(m, 1); let v = 1; for (const l of E) if (l.b === m && l.kind === "opens") v = Math.max(v, 1 + opn(l.a)); memoO.set(m, v); return v; };
		for (const m of fset) if (unit(m) && m !== sel) col.set(m, fpre.has(m) ? -pre(m) : opn(m));
				const cols = new Map<number, N[]>();
		for (const [m, c] of col) (cols.get(c) ?? cols.set(c, []).get(c)!).push(m);
		const cs = [...cols.keys()].sort((x, y) => x - y), ncol = cs.length;
		// Ordering uses a nominal row pitch; the real pixel spacing is computed after the order is known (see pixel layout below).
		const gy = 56;
		const yOf = new Map<N, number>();
		const place = (ms: N[]) => ms.forEach((m, i) => yOf.set(m, (i - (ms.length - 1) / 2) * gy));
		for (const [, ms] of cols) { ms.sort((p, q) => p.hy - q.hy); place(ms); }
		const nbrs = (m: N, side: -1 | 1) => { const c = col.get(m)!, r: N[] = []; for (const l of R) { const o = l.a === m ? l.b : l.b === m ? l.a : null; if (o && (col.get(o)! - c) * side > 0) r.push(o); } return r; };
		const bary = (c: number, side: -1 | 1) => {
			const ms = cols.get(c)!, bc = new Map(ms.map((m) => { const nb = nbrs(m, side); return [m, nb.length ? nb.reduce((t, o) => t + yOf.get(o)!, 0) / nb.length : yOf.get(m)!] as const; }));
			ms.sort((p, q) => bc.get(p)! - bc.get(q)!); place(ms);
		};
		const inward = () => { for (const c of cs.filter((v) => v < 0).reverse()) bary(c, 1); for (const c of cs.filter((v) => v > 0)) bary(c, -1); };
		const outward = () => { for (const c of cs.filter((v) => v < 0)) bary(c, -1); for (const c of cs.filter((v) => v > 0).reverse()) bary(c, 1); };
		const yy = (l: Ed, c: number) => { const ca = col.get(l.a)!, cb = col.get(l.b)!, t = (c - ca) / (cb - ca); return yOf.get(l.a)! + (yOf.get(l.b)! - yOf.get(l.a)!) * t; };
		const crossings = () => { let n = 0; for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) { const p = R[i]!, q = R[j]!; if (p.a === q.a || p.b === q.b || p.a === q.b || p.b === q.a) continue; const lo = Math.max(col.get(p.a)!, col.get(q.a)!), hi = Math.min(col.get(p.b)!, col.get(q.b)!); if (lo > hi) continue; const d0 = yy(p, lo) - yy(q, lo), d1 = yy(p, hi) - yy(q, hi); if (d0 * d1 < 0) n++; } return n; };
		const snap = () => new Map([...cols].map(([c, ms]) => [c, [...ms]] as [number, N[]]));
		let bestC = crossings(), bestOrd = snap();
		for (let it = 0; it < 16; it++) {
			if (it % 2) outward(); else inward();
			const c = crossings(); if (c < bestC) { bestC = c; bestOrd = snap(); }
		}
		for (const [c, ms] of bestOrd) { cols.set(c, ms); place(ms); }
		// local search: swap neighbours in a column while that removes crossings
		for (let pass2 = 0, ch = true; ch && pass2 < 8; pass2++) { ch = false; for (const c of cs) { if (c === 0) continue; const ms = cols.get(c)!; for (let i = 0; i + 1 < ms.length; i++) { const before = crossings(); [ms[i], ms[i + 1]] = [ms[i + 1]!, ms[i]!]; place(ms); if (crossings() < before) ch = true; else { [ms[i], ms[i + 1]] = [ms[i + 1]!, ms[i]!]; place(ms); } } } }
		fk = K0 * 3;
		// ---- pixel layout: labels are measured, wrapped to a width and laid out so none touch; the whole chain then fits the visible canvas.
		const textOf = (m: N) => (groupOf.has(m) ? groupText(m) : display(m.label)), tagOf = (m: N) => (groupOf.has(m) ? "learned together" : "");
		const availW = Math.max(160, W - panelW - 2 * FPAD), availH = Math.max(160, H - FTOP - FBOT);
		const pillText = fmoreN > 0 ? "+" + fmoreN + " more it opens (listed on the right)" : "";
		const wrap = (text: string, px: number, wt: number, lw: number) => {
			const out: string[] = []; let cur = "";
			for (const w of text.split(" ")) { const t = cur ? cur + " " + w : w; if (cur && textW(t, px, wt) > lw) { out.push(cur); cur = w; } else cur = t; }
			if (cur) out.push(cur); return out;
		};
		const build = (sc: number, lw: number) => {
			const labs = new Map<N, FLab>(), colW = new Map<number, number>();
			for (const [m, c] of col) {
				const px = (m === sel ? 15.5 : 14) * sc, wt = m === sel ? 700 : 600, lines = wrap(textOf(m), px, wt, lw), tag = tagOf(m), lh = px * 1.25;
				const w = Math.max(...lines.map((t) => textW(t, px, wt)), tag ? textW(tag, 10, 600) : 0), h = lines.length * lh + (tag ? 13 : 0);
				labs.set(m, { lines, tag, px, wt, lh, w, h, dx: 0, dy: 0 });
				colW.set(c, Math.max(colW.get(c) ?? 0, w));
			}
			const xs = new Map<number, number>([[cs[0]!, 0]]), ys = new Map<N, number>();
			for (let i = 1; i < cs.length; i++) xs.set(cs[i]!, xs.get(cs[i - 1]!)! + (colW.get(cs[i - 1]!)! + colW.get(cs[i]!)!) / 2 + 12);
			const x0c = xs.get(0)!; for (const [c, v] of xs) xs.set(c, v - x0c);
			let ex0 = Infinity, ex1 = -Infinity, ey0 = Infinity, ey1 = -Infinity;
			for (const c of cs) {
				// rows follow their own label heights: the next node starts below this label
				const ms = cols.get(c)!, step = ms.slice(1).map((m, i) => FTOPOFF + labs.get(ms[i]!)!.h + FNODE + 6), tot = step.reduce((a, b) => a + b, 0);
				let y = -tot / 2; ms.forEach((m, i) => { ys.set(m, y); if (i < step.length) y += step[i]!; });
				ex0 = Math.min(ex0, xs.get(c)! - colW.get(c)! / 2); ex1 = Math.max(ex1, xs.get(c)! + colW.get(c)! / 2);
				ey0 = Math.min(ey0, ys.get(ms[0]!)! - FNODE); ey1 = Math.max(ey1, ys.get(ms[ms.length - 1]!)! + FTOPOFF + labs.get(ms[ms.length - 1]!)!.h);
			}
			let pill: FPill | null = null;
			if (pillText) {
				const pw = textW(pillText, 13, 600) + 20, cx = xs.get(1) ?? xs.get(cs[cs.length - 1]!)!;
				const px0 = cx - pw / 2; // may widen the chain
				pill = { x0: px0, x1: px0 + pw, y0: ey1 + 10, y1: ey1 + 36 }; ey1 += 36; ex0 = Math.min(ex0, pill.x0); ex1 = Math.max(ex1, pill.x1);
			}
			return { labs, xs, ys, ex0, ex1, ey0, ey1, pill, fits: ex1 - ex0 <= availW && ey1 - ey0 <= availH };
		};
		// Largest label scale that fits, trying wide labels first; a narrower wrap trades width for height, so take whichever scale is biggest.
		let best: { sc: number; r: ReturnType<typeof build> } | null = null;
		for (const lw of [220, 190, 160, 136, 116, 100, 88, 76, 66, 58]) {
			let lo = 0.5, hi = F_MAXSC;
			if (build(hi, lw).fits) lo = hi; else { for (let it = 0; it < 14; it++) { const mid = (lo + hi) / 2; if (build(mid, lw).fits) lo = mid; else hi = mid; } }
			const r = build(lo, lw); if (r.fits && (!best || lo > best.sc + 0.01)) best = { sc: lo, r };
		}
		// Nothing reaches a readable size: use the readable size and let the chain run past the edge; the view keeps the chosen concept in sight and the chain can be dragged.
		if (!best || best.sc < F_MINSC) { let r = build(F_MINSC, 76); for (const lw of [116, 96, 76]) { const q = build(F_MINSC, lw); if (q.ey1 - q.ey0 < r.ey1 - r.ey0 + 1e-6 || q.ex1 - q.ex0 < r.ex1 - r.ex0) r = q; } best = { sc: F_MINSC, r }; }
		const { r } = best, labs = r.labs;
		fs = best.sc; fOverflow = !r.fits;
		const yOfPx = r.ys;
		for (const [m, c] of col) for (const x of members(m)) fl.set(x, { x: org.hx + r.xs.get(c)! / fk, y: org.hy + yOfPx.get(m)! / fk });
		fLabs = labs; fLabPos = new Map([...col.keys()].map((m) => [m, { x: r.xs.get(col.get(m)!)!, y: yOfPx.get(m)! }]));
		// where the window's centre sits in chain offsets: the middle of the chain, or (overflow) the chosen concept, kept inside the chain's ends
		const midX = (r.ex0 + r.ex1) / 2, midY = (r.ey0 + r.ey1) / 2;
		const cenX = r.ex1 - r.ex0 <= availW ? midX : Math.max(r.ex0 + availW / 2, Math.min(r.ex1 - availW / 2, 0));
		const cenY = r.ey1 - r.ey0 <= availH ? midY : Math.max(r.ey0 + availH / 2, Math.min(r.ey1 - availH / 2, 0));
		fAnchor = { sx: FPAD + availW / 2, sy: FTOP + availH / 2 };
		fOff = { x: cenX, y: cenY };
		fPill = r.pill;
		if (r.pill) fmore = { n: fmoreN, x: org.hx + (r.pill.x0 + r.pill.x1) / 2 / fk, y: org.hy + (r.pill.y0 + r.pill.y1) / 2 / fk };
		fcen = { x: org.hx + cenX / fk, y: org.hy + cenY / fk };
		flLinks = links.filter((l) => fl.has(l.a) || fl.has(l.b));
	}
	function focusFit() {
		goal.k = Math.max(KMIN(), Math.min(KMAX(), fk)); goal.anchor = null; goal.centre = { x: fcen.x, y: fcen.y, sx: fAnchor.sx, sy: fAnchor.sy }; dirty = true;
	}
	function focusOn(n: N) {
		if (fset.size) { focusFit(); return; }
		const free = W - panelW, avail = Math.max(120, free - 120), availH = Math.max(120, H - 200);
		const frame = (set: Set<N>, lo: number) => {
			let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
			for (const m of set) { x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y); }
			const want = Math.min(avail / Math.max(x1 - x0, 1e-6), availH / Math.max(y1 - y0, 1e-6));
			return { k: Math.min(K0 * 7, Math.max(K0 * lo, want)), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, fits: want >= K0 * lo };
		};
		const near = new Set<N>([n]);
		for (const e of n.nb) near.add(e.n);
		const chain = new Set<N>(near);
		if (lit) for (const id of [...lit.needs, ...lit.opens]) { const m = byId.get(id); if (m) chain.add(m); }
		const wide = frame(chain, 1.4);
		const off = 24; // A5.4: centre a little left of the panel's edge so the right-most lit labels clear it
		if (wide.fits) { flyTo(wide.cx, wide.cy, wide.k, free / 2 - off); return; }
		const close = frame(near, 2.2);
		flyTo(close.fits ? close.cx : n.x, close.fits ? close.cy : n.y, close.k, free / 2 - off);
	}
	const sx = (x: number) => view.x + x * view.k, sy = (y: number) => view.y + y * view.k;
	/** On-screen radius: every concept stays readable from far away, and grows as you come close. */
	// A concept keeps about the same size on screen at every zoom (it grows only a little), so zooming in spreads concepts apart instead of inflating them.
	const nodeR = (n: N) => Math.min(11, Math.max(4.4, n.r * 0.95 * Math.pow(Math.max(zoomLevel(), 0.5), 0.2)));
	function pick(px: number, py: number): N | null {
		const wx = (px - view.x) / view.k, wy = (py - view.y) / view.k;
		let best: N | null = null, bd = 1e9;
		for (const n of nodes) {
			if (courseFocus && !n.courses.includes(courseFocus)) continue;
			const d = Math.hypot(n.x - wx, n.y - wy) * view.k - nodeR(n);
			if (d < bd && d < 8) { bd = d; best = n; }
		}
		return best;
	}
	function pickEdge(px: number, py: number): L | null {
		if (!active) return null;
		let best: L | null = null, bd = 7;
		for (const e of active.nb) {
			const l = e.l, ax = sx(l.a.x), ay = sy(l.a.y), bx = sx(l.b.x), by = sy(l.b.y), cx = sx(l.cx), cy = sy(l.cy);
			for (let t = 0.1; t <= 0.91; t += 0.1) { const m = 1 - t, qx = m * m * ax + 2 * m * t * cx + t * t * bx, qy = m * m * ay + 2 * m * t * cy + t * t * by, d = Math.hypot(qx - px, qy - py); if (d < bd) { bd = d; best = l; } }
		}
		return best;
	}
	const TYPE_NAME: Record<MapLinkType, string> = { contrast: "Easy to mix up", needs: "Needs", part: "Part of", overlaps: "Overlaps", related: "Related" };
	const stateWord = (c: number) => (c > 0.78 ? "You hold this well" : c > 0.5 ? "Getting there" : c > 0.2 ? "Shaky" : "Not known yet");
	function tip() {
		let t: TipInfo | null = null;
		if (hoverEdge && active) {
			const l = hoverEdge, other = l.a === active ? l.b : l.a;
			const dir = l.t === "needs" ? (l.b === active ? `${display(active.label)} needs ${display(other.label)}` : `${display(other.label)} needs ${display(active.label)}`) : `${display(active.label)} ↔ ${display(other.label)}`;
			t = { x: mx, y: my, title: `${TYPE_NAME[l.t]}: ${dir}`, body: (l.h || "No sentence recorded for this link.") + (l.ev === "suggested" ? " (suggested, not confirmed)" : "") };
		} else if (hover) t = { x: mx, y: my, title: display(hover.label), body: `${hover.courses.map(courseLabel).join(" + ") || "no course"} · ${stateWord(hover.can)}${hover.summary ? ` — ${hover.summary.length > 160 ? hover.summary.slice(0, 158) + "…" : hover.summary}` : ""}` };
		o.onTip?.(t);
	}

	// ---- sprites: one soft glow for the known-well colour
	const sprites: HTMLCanvasElement[] = [];
	// REDESIGN: soft region clouds. Every concept adds a blob of its region's colour to a small offscreen field; the field is
	// scaled up with smoothing, so dense areas read as one body of cloud with feathered edges and sparse areas stay thin.
	let fieldKey = "", fieldState = "", fieldCam = "", fieldAt = -1, camMovedAt = 0, clock = 0;
	const fieldView = { x: 0, y: 0, k: 1 };
	const field = mk(), FS = 3, blobs = new Map<number, HTMLCanvasElement>();
	function blob(hue: number) {
		const h = hue < 0 ? -1 : (Math.round(hue / 5) * 5) % 360;
		let sp = blobs.get(h);
		if (!sp) {
			sp = mk(); sp.width = sp.height = 128;
			const g = sp.getContext("2d")!, gr = g.createRadialGradient(64, 64, 0, 64, 64, 64), c = h < 0 ? "hsla(220,9%,62%," : `hsla(${h},52%,58%,`;
			gr.addColorStop(0, c + ".5)"); gr.addColorStop(0.4, c + ".26)"); gr.addColorStop(0.75, c + ".08)"); gr.addColorStop(1, c + "0)");
			g.fillStyle = gr; g.fillRect(0, 0, 128, 128); blobs.set(h, sp);
		}
		return sp;
	}
	function drawClouds(z: number, k: number, vis: (n: N) => boolean, dimOthers: boolean, inFocus: (n: N) => boolean) {
		const fw = Math.ceil(W / FS), fh = Math.ceil(H / FS), fc = field;
		// The blobs are a pure function of the camera and what is dimmed, so a frame where only labels or the minimap changed reuses the last field.
		const cam = `${view.x}|${view.y}|${k}`, state = `${fw}|${fh}|${dimOthers ? active!.id : ""}|${courseFocus ?? ""}|${hoverReg?.id ?? ""}|${z > 1.6 ? 1 : z < 0.8 ? 0 : Math.round(z * 10)}`;
		const key = `${state}|${cam}`;
		if (fc.width !== fw || fc.height !== fh) { fc.width = fw; fc.height = fh; fieldKey = ""; }
		if (cam !== fieldCam) { fieldCam = cam; camMovedAt = clock; }
		// Re-rendering the field draws one sprite per concept (~1600): never every frame. While the camera moves, the last
		// field is reused, moved and scaled with the view; it is redrawn once the camera rests, when it has drifted too far,
		// or (throttled) when what is dimmed changed. Until then frames keep coming, so the final redraw always happens.
		const s = view.k / fieldView.k;
		const stale = key !== fieldKey;
		const rebuild = stale && (fieldKey === "" || clock - camMovedAt >= 0.1 || s < 0.67 || s > 1.5 || (state !== fieldState && clock - fieldAt >= 0.12));
		if (stale && !rebuild) dirty = true;
		if (rebuild) {
		fieldKey = key; fieldState = state; fieldAt = clock; fieldView.x = view.x; fieldView.y = view.y; fieldView.k = view.k;
		const f = fc.getContext("2d")!; f.setTransform(1, 0, 0, 1, 0, 0); f.clearRect(0, 0, fw, fh);
		const R = Math.min(200, 74 * k * Math.pow(Math.max(z, 0.6), -0.2)) / FS, mix = smooth(0.8, 1.6, z);
		for (const n of nodes) {
			if (!vis(n)) continue;
			const on = (!dimOthers || actSet!.has(n)) && inFocus(n) && (!hoverReg || hoverSet!.has((hoverReg.lvl === 1 ? n.r1 : n.r2)!)), h1 = n.r1?.hue ?? 210, h2 = n.r2?.hue ?? h1;
			let d = ((h2 - h1 + 540) % 360) - 180; if (h1 < 0 || h2 < 0) d = 0;
			f.globalAlpha = on ? 1 : 0.25;
			f.drawImage(blob(h1 < 0 ? -1 : h1 + d * mix), sx(n.hx) / FS - R, sy(n.hy) / FS - R, R * 2, R * 2);
		}
		}
		ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
		const m = view.k / fieldView.k;
		ctx.globalAlpha = 0.46 * (1 - 0.25 * smooth(2.5, 6, z)); ctx.drawImage(fc, view.x - fieldView.x * m, view.y - fieldView.y * m, fw * FS * m, fh * FS * m); ctx.globalAlpha = 1;
	}
	function glow() {
		const i = 0;
		if (!sprites[i]) {
			const s = mk(); s.width = s.height = 96;
			const g = s.getContext("2d")!, gr = g.createRadialGradient(48, 48, 0, 48, 48, 48), k = KNOW.solid.join(",");
			gr.addColorStop(0, `rgba(${k},.5)`); gr.addColorStop(0.5, `rgba(${k},.14)`); gr.addColorStop(1, `rgba(${k},0)`);
			g.fillStyle = gr; g.fillRect(0, 0, 96, 96); sprites[i] = s;
		}
		return sprites[i]!;
	}
	const dust = (() => { const r = rng(3); return Array.from({ length: 220 }, () => ({ x: r(), y: r(), s: r() * 1.1 + 0.25, a: r() * 0.4 + 0.08, p: r() * 0.2 + 0.03 })); })();
	const labelState = new Map<string, { a: number; c: Cand }>();
	interface Cand { id: string; text: string; x: number; y: number; px: number; w: number; region?: 1 | 2; rgb: RGB; alpha: number; pri: number; spacing?: number; node?: N; sub?: string; sub2?: string; tag?: string; must?: boolean; lead?: [number, number]; lines?: string[]; lh?: number; bw?: number; bh?: number; fixed?: boolean }
	let fontFam = o.font ?? 'ui-sans-serif,system-ui,"Segoe UI",sans-serif';
	const ctxFont = (px: number, w = 500) => `${w} ${px}px ${fontFam}`;
	const wcache = new Map<string, number>();
	const textW = (txt: string, px: number, w: number) => { const key = txt + "|" + w; let b = wcache.get(key); if (b == null) { ctx.font = ctxFont(100, w); b = ctx.measureText(txt).width / 100; wcache.set(key, b); } return b * px; };

	function curve(l: L) { ctx.moveTo(sx(l.a.x), sy(l.a.y)); ctx.quadraticCurveTo(sx(l.cx), sy(l.cy), sx(l.b.x), sy(l.b.y)); }
	/** Arrowhead on the curve at t, pointing from a (what comes first) to b (what needs it). */
	function arrow(l: L, t: number, size: number, col: string) {
		const ax = sx(l.a.x), ay = sy(l.a.y), bx = sx(l.b.x), by = sy(l.b.y), cx = sx(l.cx), cy = sy(l.cy), m = 1 - t;
		const px = m * m * ax + 2 * m * t * cx + t * t * bx, py = m * m * ay + 2 * m * t * cy + t * t * by;
		const dx = 2 * m * (cx - ax) + 2 * t * (bx - cx), dy = 2 * m * (cy - ay) + 2 * t * (by - cy), d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
		ctx.beginPath(); ctx.moveTo(px + ux * size, py + uy * size); ctx.lineTo(px - ux * size * 0.8 - uy * size * 0.7, py - uy * size * 0.8 + ux * size * 0.7); ctx.lineTo(px - ux * size * 0.8 + uy * size * 0.7, py - uy * size * 0.8 - ux * size * 0.7); ctx.closePath();
		ctx.fillStyle = col; ctx.fill();
	}

	let reserved: [number, number, number, number][] = [];
	let drawn = 0, lastCrumb = "";
	function draw(dt = 0.016) {
		clock += dt;
		const want = selected && fset.size ? 1 : 0;
		if (fz !== want) { fz = want > fz ? Math.min(want, fz + dt * 1000 / FOCUS_MS) : Math.max(want, fz - dt * 1000 / FOCUS_MS); dirty = true; }
		if (fl.size) {
			const e = fz * fz * (3 - 2 * fz);
			for (const [m, t] of fl) { m.x = m.hx + (t.x - m.hx) * e; m.y = m.hy + (t.y - m.hy) * e; }
			for (const l of flLinks) { const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, len = Math.hypot(dx, dy) || 1, bend = 0.1 * len * ((l.a.i + l.b.i) % 2 ? 1 : -1); l.cx = (l.a.x + l.b.x) / 2 - (dy / len) * bend; l.cy = (l.a.y + l.b.y) / 2 + (dx / len) * bend; }
			if (fz === 0 && !selected) { fl.clear(); flLinks = []; }
		}
		if (fz <= 0) { pass = "all"; ctx = mainCtx; paint(); }
		else {
			const e = fz * fz * (3 - 2 * fz);
			if (fz < 1) { pass = "all"; ctx = mainCtx; paint(); }
			// the background layer (everything but the chain) goes to a half-size canvas, then comes back blurred and darkened
			const oc = off!, ow = Math.ceil(W * DPR * BS), oh = Math.ceil(H * DPR * BS);
			if (oc.width !== ow || oc.height !== oh) { oc.width = ow; oc.height = oh; }
			pass = "bg"; ctx = oc.getContext("2d")!; paint();
			ctx = mainCtx; ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
			ctx.globalAlpha = e; ctx.filter = "blur(5px)"; ctx.drawImage(oc, 0, 0, W, H); ctx.filter = "none";
			ctx.fillStyle = "rgba(5,7,13,.5)"; ctx.globalAlpha = 0.5 * e; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
			pass = "chain"; paint();
		}
		pass = "all";
		const z = zoomLevel();
		drawLabels(dt, z, (n: N) => { const X = sx(n.x), Y = sy(n.y); return X > -80 && X < W + 80 && Y > -80 && Y < H + 80; }, flaggedList);
		drawMini();
		crumb(z);
		drawn++;
	}
	let flaggedList: N[] = [];
	function paint() {
		const z = zoomLevel(), k = view.k, bgp = pass === "bg", chp = pass === "chain", sc = bgp ? BS : 1;
		ctx.setTransform(DPR * sc, 0, 0, DPR * sc, 0, 0);
		const bg = ctx.createRadialGradient(W * 0.5, H * 0.5, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.7);
		bg.addColorStop(0, "#0d1226"); bg.addColorStop(1, "#05070d");
		if (!chp) { ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H); }
		if (!chp) for (const d of dust) { ctx.fillStyle = `rgba(190,205,255,${d.a})`; ctx.fillRect(((d.x * W + view.x * d.p) % W + W) % W, ((d.y * H + view.y * d.p) % H + H) % H, d.s, d.s); }
		const vx0 = -view.x / k - 80, vy0 = -view.y / k - 80, vx1 = (W - view.x) / k + 80, vy1 = (H - view.y) / k + 80;
		const vis = (n: N) => n.x > vx0 && n.x < vx1 && n.y > vy0 && n.y < vy1;
		const dimOthers = !!active && !bgp, picking = !!selected;
		const inFocus = (n: N) => !courseFocus || n.courses.includes(courseFocus);
		const w1 = 1 - smooth(1.0, 1.9, z), w2 = smooth(0.8, 1.4, z) * (1 - smooth(2.3, 3.6, z)), w0 = smooth(2.1, 3.4, z), ws = w1 + w2 + w0 || 1;
		const eff = (n: N) => (w1 * n.c1 + w2 * n.c2 + w0 * n.can) / ws;

		// 1. clouds: a soft wash of each region's colour. Ordinary blending and low alpha, so it tints the ground without bleaching anything.
		const haloR = Math.min(190, 78 * k * Math.pow(Math.max(z, 0.6), -0.2)), cloudA = 0.22 * (1 - 0.2 * smooth(2.5, 6, z));
		if (chp) { /* chain pass: no clouds */ }
		else drawClouds(z, k, vis, dimOthers, inFocus);
		ctx.globalAlpha = 1;

		// 2. group-to-group lines: one per pair of groups that have links between them (aggregated once at load, never node to node).
		// Strength (width and opacity) is the pair's share of the busiest pair; no arrowheads. Hovering a group lights its own lines and dims the rest.
		const drawRibbons = (list: Ribbon[], level: 1 | 2, a: number, only: Region | null) => {
			if (a <= 0.01) return;
			ctx.lineCap = "round";
			for (const e of list) {
				if (only && e.a !== only && e.b !== only) continue;
				const mine = !!only || (hoverReg?.lvl === level && (e.a === hoverReg || e.b === hoverReg));
				ctx.beginPath(); ctx.moveTo(sx(e.a.x), sy(e.a.y)); ctx.quadraticCurveTo(sx(e.cx), sy(e.cy), sx(e.b.x), sy(e.b.y));
				ctx.strokeStyle = CSS(mine ? [190, 210, 250] : [150, 178, 235], Math.min(0.7, a * (mine ? 0.5 : 0.1 + 0.2 * e.w))); ctx.lineWidth = 0.8 + 1.8 * e.w; ctx.stroke();
			}
		};
		// Only the few connections that stand out from what group sizes predict, thin and calm, at the overview. Zoomed in there are no group lines at all;
		// hovering a topic draws just its own.
		if (!chp) drawRibbons(rib1, 1, (1 - smooth(1.15, 1.7, z)) * (dimOthers ? 0.25 : 1), null);
		if (!chp && !selected && hoverReg?.lvl === 2) drawRibbons(rib2, 2, 1, hoverReg);

		// 3. node links: only the hovered concept's own, or the selected concept's chain. The web of every link is never drawn.
		const buckets = new Map<string, L[]>();
		for (const l of drawLinks) {
			const A = l.a, B = l.b;
			if (!(vis(A) || vis(B))) continue;
			if (chp && (l.kind !== "pre" && l.kind !== "opens" || (l.kind === "opens" && l.depth > 2) || l.tr || rep(l.a) === rep(l.b) || !fset.has(l.a) || !fset.has(l.b) || (l.kind === "opens" && (lit!.needs.has(l.a.id) || lit!.needs.has(l.b.id))))) continue;
			const st = picking ? (l.kind === "pre" ? 3 : l.kind === "opens" ? 4 : 2) : 2; // 3 pre, 4 opens, 2 the hovered concept's own
			if (bgp) continue;
			const key = `${l.t}|${l.ev}|${Math.round(l.hard * 4)}|${st}|${l.cross ? 1 : 0}|${st >= 3 ? Math.min(l.depth, 4) : 0}`;
			(buckets.get(key) ?? buckets.set(key, []).get(key)!).push(l);
		}
		ctx.lineCap = "butt";
		for (const [key, list] of [...buckets].sort((x, y) => +x[0].split("|")[3]! - +y[0].split("|")[3]!)) {
			const [t, ev, hb, st, cross, extra] = key.split("|") as [MapLinkType, MapTrust, string, string, string, string];
			const hard = +hb / 4, S = +st, depthFade = 1 / (1 + 0.38 * (+extra - 1));
			let col: RGB = LINE[t], a: number, w: number, dash: number[] = [];
			const base = TRUST_A[ev] + 0.3 * hard;
			w = (0.9 + 0.8 * hard + (t === "needs" ? 0.5 : 0)) * (cross === "1" ? 1.25 : 1);
			if (ev === "suggested") dash = [5, 4]; else if (ev === "text") dash = [2, 4];
			if (S === 2) { a = Math.min(0.95, base + 0.28); w = w * 1.4 + 0.4; if (ev !== "held") a *= 0.8; }
			else { col = S === 3 ? PRE : OPENS; a = Math.max(0.35, 0.98 * depthFade); w = 2.9 * (0.55 + 0.45 * depthFade); dash = []; }
			ctx.setLineDash(dash);
			if (a > 0.12) { ctx.strokeStyle = `rgba(4,6,12,${Math.min(0.7, a * 0.8)})`; ctx.lineWidth = w + 2.4; ctx.beginPath(); for (const l of list) curve(l); ctx.stroke(); }
			ctx.strokeStyle = CSS(col, a); ctx.lineWidth = w; ctx.beginPath(); for (const l of list) curve(l); ctx.stroke();
			if (t === "needs") { ctx.setLineDash([]); for (const l of list) { const len = Math.hypot(sx(l.b.x) - sx(l.a.x), sy(l.b.y) - sy(l.a.y)); if (len > 28) arrow(l, 0.56, S >= 3 ? 6.5 : 4.2, CSS(col, Math.min(1, a + 0.15))); } }
		}
		ctx.setLineDash([]);
		if (hoverEdge) { const l = hoverEdge; ctx.strokeStyle = CSS(LINE[l.t], 1); ctx.lineWidth = 3.2; ctx.beginPath(); curve(l); ctx.stroke(); }

		// 4. concepts: a readable size at every zoom; unknown ones are open rings, known ones fill with colour and a small halo
		const vis2 = byCan.filter((n) => vis(n) && (bgp ? !(selected && fset.has(n)) : chp ? fset.has(n) && rep(n) === n : true));
		const starA = 0.5 + 0.5 * smooth(0.9, 2.2, z); // the dots stay quiet at the overview, where the groups and their lines are the point
		const flagged: N[] = [];
		for (const n of vis2) {
			let on = (!dimOthers || actSet!.has(n)) && inFocus(n) && (!hoverReg || hoverSet!.has((hoverReg.lvl === 1 ? n.r1 : n.r2)!)), ring: RGB | null = null, fade = 1;
			if (bgp) on = false;
			if (picking && lit) {
				const dn = lit.needsDepth.get(n.id), dop = lit.opensDepth.get(n.id);
				if (isSel(n)) { on = true; }
				else if (dn) { on = true; ring = PRE; fade = 1 / (1 + 0.38 * (dn - 1)); if (n.can < 0.3) flagged.push(n); }
				else if (dop && !(dop > 2 && fz > 0)) { on = true; ring = OPENS; fade = 1 / (1 + 0.38 * (dop - 1)); }
				else on = actSet!.has(n) && inFocus(n) && !(fz > 0.5);
			}
			// Retention: held but slipping reads shakier (weaker fill, dashed rim); "let it fade" stays as a small quiet dot.
			const shaky = n.rec !== undefined && n.rec < 0.75 && n.can >= 0.2 && !n.quiet, wob = shaky ? 0.45 + 0.55 * Math.max(0, n.rec!) / 0.75 : 1;
							drawNode(n, on, ring, fade, starA, shaky, wob, z);
		}
		ctx.globalAlpha = 1;
		if (chp && fmore && fz > 0.8) { ctx.font = ctxFont(13, 600); ctx.textAlign = "center"; ctx.textBaseline = "middle"; const tx = sx(fmore.x), ty = sy(fmore.y), t = "+" + fmore.n + " more it opens (listed on the right)", tw = ctx.measureText(t).width; ctx.fillStyle = "rgba(20,28,52,.85)"; ctx.beginPath(); ctx.roundRect(tx - tw / 2 - 10, ty - 12, tw + 20, 24, 12); ctx.fill(); ctx.fillStyle = "rgba(210,222,250,.95)"; ctx.fillText(t, tx, ty); }
		flaggedList = flagged;
		if (!bgp && hover && hover !== selected) { ctx.beginPath(); ctx.arc(sx(hover.x), sy(hover.y), nodeR(hover) + 4, 0, 6.2832); ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 1.4; ctx.stroke(); }

	}

	/** REDESIGN node: one colour per knowledge state (DS-4); a not-yet-studied concept is a hollow ring in its region's colour, never dimmed below half. */
	/** The selected concept, or the loop it belongs to (shown as one unit). */
	const isSel = (n: N) => !!selected && (n === selected || members(n).includes(selected));
	const unknown = (n: N) => n.state === "planned" || (n.state !== "shaky" && n.can < 0.2);
	function ringRGB(n: N): RGB { const h = n.r2?.hue ?? n.r1?.hue ?? 215; return h < 0 ? [176, 184, 204] : hsl(h, 58, 76); }
	function drawNode(n: N, on: boolean, ring: RGB | null, fade: number, starA: number, shaky: boolean, wob: number, z: number) {
		const unk = unknown(n), X = sx(n.x), Y = sy(n.y), qz = unk && pass === "all" && fz <= 0 && !ring ? smooth(1.0, 2.0, z) : 1, r = Math.max(nodeR(n) * (n.quiet ? 0.8 : 1), unk ? 5.2 : 4.6) * (unk ? 0.62 + 0.38 * qz : 1) * (pass !== "bg" && fz > 0 && fset.has(n) ? 1 + 0.3 * fz : 1);
		const col: RGB = unk ? ringRGB(n) : n.state === "shaky" ? KNOW.shaky : n.state === "solid" || n.can > 0.8 ? KNOW.solid : KNOW.learning;
		const outFocus = courseFocus && !n.courses.includes(courseFocus);
		const a = (on ? 1 : unk ? (outFocus ? 0.34 : 0.55) : outFocus ? 0.28 : 0.22) * (on && unk ? 0.4 + 0.6 * qz : 1) * starA * (ring ? Math.max(0.6, fade) : 1);
		if (!unk && on && !shaky && !n.quiet && n.state === "solid") { ctx.globalAlpha = a * 0.3; const gr = r * 2.3; ctx.drawImage(glow(), X - gr, Y - gr, gr * 2, gr * 2); }
		ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(X, Y, r, 0, 6.2832);
		if (unk) { ctx.fillStyle = "rgba(7,10,22,.9)"; ctx.fill(); ctx.fillStyle = CSS(col, 0.1); ctx.fill(); }
		else { ctx.fillStyle = CSS(col, (0.55 + 0.45 * Math.min(1, n.can + 0.2)) * wob); ctx.fill(); }
		ctx.lineWidth = isSel(n) ? 2.6 : unk ? 1.8 * (0.6 + 0.4 * qz) : 1.4;
		ctx.strokeStyle = isSel(n) ? "#fff" : unk ? CSS(col, 0.95) : n.state === "solid" ? "rgba(255,246,222,.9)" : CSS(col, 1);
		if ((n.state === "shaky" || shaky) && !isSel(n)) ctx.setLineDash([2.5, 2.5]);
		ctx.stroke(); ctx.setLineDash([]);
		if (ring) { ctx.beginPath(); ctx.arc(X, Y, r + 3.4, 0, 6.2832); ctx.lineWidth = 2; ctx.strokeStyle = CSS(ring, Math.max(0.6, fade)); ctx.setLineDash(unk && ring === PRE ? [3, 3] : []); ctx.stroke(); ctx.setLineDash([]); }
		if (pass === "chain" && groupOf.has(n)) { ctx.beginPath(); ctx.arc(X, Y, r + 5.5, 0, 6.2832); ctx.lineWidth = 1.4; ctx.strokeStyle = CSS(col, 0.7 * a); ctx.stroke(); }
		if (n.courses.length > 1 && z > 1.4 && !ring) { ctx.beginPath(); ctx.arc(X, Y, r + 3, 0, 6.2832); ctx.lineWidth = 0.9; ctx.strokeStyle = `rgba(235,240,255,${0.55 * a})`; ctx.stroke(); }
	}

	/** A loop's label: its members side by side, three at most. */
	const groupText = (n: N) => { const ms = members(n), shown = ms.slice(0, 3).map((m) => display(m.label)); return shown.join(" · ") + (ms.length > 3 ? ` · +${ms.length - 3}` : ""); };
	function drawLabels(dt: number, z: number, vis: (n: N) => boolean, flagged: N[]) {
		const cand: Cand[] = [];
		const lightA = () => (!active && !courseFocus ? 1 : active ? 0.16 : 0.5) * (1 - fz);
		/** Hovering a group keeps its own and its connected groups' names bright and quiets the rest. */
		const hl = (R: Region) => (hoverReg && R.lvl === hoverReg.lvl ? (hoverSet!.has(R) ? 1 : 0.55) : 1);
		/** Group names stay fully readable while the pointer rests on a dot; only a selected concept (focus) or a course filter quiets them. */
		const regA = () => (selected ? lightA() : courseFocus ? 0.5 : 1) * (1 - fz);
		for (const R of regions1) {
			const X = sx(R.x), Y = sy(R.y); if (X < -300 || X > W + 300 || Y < -80 || Y > H + 80) continue;
				{
					// A3.4: top-level names are the large, readable labels far out and stay as faint watermarks (country names behind city names) at mid zoom.
				const wm = smooth(1.15, 2.0, z), small = R.hue < 0, base = small ? 13.5 : 17 + 0.5 * Math.min(8, Math.sqrt(R.ms.length));
				const al = small ? (1 - smooth(1.6, 2.4, z)) * 0.85 : ((1 - wm) + wm * 0.16 * (1 - smooth(3.2, 4.6, z)));
				cand.push({ id: R.id, text: R.label, x: X, y: Y, px: small ? base : base * (1 + 0.3 * wm), w: small ? 500 : 600, region: 1, rgb: small ? [200, 208, 228] : [240, 243, 255], alpha: al * regA() * hl(R), pri: 9e5 + R.ms.length, spacing: small ? 0.1 : 0.25 });
				continue;
			}
		}
		for (const R of regions2) {
			const X = sx(R.x), Y = sy(R.y); if (X < -300 || X > W + 300 || Y < -80 || Y > H + 80 || R.ms.length < 3) continue;
			cand.push({ id: R.id, text: R.label, x: X, y: Y, px: 13.5 + 0.35 * Math.min(6, Math.sqrt(R.ms.length)), w: 500, region: 2, rgb: [214, 224, 248], alpha: smooth(1.3, 1.9, z) * (1 - smooth(3.6, 5.0, z)) * regA() * 0.95 * hl(R), pri: 8e5 + R.ms.length, spacing: 0.15 });
		}
		for (const n of nodes) {
			if (!vis(n)) continue;
			const X = sx(n.x), Y = sy(n.y); if (X < 0 || X > W || Y < 0 || Y > H) continue;
			const foc = fz > 0.5 && fset.size > 0, inChain = foc ? fset.has(n) : !!lit && (lit.needs.has(n.id) || lit.opens.has(n.id) || n === selected);
			const nbr = (!foc && !!actSet?.has(n)) || inChain;
			if (active && !nbr) continue;
			if (foc && rep(n) !== n) continue;
			if (courseFocus && !n.courses.includes(courseFocus)) continue;
			const thr = 2.1 + 1.8 * (1 - n.imp);
			let al = smooth(thr, thr + 0.25, z), pri = n.imp * 1000 + n.deg;
			if (nbr) { al = Math.max(al, smooth(1.2, 1.9, z), inChain ? 0.95 : 0); pri = 2e6 + (n === active ? 1e6 : 0) + (inChain && n.can < 0.3 ? 5e5 : 0) + n.deg; }
			if (al <= 0.01 || (al < 0.5 && !nbr)) continue; // A3.5: no faint concept labels
			const fx = foc && inChain ? fLabs.get(n) : undefined;
			if (fx) { cand.push({ id: n.id, text: fx.lines.join(" "), lines: fx.lines, lh: fx.lh, ...(fx.tag ? { tag: fx.tag } : {}), x: X, y: Y + FTOPOFF + fx.lh / 2, px: fx.px, w: fx.wt, rgb: [232, 237, 250], alpha: al, pri, node: n, must: true, fixed: true, bw: fx.w, bh: fx.h }); continue; }
			cand.push({ id: n.id, text: foc && groupOf.has(n) ? groupText(n) : display(n.label), ...(foc && groupOf.has(n) ? { tag: "learned together" } : {}), x: X, y: Y + nodeR(n) + 9 + (foc && inChain ? 5 : 0), px: foc && inChain ? (n === selected ? 15.5 : 14) : nbr ? 12.5 : 11.5, w: foc && inChain ? (n === selected ? 700 : 600) : n === active ? 700 : 500, rgb: [232, 237, 250], alpha: al, pri, node: n, ...(inChain ? { must: true } : {}) });
		}
		cand.sort((a, b) => b.pri - a.pri);
		const placed = reserved.map(([x0, y0, x1, y1]) => ({ x0: x0 - 8, y0: y0 - 8, x1: x1 + 8, y1: y1 + 8 }));
		const seen = new Set<string>();
		for (const c of cand) {
			if (c.alpha <= 0.01) continue;
			if (c.fixed) { placed.push({ x0: c.x - c.bw! / 2, y0: c.y - c.lh! / 2, x1: c.x + c.bw! / 2, y1: c.y - c.lh! / 2 + c.bh! }); seen.add(c.id); c.sub2 = ""; const st = labelState.get(c.id) ?? labelState.set(c.id, { a: 0, c }).get(c.id)!; st.c = c; continue; }
			const sub = c.sub ? (c.sub.length > 64 ? c.sub.slice(0, 62) + "…" : c.sub) : "";
			const w = Math.max(textW(c.text, c.px, c.w) + (c.spacing ? c.spacing * c.text.length : 0), sub ? textW(sub, 10.5, 400) : 0), h = c.px * 1.3 + (sub || c.tag ? 13 : 0);
			const mg = active && c.region ? 24 : 5; // A5.2: while a concept is selected a region name keeps 24 px from every lit label
			const clash = (x0: number, y0: number, w: number, h: number) => placed.some((p) => x0 < p.x1 + mg && x0 + w > p.x0 - mg && y0 < p.y1 + 2 && y0 + h > p.y0 - 2);
			let x0 = c.x - w / 2, y0 = c.y - c.px * 0.65, wd = w, ok = !clash(x0, y0, wd, h);
			if (!ok && c.region === 1 && !active) {
				// A cloud's name is moved aside, then shrunk, before it is ever dropped.
				const orig = { x: c.x, y: c.y, px: c.px };
				for (const sc of [1, 0.85, 0.72]) {
					const w2 = w * sc, h2 = h * sc;
					for (const [dx, dy] of [[0, 0], [0, -24], [0, 24], [0, -48], [0, 48], [w2 * 0.35, 0], [-w2 * 0.35, 0], [w2 * 0.35, -26], [-w2 * 0.35, 26], [0, -80], [0, 80]] as const) {
						const xx = orig.x + dx - w2 / 2, yy = orig.y + dy - orig.px * sc * 0.65;
						if (!clash(xx, yy, w2, h2)) { x0 = xx; y0 = yy; wd = w2; c.x = orig.x + dx; c.y = orig.y + dy; c.px = orig.px * sc; ok = true; break; }
					}
					if (ok) break;
				}
			}
			if (!ok && c.must) { const at = placeLabel(clash, x0, y0, wd, h, true); if (at) { c.x += at.x0 - x0; c.y += at.y0 - y0; x0 = at.x0; y0 = at.y0; ok = true; } }
				// A moved lit label keeps a thin leader line back to its node so it stays attributable.
				if (c.node && c.must && Math.hypot(c.x - sx(c.node.x), c.y - (sy(c.node.y) + nodeR(c.node) + 9)) > 16) c.lead = [sx(c.node.x), sy(c.node.y)]; else delete c.lead;
			if (!ok) continue;
			placed.push({ x0, y0, x1: x0 + wd, y1: y0 + (c.region === 1 ? c.px * 1.3 : h) }); seen.add(c.id); c.sub2 = sub;
			const st = labelState.get(c.id) ?? labelState.set(c.id, { a: 0, c }).get(c.id)!; st.c = c;
		}
		let animating = false;
		for (const [id, st] of labelState) {
			const want = seen.has(id) ? st.c.alpha : 0;
			st.a += (want - st.a) * (1 - Math.exp(-dt * 12));
			if (Math.abs(want - st.a) > 0.01) animating = true; else st.a = want;
			if (st.a < 0.012 && want === 0) { labelState.delete(id); continue; }
			const c = st.c;
			if (!seen.has(id)) { if (c.node) { c.x = sx(c.node.x); c.y = sy(c.node.y) + nodeR(c.node) + 9; } else { const R = regById.get(id); if (R) { c.x = sx(R.x); c.y = sy(R.y); } } }
			ctx.globalAlpha = Math.min(1, st.a);
			ctx.font = ctxFont(c.px, c.w); ctx.textAlign = "center"; ctx.textBaseline = "middle";
			if ("letterSpacing" in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = (c.spacing ?? 0) + "px";
			if (c.lead) { ctx.beginPath(); ctx.moveTo(c.lead[0], c.lead[1]); ctx.lineTo(c.x, c.y - c.px * 0.6); ctx.lineWidth = 1; ctx.strokeStyle = "rgba(232,237,250,.55)"; ctx.stroke(); }
				ctx.lineJoin = "round";
				// The chain view: a plate behind the label, so a line running behind it never cuts through the words.
				if (c.fixed && c.bw && c.bh && c.lines) {
					const pw = c.bw + 10, ph = c.bh + 4, top = c.y - c.lh! / 2 - 2;
					ctx.fillStyle = "rgba(8,12,24,.78)"; ctx.beginPath(); ctx.roundRect(c.x - pw / 2, top, pw, ph, 6); ctx.fill();
				}
				{
				// A3.4: a soft halo instead of the 7 px black outline.
				ctx.lineWidth = 3; ctx.strokeStyle = "rgba(5,7,13,.55)"; ctx.shadowColor = "rgba(5,7,13,.9)"; ctx.shadowBlur = c.region ? 12 : 8;
				const ls = c.lines ?? [c.text], lh = c.lh ?? 0;
				ls.forEach((t, i) => ctx.strokeText(t, c.x, c.y + i * lh)); ctx.shadowBlur = 0; ctx.shadowColor = "transparent";
				}
			ctx.fillStyle = CSS(c.rgb, 0.95); (c.lines ?? [c.text]).forEach((t, i) => ctx.fillText(t, c.x, c.y + i * (c.lh ?? 0)));
			if (c.tag) { const ty = c.lines ? c.y + (c.lines.length - 0.5) * c.lh! + 6.5 : c.y + 13; ctx.font = ctxFont(10, 600); ctx.strokeText(c.tag, c.x, ty); ctx.fillStyle = "rgba(170,182,215,1)"; ctx.fillText(c.tag, c.x, ty); }
			if (c.sub2) { ctx.font = ctxFont(10.5, 400); if ("letterSpacing" in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = "0px"; ctx.globalAlpha = Math.min(1, st.a) * smooth(5, 6.5, zoomLevel()); ctx.lineWidth = 3; ctx.strokeText(c.sub2, c.x, c.y + 15); ctx.fillStyle = "rgba(170,182,215,1)"; ctx.fillText(c.sub2, c.x, c.y + 15); }
		}
		if ("letterSpacing" in ctx) (ctx as unknown as { letterSpacing: string }).letterSpacing = "0px";
		ctx.globalAlpha = 1;
		if (animating) dirty = true;
	}

	let miniT: { s: number; ox: number; oy: number } | null = null, miniBase: HTMLCanvasElement | null = null, miniStale = true;
	const MW = 176, MH = 120;
	function drawMini() {
		mctx.setTransform(DPR, 0, 0, DPR, 0, 0); mctx.clearRect(0, 0, MW, MH);
		const pad = 10, s = Math.min((MW - 2 * pad) / (bb.x1 - bb.x0 + 160), (MH - 2 * pad) / (bb.y1 - bb.y0 + 160)), ox = MW / 2 - ((bb.x0 + bb.x1) / 2) * s, oy = MH / 2 - ((bb.y0 + bb.y1) / 2) * s;
		miniT = { s, ox, oy };
		// The region clouds and dots under the view box do not move with the camera: paint them once into a cache, and only redo it while the focus layout moves concepts.
		const still = fl.size === 0, base = still ? miniBase ??= mk() : null;
		if (!still) miniStale = true;
		if (base && (base.width !== MW * DPR || base.height !== MH * DPR)) { base.width = MW * DPR; base.height = MH * DPR; miniStale = true; }
		if (base && !miniStale) mctx.drawImage(base, 0, 0, MW, MH);
		else {
			const g = base ? base.getContext("2d")! : mctx;
			if (base) { g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, MW, MH); }
			// A10.6: the minimap carries the region clouds under the dots, in the same colours as the map.
			for (const n of nodes) { const h = n.r2?.hue ?? n.r1?.hue ?? 210; g.globalAlpha = 0.5; g.drawImage(blob(h), ox + n.x * s - 15, oy + n.y * s - 15, 30, 30); }
			g.globalAlpha = 1;
			for (const n of nodes) { g.fillStyle = unknown(n) ? CSS(ringRGB(n), 0.9) : CSS(n.state === "shaky" ? KNOW.shaky : n.state === "solid" ? KNOW.solid : KNOW.learning, 1); const q = unknown(n) ? 1.7 : 2.6; g.fillRect(ox + n.x * s - q / 2, oy + n.y * s - q / 2, q, q); }
			if (base) { miniStale = false; mctx.drawImage(base, 0, 0, MW, MH); }
		}
		mctx.strokeStyle = "rgba(255,255,255,.8)"; mctx.lineWidth = 1; mctx.strokeRect(ox + (-view.x / view.k) * s, oy + (-view.y / view.k) * s, (W / view.k) * s, (H / view.k) * s);
	}
	function miniGo(cx: number, cy: number) { if (!miniT) return; flyTo((cx - miniT.ox) / miniT.s, (cy - miniT.oy) / miniT.s, goal.k); }
	let crumbRegion: Region | null = null;
	function crumb(z: number) {
		const cx = (W / 2 - view.x) / view.k, cy = (H / 2 - view.y) / view.k;
		const near = (R: Region) => R.ms.reduce((m, n) => Math.min(m, (n.x - cx) ** 2 + (n.y - cy) ** 2), 1e18);
		let b1: Region | null = null, bd = 1e18; for (const R of regions1) { const d = near(R); if (d < bd) { bd = d; b1 = R; } }
		let b2: Region | null = null; bd = 1e18; if (b1) for (const R of b1.kids) { const d = near(R); if (d < bd) { bd = d; b2 = R; } }
		// A selected concept names its own topic, whatever the camera is looking at.
		if (selected) { b1 = selected.r1; b2 = selected.r2; z = Math.max(z, 1.4); }
		const parts = !b1 ? [] : z < 1.4 || !b2 ? [b1.label] : [b1.label, b2.label];
		const s = parts.join("\u0000");
		crumbRegion = !b1 ? null : z < 1.4 || !b2 ? b1 : b2;
		if (s !== lastCrumb) { lastCrumb = s; o.onCrumb?.(parts); }
	}

	// ---- input (the page forwards pointer events here, so the canvas itself carries no React state)
	let drag: { x: number; y: number; vx: number; vy: number; moved: boolean } | null = null;
	const api = {
		draw,
		resize(w: number, h: number) {
			// The container reports its size once when it is first watched: the same size changes nothing, so a concept the page
			// opened on keeps its camera.
			if (w === W && h === H && sized) return;
			sized = true; W = w; H = h; fieldKey = ""; cv.width = W * DPR; cv.height = H * DPR; o.mini.width = MW * DPR; o.mini.height = MH * DPR;
			const keep = selected; fit(true); if (keep && fset.size) layoutChain(rep(keep));
			if (keep) { focusOn(keep); api.jump(); }
		},
		pointerDown(x: number, y: number) { drag = { x, y, vx: view.x, vy: view.y, moved: false }; },
		pointerMove(x: number, y: number): "grabbing" | "pointer" | "grab" {
			mx = x; my = y;
			if (drag) {
				const dx = x - drag.x, dy = y - drag.y;
				if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
				if (drag.moved) { view.x = drag.vx + dx; view.y = drag.vy + dy; goal.anchor = null; goal.centre = null; goal.k = view.k; dirty = true; setHoverReg(null); o.onTip?.(null); return "grabbing"; }
			}
			const h = pick(x, y);
			if (h !== hover) { hover = h; setActive(); dirty = true; }
			const he = h ? null : pickEdge(x, y);
			if (he !== hoverEdge) { hoverEdge = he; dirty = true; }
			setHoverReg(h ? null : pickRegion(x, y));
			tip();
			return h || he || hoverReg ? "pointer" : "grab";
		},
		pointerUp(x: number, y: number) { if (drag && !drag.moved) { const n = pick(x, y); select(n && n !== selected ? n.id : null, false); if (selected) focusFit(); } drag = null; },
		pointerLeave() { hover = null; hoverEdge = null; setHoverReg(null); setActive(); o.onTip?.(null); dirty = true; },
		dblclick(x: number, y: number) { zoomAt(x, y, 2.4); },
		wheel(x: number, y: number, dx: number, dy: number, ctrl: boolean, shift: boolean) {
			if (shift || (Math.abs(dx) > Math.abs(dy) * 1.5 && !ctrl)) { view.x -= dx || dy; goal.anchor = null; goal.centre = null; goal.k = view.k; dirty = true; return; }
			zoomAt(x, y, Math.max(1 / 1.12, Math.min(1.12, Math.exp(-dy * (ctrl ? 0.012 : 0.0011)))));
		},
		key(k: string): boolean {
			const s = 90;
			if (k === "Escape") select(null);
			else if (k === "ArrowLeft") view.x += s; else if (k === "ArrowRight") view.x -= s; else if (k === "ArrowUp") view.y += s; else if (k === "ArrowDown") view.y -= s;
			else if (k === "+" || k === "=") zoomAt(W / 2, H / 2, 1.6); else if (k === "-") zoomAt(W / 2, H / 2, 1 / 1.6); else return false;
			if (k.startsWith("Arrow")) { goal.anchor = null; goal.centre = null; goal.k = view.k; }
			dirty = true; return true;
		},
		miniDown: miniGo, miniMove: miniGo,
		zoomBy(f: number) { zoomAt(pw() / 2, H / 2, f); },
		fit: () => fit(),
		/** REDESIGN (A5.1): the page tells the engine where its controls are, in canvas pixels [x0, y0, x1, y1]; labels never go there. */
		setReserved(r: [number, number, number, number][]) { reserved = r; dirty = true; },
		/** REDESIGN (A10.2): frame a set of concepts (a course) so choosing a filter shows it. */
		fitTo(ids: string[]) {
			const ms = ids.map((i) => byId.get(i)).filter((m): m is N => !!m); if (!ms.length) return;
			let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const m of ms) { x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y); }
			const w = pw(), k = Math.min((w - 160) / Math.max(x1 - x0, 1), (H - 260) / Math.max(y1 - y0, 1));
			flyTo((x0 + x1) / 2, (y0 + y1) / 2, Math.max(K0, Math.min(K0 * 4, k)), w / 2);
		},
		/** Zoom to the topic the breadcrumb names (the region nearest the view's centre). */
		fitCrumb() { if (crumbRegion) api.fitTo(crumbRegion.ms.map((m) => m.id)); },
		setFont(f: string) { fontFam = f; wcache.clear(); dirty = true; },
		redraw() { dirty = true; },
		getView: () => ({ ...view, gk: goal.k }),
		setView(v: { x: number; y: number; k: number }) { view.x = v.x; view.y = v.y; view.k = v.k; goal.k = v.k; goal.anchor = null; goal.centre = null; dirty = true; },
		select,
		setCourse(c: string | null) { courseFocus = c; dirty = true; },
		setDisplay(f: (s: string) => string) { display = f; dirty = true; },
		find(q: string): { id: string; label: string; via?: string }[] {
			if (!q.trim()) return [];
			return nodes.map((n) => ({ n, h: matchConceptNames(q, [n.label, display(n.label)], n.aliases) })).filter((x): x is { n: N; h: NameHit } => !!x.h)
				.sort((a, b) => Number(!!a.h.via) - Number(!!b.h.via) || a.h.at - b.h.at || b.n.deg - a.n.deg).slice(0, 8)
				.map(({ n, h }) => ({ id: n.id, label: display(n.label), ...(h.via ? { via: h.via } : {}) }));
		},
		setZ(zz: number, wx: number, wy: number) { goal.k = K0 * zz; goal.anchor = null; goal.centre = { x: wx, y: wy, sx: pw() / 2, sy: H / 2 }; dirty = true; },
		jump() { view.k = goal.k; if (goal.centre) { view.x = goal.centre.sx - goal.centre.x * view.k; view.y = goal.centre.sy - goal.centre.y * view.k; } dirty = true; },
		state: () => ({ selected: selected?.id ?? null, lit, zoom: zoomLevel(), view: { ...view }, frames: drawn, nodes: nodes.length, links: links.length, regions: [regions1.length, regions2.length], courseFocus }),
		/** Loops in the data, as lists of ids (each is drawn as one unit in focus). */
		loops: () => [...new Set(groupOf.values())].map((g) => g.map((m) => m.id)),
		/** The focus layout: where each concept lands (world units from the chosen one), column by column. */
		chainSlots: () => [...fl].map(([m, p]) => ({ id: m.id, unit: rep(m).id, x: p.x, y: p.y })),
		/** The focus layout as it will sit on screen once the camera has settled: node centres and label boxes in canvas pixels, the visible area, and the label scale. */
		chainBoxes() {
			const k = Math.max(KMIN(), Math.min(KMAX(), fk)), at = (wx: number, wy: number) => ({ x: fAnchor.sx + (wx - fcen.x) * k, y: fAnchor.sy + (wy - fcen.y) * k });
			const items = [...fLabs].map(([m, lab]) => {
				const p = at(fl.get(m)!.x, fl.get(m)!.y), top = p.y + FTOPOFF;
				return { id: m.id, node: { ...p, r: FNODE }, label: { x0: p.x - lab.w / 2, x1: p.x + lab.w / 2, y0: top, y1: top + lab.h }, px: lab.px, lines: lab.lines };
			});
			const pill = fPill ? { x0: fAnchor.sx + fPill.x0 - fOff.x, x1: fAnchor.sx + fPill.x1 - fOff.x, y0: fAnchor.sy + fPill.y0 - fOff.y, y1: fAnchor.sy + fPill.y1 - fOff.y } : null;
			return { items, pill, scale: fs, overflow: fOverflow, visible: { x0: FPAD, x1: W - panelW - FPAD, y0: FTOP, y1: H - FBOT } };
		},
		nodeAt: (id: string) => byId.get(id) ?? null,
		linkKinds: () => links.map((l) => ({ a: l.a.id, b: l.b.id, kind: l.kind, depth: l.depth })),
		destroy() { dead = true; },
		/** Where every concept sits and where the camera is, for the next engine on a reload (EngineOpts.prev). */
		snapshot(): EngineSnapshot { return { pos: new Map(nodes.map((n) => [n.id, [n.hx, n.hy] as [number, number]])), view: { ...view }, zoom: zoomLevel() }; },
	};
	function frame(t: number, last: number) {
		if (dead) return;
		const dt = Math.min(0.05, (t - last) / 1000);
		if (stepView(dt)) dirty = true;
		if (dirty) { dirty = false; draw(dt); }
		o.raf!((tt) => frame(tt, t));
	}
	api.resize(W, H);
	// A reload keeps the learner's camera (the fitted zoom K0 is recomputed for the new bounds; the view itself stays).
	if (o.prev) { view.x = o.prev.view.x; view.y = o.prev.view.y; view.k = o.prev.view.k; goal.k = view.k; goal.anchor = null; goal.centre = null; dirty = true; }
	setActive();
	if (o.raf) o.raf((t) => frame(t, t));
	return api;
}
export type MapEngine = ReturnType<typeof createMapEngine>;
