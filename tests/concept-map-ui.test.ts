import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { chainLists } from "../components/concept-chain.ts";
import { createMapEngine } from "../components/concept-map-engine.ts";
import { hintFor, searchCloses, toolbarClass } from "../components/concept-map.tsx";
import { lightUp, mapLinks } from "../src/core/concept-map.ts";
import { assembleMap } from "../src/server/concept-map.ts";

const c = (name: string, state: string, links: { other: string; role?: string }[] = []) => ({ name, summary: name, state, links, folders: ["f"] }) as never;
// base -> a -> b -> c -> a (a loop of three) and c -> top. One link per pair, so a loop needs three.
const concepts = [
	c("base", "solid"), c("a", "learning", [{ other: "base", role: "needs" }, { other: "c", role: "needs" }]),
	c("b", "planned", [{ other: "a", role: "needs" }]), c("c", "planned", [{ other: "b", role: "needs" }]), c("top", "planned", [{ other: "c", role: "needs" }]),
];
const pts = { base: [0, 0], a: [1, 0], b: [2, 0], c: [3, 0], top: [4, 0] } as never;
const data = () => assembleMap(concepts, null, pts, { f: "F" }, { R: new Map(), fade: new Set() });
function fakeCanvas() {
	const t = new Proxy({} as Record<string, unknown>, {
		get: (o, k: string) => (k in o ? o[k] : k === "measureText" ? () => ({ width: 10 }) : k === "createLinearGradient" || k === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => {}),
		set: (o, k: string, v) => { o[k] = v; return true; },
	});
	return { width: 0, height: 0, style: {}, getContext: () => t } as never as HTMLCanvasElement;
}
const engine = () => createMapEngine({ data: data(), canvas: fakeCanvas(), mini: fakeCanvas(), width: 900, height: 600, dpr: 1, makeCanvas: fakeCanvas });

describe("knowledge colours", () => {
	it("the canvas uses the --know-* tokens from globals.css", () => {
		const css = fs.readFileSync("app/globals.css", "utf8"), src = fs.readFileSync("components/concept-map-engine.ts", "utf8");
		const hex = (n: string) => css.match(new RegExp(`--know-${n}: #([0-9a-f]{6})`, "i"))![1]!;
		const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(", ");
		for (const n of ["none", "learning", "solid", "shaky"]) assert.ok(src.includes(`${n}: [${rgb(hex(n))}]`), `${n} matches the token`);
	});
});

describe("map chrome helpers", () => {
	it("hint gets richer only as the user zooms or picks a concept", () => {
		assert.equal(hintFor(1, false).head, "Big picture"); assert.equal(hintFor(2, false).head, "More detail");
		assert.equal(hintFor(4, false).head, "Full detail"); assert.equal(hintFor(1, true).head, "Focus");
	});
	it("search closes on Escape, outside clicks and picks; toolbar yields to the panel", () => {
		assert.equal(searchCloses({ type: "key", key: "Escape" }), true); assert.equal(searchCloses({ type: "key", key: "a" }), false);
		assert.equal(searchCloses({ type: "outside", inside: true }), false); assert.equal(searchCloses({ type: "pick" }), true);
		assert.ok(toolbarClass(true).includes("lg:pr-[23rem]") && !toolbarClass(false).includes("lg:pr-"));
	});
});

describe("chain lists", () => {
	it("lists each concept once, direct before further, studied first, and names the loop", () => {
		const lit = lightUp(mapLinks(concepts as never), "top");
		const st = (id: string) => ({ base: "solid", a: "learning", b: "planned", c: "planned", top: "planned" })[id];
		const r = chainLists(lit, "top", st, [["a", "b", "c"]]);
		const all = [...r.needs.direct, ...r.needs.further, ...r.opens.direct, ...r.opens.further];
		assert.equal(new Set(all).size, all.length, "no concept twice");
		const rb = chainLists(lightUp(mapLinks(concepts as never), "b"), "b", st, [["a", "b", "c"]]);
		assert.deepEqual(rb.loop.sort(), ["a", "c"]);
		assert.ok(!rb.needs.direct.includes("a") && !rb.needs.further.includes("a") && !rb.opens.direct.includes("a") && !rb.opens.direct.includes("c"), "its loop partner is not listed as a prerequisite");
	});
});

describe("focus layout with a loop", () => {
	it("condenses a loop into one unit and keeps columns running forward", () => {
		const e = engine();
		assert.deepEqual(e.loops().map((g) => [...g].sort()), [["a", "b", "c"]]);
		e.select("top"); e.draw();
		const slots = e.chainSlots(), by = new Map(slots.map((s) => [s.id, s]));
		assert.equal(by.get("a")!.unit, by.get("b")!.unit); assert.equal(by.get("a")!.unit, by.get("c")!.unit, "the loop is one unit");
		assert.deepEqual([by.get("a")!.x, by.get("a")!.y], [by.get("c")!.x, by.get("c")!.y], "one slot for the loop");
		assert.ok(by.get("base")!.x < by.get("a")!.x && by.get("c")!.x < by.get("top")!.x, "base, the loop, then top, left to right");
	});
	it("a chosen loop member shows its partner as part of the same unit", () => {
		const e = engine();
		e.select("a"); e.draw();
		const by = new Map(e.chainSlots().map((s) => [s.id, s]));
		assert.ok(by.has("b") && by.get("b")!.unit === by.get("a")!.unit);
		assert.ok(by.get("base")!.x < by.get("a")!.x && by.get("top")!.x > by.get("a")!.x);
	});
});
