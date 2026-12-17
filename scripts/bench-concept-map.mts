// Times the concept map's draw() at the real data size (1375 nodes, 80 groups, 4699 links) against a counting mock 2D context.
//   node node_modules/tsx/dist/cli.mjs scripts/bench-concept-map.mts
import { createMapEngine } from "../components/concept-map-engine.ts";

let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const N = 1375, THEMES = 8, TOPICS = 72, LINKS = 4699, UNSORTED = 0.5;
const groups = [
	...Array.from({ length: THEMES }, (_, i) => ({ id: `t${i}`, l: `Theme ${i}`, s: "", lv: "theme" as const, p: null, size: 0 })),
	...Array.from({ length: TOPICS }, (_, i) => ({ id: `p${i}`, l: `Topic ${i}`, s: "", lv: "topic" as const, p: `t${i % THEMES}`, size: 0 })),
	{ id: "theme:unsorted", l: "Not sorted yet", s: "", lv: "theme" as const, p: null, size: 0 },
];
const centres = Array.from({ length: TOPICS }, () => [rnd() * 10, rnd() * 10]);
const states = ["planned", "learning", "solid", "shaky"] as const;
const nodes = Array.from({ length: N }, (_, i) => {
	const sorted = rnd() > UNSORTED, tp = Math.floor(rnd() * TOPICS), c = centres[tp]!;
	return { id: `n${i}`, label: `Concept number ${i}`, summary: "", p: sorted ? `p${tp}` : "theme:unsorted", a: [], c: ["c1"], state: states[Math.floor(rnd() * 4)]!, can: rnd(), u: (sorted ? [c[0]! + (rnd() - 0.5) * 1.2, c[1]! + (rnd() - 0.5) * 1.2] : null) as [number, number] | null };
});
const types = ["needs", "needs", "needs", "related", "part", "contrast", "overlaps"] as const, evs = ["held", "suggested", "text"] as const;
const seen = new Set<string>(), links: { a: string; b: string; t: string; h: string; ev: string; s: number }[] = [];
while (links.length < LINKS) {
	const a = Math.floor(rnd() * N), b = rnd() < 0.7 ? Math.max(0, Math.min(N - 1, a + Math.floor((rnd() - 0.5) * 60))) : Math.floor(rnd() * N), k = `${a}|${b}`;
	if (a === b || seen.has(k)) continue; seen.add(k);
	links.push({ a: `n${a}`, b: `n${b}`, t: types[Math.floor(rnd() * types.length)]!, h: "", ev: evs[Math.floor(rnd() * 3)]!, s: rnd() });
}

const counts: Record<string, number> = {};
function ctx() {
	const grad = { addColorStop() {} };
	const o: Record<string, unknown> = { canvas: null };
	for (const m of ["setTransform", "fillRect", "strokeRect", "clearRect", "beginPath", "moveTo", "lineTo", "quadraticCurveTo", "closePath", "arc", "fill", "stroke", "drawImage", "fillText", "strokeText", "setLineDash", "roundRect", "save", "restore", "translate", "scale"]) o[m] = () => { counts[m] = (counts[m] ?? 0) + 1; };
	o.createLinearGradient = () => { counts.gradient = (counts.gradient ?? 0) + 1; return grad; };
	o.createRadialGradient = () => { counts.gradient = (counts.gradient ?? 0) + 1; return grad; };
	o.measureText = () => ({ width: 60 });
	return o;
}
const canvas = () => { const c = ctx(); return { width: 0, height: 0, style: {}, getContext: () => c } as never as HTMLCanvasElement; };
const e = createMapEngine({ data: { nodes, groups, links, courses: { c1: "C1" } } as never, canvas: canvas(), mini: canvas(), width: 1400, height: 800, dpr: 1, makeCanvas: canvas });
console.log("engine", JSON.stringify({ nodes: e.state().nodes, links: e.state().links, regions: e.state().regions }));

function time(label: string, prep: () => void) {
	prep();
	for (let i = 0; i < 5; i++) e.draw(0.016);
	for (const k of Object.keys(counts)) delete counts[k];
	const R = 40, t0 = process.hrtime.bigint();
	for (let i = 0; i < R; i++) e.draw(0.016);
	const ms = Number(process.hrtime.bigint() - t0) / 1e6 / R;
	const per = (k: string) => Math.round((counts[k] ?? 0) / R);
	console.log(`${label.padEnd(34)} ${ms.toFixed(2).padStart(7)} ms/frame   ops/frame: stroke ${per("stroke")}, fill ${per("fill")}, curves ${per("quadraticCurveTo")}, drawImage ${per("drawImage")}, gradients ${per("gradient")}, text ${per("fillText") + per("strokeText")}`);
}
const set = (z: number) => () => { e.select(null); e.pointerLeave(); e.setZ(z, 0, 0); e.jump(); };
e.fit(); e.jump();
time("fitted view (z=1)", () => { e.select(null); e.pointerLeave(); e.fit(); e.jump(); });
time("zoom 2", set(2));
time("zoom 3.5", set(3.5));
time("zoom 6", set(6));
time("zoom 3.5 + node hover", () => { set(3.5)(); const n = e.nodeAt("n5")!; e.pointerMove(0, 0); const st = e.state().view; e.pointerMove(st.x + n.x * st.k, st.y + n.y * st.k); });
time("fitted view, still (repeat)", () => { e.select(null); e.pointerLeave(); e.fit(); e.jump(); });
