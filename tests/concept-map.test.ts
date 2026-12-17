import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyLayout, layoutConcepts, lightUp, mapLinks, trustOf, vecSig } from "../src/core/concept-map.ts";
import type { ConceptMapData, MapNode } from "../src/core/concept-map.ts";
import { assembleMap } from "../src/server/concept-map.ts";
import { createMapEngine } from "../components/concept-map-engine.ts";

const vec = (i: number) => Array.from({ length: 16 }, (_, k) => Math.sin(i * 1.3 + k) + (i % 3));
const vectors = (n: number) => new Map(Array.from({ length: n }, (_, i) => [`c${i}`, vec(i)] as const));
const fit = (fits: { n: number }) => (v: number[][]) => { fits.n++; return v.map((_, i) => [Math.cos(i), Math.sin(i)]); };

describe("layoutConcepts", () => {
	it("fits once, then reuses every cached position and places only the new concept", async () => {
		const fits = { n: 0 };
		const first = await layoutConcepts(vectors(20), null, fit(fits));
		assert.equal(first.fitted, true); assert.equal(fits.n, 1);
		const second = await layoutConcepts(vectors(21), first.cache, fit(fits));
		assert.equal(fits.n, 1, "no refit");
		assert.equal(second.fitted, false);
		assert.deepEqual(second.placed, ["c20"]);
		assert.equal(second.reused, 20);
		for (let i = 0; i < 20; i++) assert.deepEqual(second.pts[`c${i}`], first.pts[`c${i}`]);
		const again = await layoutConcepts(vectors(21), second.cache, fit(fits));
		assert.deepEqual(again.placed, []);
		assert.deepEqual(again.pts["c20"], second.pts["c20"], "a new concept lands in the same place every time");
	});
	it("places a changed embedding again and leaves the rest", async () => {
		const fits = { n: 0 };
		const first = await layoutConcepts(vectors(20), null, fit(fits));
		const v = vectors(20); v.set("c3", vec(99));
		assert.notEqual(vecSig(v.get("c3")!), first.cache.sig["c3"]);
		const next = await layoutConcepts(v, first.cache, fit(fits));
		assert.deepEqual(next.placed, ["c3"]);
	});
	it("starts empty without fitting too few concepts", async () => {
		const r = await layoutConcepts(vectors(3), emptyLayout(), () => { throw new Error("no fit"); });
		assert.equal(r.fitted, false);
		assert.equal(Object.keys(r.pts).length, 3);
	});
});

const c = (name: string, state: MapNode["state"], links: { other: string; role?: string; evidence?: string; source?: string }[] = []) => ({ name, summary: name, state, links, folders: ["f"] }) as never;
const concepts = [
	c("limits", "planned"), c("derivative", "planned", [{ other: "limits", role: "needs" }]),
	c("chain rule", "shaky", [{ other: "derivative", role: "needs" }]), c("gradient", "solid", [{ other: "chain rule", role: "needs" }]),
	c("noise", "solid", [{ other: "limits", role: "related", evidence: "statistical" }]),
];

describe("links and light", () => {
	it("directs needs from prerequisite to dependant and weights by trust", () => {
		const links = mapLinks(concepts);
		assert.ok(links.some((l) => l.t === "needs" && l.a === "limits" && l.b === "derivative"));
		assert.equal(links.find((l) => l.a === "limits" && l.b === "noise" || l.a === "noise" && l.b === "limits")?.ev, "text");
		assert.equal(trustOf({ evidence: "suggested" }, "solid", "shaky"), "suggested");
		assert.equal(trustOf({ evidence: "suggested" }, "solid", "solid"), "held");
	});
	it("selecting lights the whole chain it needs, with depths, and what it opens", () => {
		const lit = lightUp(mapLinks(concepts), "chain rule");
		assert.deepEqual([...lit.needs].sort(), ["derivative", "limits"]);
		assert.equal(lit.needsDepth.get("derivative"), 1); assert.equal(lit.needsDepth.get("limits"), 2);
		assert.deepEqual([...lit.opens], ["gradient"]);
	});
});

const fixture = (): ConceptMapData => assembleMap(concepts, null, { limits: [0, 0], derivative: [1, 0.2], "chain rule": [2, 0.1], gradient: [3, 0.3], noise: [0, 2] }, { f: "Calculus" }, { R: new Map([["gradient", 0.4]]), fade: new Set(["noise"]) });

describe("map data", () => {
	it("carries retention: fading recall and a quiet let-it-fade node, none removed", () => {
		const d = fixture();
		assert.equal(d.nodes.length, 5);
		assert.equal(d.nodes.find((n) => n.id === "gradient")?.r, 0.4);
		assert.equal(d.nodes.find((n) => n.id === "noise")?.quiet, true);
	});
});

function fakeCtx() {
	const calls: string[] = [];
	const t = new Proxy({} as Record<string, unknown>, {
		get: (o, k: string) => (k in o ? o[k] : k === "measureText" ? () => ({ width: 10 }) : k === "createLinearGradient" || k === "createRadialGradient" ? () => ({ addColorStop() {} }) : (...a: unknown[]) => { calls.push(k); void a; }),
		set: (o, k: string, v) => { o[k] = v; return true; },
	});
	return { ctx: t, calls };
}
const fakeCanvas = () => { const f = fakeCtx(); return { width: 0, height: 0, style: {}, getContext: () => f.ctx, calls: f.calls } as never as HTMLCanvasElement & { calls: string[] }; };

describe("engine", () => {
	it("draws the fixture and selecting a concept lights its prerequisite chain", () => {
		let sel: string | null = null;
		const canvas = fakeCanvas(), e = createMapEngine({ data: fixture(), canvas, mini: fakeCanvas(), width: 900, height: 600, dpr: 1, makeCanvas: fakeCanvas, onSelect: (id) => { sel = id; } });
		e.draw();
		assert.ok(canvas.calls.includes("arc"), "concepts are drawn");
		assert.equal(e.state().nodes, 5);
		e.select("chain rule");
		e.draw();
		assert.equal(sel, "chain rule");
		const kinds = e.linkKinds();
		assert.equal(kinds.find((l) => l.a === "limits" && l.b === "derivative")?.kind, "pre");
		assert.equal(kinds.find((l) => l.a === "derivative" && l.b === "chain rule")?.kind, "pre");
		assert.equal(kinds.find((l) => l.a === "chain rule" && l.b === "gradient")?.kind, "opens");
		assert.equal(e.state().lit?.needs.has("limits"), true);
		e.select(null);
		assert.equal(e.state().lit, null);
	});
	it("never draws node-to-node links in the overview; a hovered or selected concept draws its own", () => {
		const canvas = fakeCanvas(), e = createMapEngine({ data: fixture(), canvas, mini: fakeCanvas(), width: 900, height: 600, dpr: 1, makeCanvas: fakeCanvas });
		const curves = () => { canvas.calls.length = 0; e.draw(); return canvas.calls.filter((c) => c === "quadraticCurveTo").length; };
		for (const z of [1, 2, 4, 8]) { e.setZ(z, 1.5, 0.1); e.jump(); assert.equal(curves(), 0, `no links at zoom ${z}`); }
		e.setZ(1, 1.5, 0.1); e.jump(); e.select("chain rule"); e.draw();
		assert.ok(curves() > 0, "the selected concept's own links draw");
	});
	it("opening on a concept centres it at a mid zoom, and the container's first size report does not undo it", () => {
		// The chain sits in one corner of a larger map, as it does in a real course.
		const more = [...concepts, c("far one", "planned"), c("far two", "planned", [{ other: "far one", role: "related" }])];
		const data = assembleMap(more, null, { limits: [0, 0], derivative: [1, 0.2], "chain rule": [2, 0.1], gradient: [3, 0.3], noise: [0, 2], "far one": [40, 30], "far two": [41, 30] }, { f: "Calculus" }, { R: new Map(), fade: new Set() });
		const e = createMapEngine({ data, canvas: fakeCanvas(), mini: fakeCanvas(), width: 900, height: 600, dpr: 1, panelWidth: 300, makeCanvas: fakeCanvas });
		e.select("chain rule", true); e.jump();
		e.resize(900, 600); // a ResizeObserver reports the size it was created with
		e.jump(); e.draw();
		const st = e.state(), n = e.nodeAt("chain rule")!, others = ["limits", "derivative", "gradient"].map((id) => e.nodeAt(id)!);
		assert.ok(st.zoom >= 1.39 && st.zoom <= 7.01, `mid zoom, got ${st.zoom}`);
		const at = (m: { x: number; y: number }): [number, number] => [st.view.x + m.x * st.view.k, st.view.y + m.y * st.view.k];
		for (const m of [n, ...others]) { const [x, y] = at(m); assert.ok(x > 0 && x < 600 && y > 0 && y < 600, `${m.label ?? ""} on screen at ${x},${y}`); }
		// A real resize while a concept is open keeps it in view.
		e.resize(1000, 700); e.jump();
		const [x, y] = [e.state().view.x + n.x * e.state().view.k, e.state().view.y + n.y * e.state().view.k];
		assert.ok(x > 0 && x < 700 && y > 0 && y < 700);
	});
});

describe("a reload keeps the layout and the camera (12 Nov: the map lagged because every server event rebuilt it)", () => {
	it("a second engine given the first one's snapshot puts every concept where it was and keeps the view", () => {
		const opts = { canvas: fakeCanvas(), mini: fakeCanvas(), width: 900, height: 600, dpr: 1, makeCanvas: fakeCanvas };
		const a = createMapEngine({ ...opts, data: fixture() });
		a.zoomBy(2.5);
		for (let i = 0; i < 60; i++) a.draw(i * 16);
		const snap = a.snapshot();
		a.destroy();
		const b = createMapEngine({ ...opts, canvas: fakeCanvas(), mini: fakeCanvas(), data: fixture(), prev: snap });
		const again = b.snapshot();
		for (const [id, p] of snap.pos) assert.deepEqual(again.pos.get(id), p, `${id} moved on reload`);
		assert.deepEqual(again.view, snap.view, "the camera jumped on reload");
	});
});
