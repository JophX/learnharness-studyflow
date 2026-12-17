import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prerequisiteCycle, prerequisiteLoops, stronglyConnected } from "../src/core/concept-cycles.ts";
import { addLink, storedLinks } from "../src/store/concepts.ts";

const p = (a: string, b: string) => ({ a, b });

describe("stronglyConnected", () => {
	it("groups a loop and leaves the rest alone", () => {
		const g: Record<string, string[]> = { a: ["b"], b: ["c"], c: ["a", "d"], d: [] };
		const comps = stronglyConnected(Object.keys(g), (x) => g[x]!).map((c) => [...c].sort());
		assert.deepEqual(comps.filter((c) => c.length > 1), [["a", "b", "c"]]);
		assert.equal(comps.length, 2);
	});
	it("handles a long chain without overflowing the stack", () => {
		const ids = Array.from({ length: 50000 }, (_, i) => i);
		assert.equal(stronglyConnected(ids, (i) => (i + 1 < ids.length ? [i + 1] : [])).length, ids.length);
	});
});

describe("prerequisiteLoops and prerequisiteCycle", () => {
	it("finds loops in a list of prerequisite pairs", () => {
		assert.deepEqual(prerequisiteLoops([p("a", "b"), p("b", "a"), p("b", "c")]).map((c) => [...c].sort()), [["a", "b"]]);
		assert.deepEqual(prerequisiteLoops([p("a", "b"), p("b", "c")]), []);
	});
	it("reports the loop a new link would close, and null otherwise", () => {
		const have = [p("a", "b"), p("b", "c")];
		assert.deepEqual(prerequisiteCycle(have, "c", "a"), ["a", "b", "c"]);
		assert.equal(prerequisiteCycle(have, "a", "c"), null);
		assert.deepEqual(prerequisiteCycle([], "x", "x"), ["x"]);
	});
});

describe("addLink", () => {
	it("stores a prerequisite that closes a loop but reports it", () => {
		const warn = console.warn; console.warn = () => {};
		try {
			const tag = `cyc${Date.now()}`, [a, b, c] = [`${tag} alpha`, `${tag} beta`, `${tag} gamma`];
			assert.equal(addLink(a, b, "test", "prerequisite"), null);
			assert.equal(addLink(b, c, "test", "prerequisite"), null);
			const loop = addLink(c, a, "test", "prerequisite");
			assert.ok(loop && loop.length === 3, "the loop is reported");
			assert.equal(addLink(a, c, "test", "related"), null, "other link types are never loops");
			assert.ok(storedLinks().some((l) => l.a.includes(tag) && l.b.includes("alpha")), "the link is still stored");
		} finally { console.warn = warn; }
	});
});
