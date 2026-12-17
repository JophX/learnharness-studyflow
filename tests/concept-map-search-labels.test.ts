import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toolbarClass } from "../components/concept-map.tsx";
import { isNodeVisible } from "../components/graph-view.tsx";
import { matchConceptNames } from "../src/core/concept-search.ts";
import { placeLabel, type Box, type Clash } from "../src/core/label-place.ts";
import { assembleMap } from "../src/server/concept-map.ts";

describe("concept search matches aliases (item 9)", () => {
	it("an alias finds the concept and says which name matched", () => {
		assert.deepEqual(matchConceptNames("TLB", ["translation lookaside buffer"], ["TLB"]), { at: 0, via: "TLB" });
	});
	it("a name match wins over an alias match and carries no via", () => {
		assert.deepEqual(matchConceptNames("buffer", ["translation lookaside buffer"], ["buffer cache"]), { at: 22 });
		assert.equal(matchConceptNames("nothing", ["cache"], ["TLB"]), null);
	});
	it("the map carries each concept's aliases", () => {
		const c = { name: "translation lookaside buffer", aliases: ["TLB"], state: "planned", folders: [], links: [] } as never;
		const d = assembleMap([c], null, {}, {});
		assert.deepEqual(d.nodes[0]!.al, ["TLB"]);
	});
	it("the graph-view search filter also matches aliases", () => {
		const n = { name: "translation lookaside buffer", statement: "caches page table entries", aliases: ["TLB"] };
		assert.equal(isNodeVisible(n, "tlb"), true);
		assert.equal(isNodeVisible(n, "zzz"), false);
	});
});

describe("search results stay clear of the open panel (item 10)", () => {
	it("the toolbar reserves the panel's width (23rem) only while the panel is open", () => {
		assert.match(toolbarClass(true), /lg:pr-\[23rem\]/);
		assert.doesNotMatch(toolbarClass(false), /pr-\[/);
	});
});

describe("lit-chain labels in a dense cluster stay readable (item 11)", () => {
	it("six lit labels wanting the same spot all end up disjoint", () => {
		const placed: Box[] = [];
		const clash: Clash = (x0, y0, w, h) => placed.some((p) => x0 < p.x1 + 5 && x0 + w > p.x0 - 5 && y0 < p.y1 + 2 && y0 + h > p.y0 - 2);
		const sizes = [[110, 16], [70, 16], [100, 16], [140, 16], [60, 29], [90, 16]] as const;
		for (const [w, h] of sizes) {
			const at = placeLabel(clash, 300, 200, w, h, true)!;
			assert.ok(!clash(at.x0, at.y0, w, h), "label overlaps another");
			placed.push({ x0: at.x0, y0: at.y0, x1: at.x0 + w, y1: at.y0 + h });
		}
	});
});

describe("search results close on pick, Escape and outside click (item 17)", () => {
	it("closes for each, stays open for typing and inside clicks", async () => {
		const { searchCloses } = await import("../components/concept-map.tsx");
		assert.equal(searchCloses({ type: "pick" }), true);
		assert.equal(searchCloses({ type: "key", key: "Escape" }), true);
		assert.equal(searchCloses({ type: "outside", inside: false }), true);
		assert.equal(searchCloses({ type: "key", key: "a" }), false);
		assert.equal(searchCloses({ type: "outside", inside: true }), false);
	});
});

describe("search concept chips match aliases (item 16)", () => {
	it("TLB: the alias concept first, the partial name hit after", async () => {
		const { findExactConcept, relatedConcepts } = await import("../src/server/library-search.ts");
		const all = [{ name: "tlb reach", aliases: [], docs: [1, 2, 3] }, { name: "translation lookaside buffer", aliases: ["TLB"], docs: [1] }];
		const exact = findExactConcept(all, "tlb", "tlb");
		assert.equal(exact?.name, "translation lookaside buffer");
		assert.deepEqual(relatedConcepts(all, exact, ["tlb"]).map((c) => c.name), ["tlb reach"]);
	});
});
