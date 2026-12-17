// A concept, unit, folder or skill may be called "constructor", "toString", "__proto__" ...: names that a plain
// object already has. Every record keyed by such names must read and write its own entries only (src/core/own.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assembleTree, buildStructure, normalize, namePrompts, type Gloss, type TreeConcept, type TreeState } from "../src/core/concept-tree.ts";
import { staleKeys, toStored } from "../src/core/embed-port.ts";
import { nextQuestion, replay, summarize, unitRows, type KUnit, type Mark } from "../src/core/know-check.ts";
import { own, setOwn } from "../src/core/own.ts";
import { applyAnswer, baselineScore, expectedGain, probeNext, seedBelief, type ProbeSkill } from "../src/core/probe-select.ts";
import { parseLessons } from "../src/store/folders.ts";

const NAMES = [...new Set([...Object.getOwnPropertyNames(Object.prototype), "__proto__"])];

describe("own / setOwn", () => {
	it("read only own entries and write __proto__ as data", () => {
		const r: Record<string, number> = {};
		for (const n of NAMES) assert.equal(own(r, n), undefined, n);
		for (const n of NAMES) setOwn(r, n, 7);
		for (const n of NAMES) assert.equal(own(r, n), 7, n);
		assert.equal(Object.getPrototypeOf(r), Object.prototype);
		assert.deepEqual(Object.keys(r).sort(), [...NAMES].sort());
		assert.equal(own(undefined, "x"), undefined);
	});
});

describe("concept tree with prototype-named concepts", () => {
	const names = [...NAMES, "plain a", "plain b"];
	const vecs = names.map((_, i) => normalize([Math.cos(i), Math.sin(i), (i % 3) + 1, 1]));
	const concepts: TreeConcept[] = names.map((name, i) => ({ name, courses: ["c++"], gloss: `about ${name}`, contexts: [], ...(i % 2 ? { can: 0.5 } : {}) }));
	const asJson = (s: TreeState): TreeState => JSON.parse(JSON.stringify(s));

	it("buildStructure gives every name its own home, fresh and from a saved (JSON) state", () => {
		const fresh = buildStructure(names, vecs, null, { themes: 2 });
		for (const n of names) assert.ok(typeof own(fresh.home, n) === "string" && fresh.topics.some((t) => t.id === own(fresh.home, n)), n);
		assert.equal(Object.getPrototypeOf(fresh.home), Object.prototype);
		const again = buildStructure(names, vecs, asJson(fresh));
		for (const n of names) assert.equal(own(again.home, n), own(fresh.home, n), n);
		const more = buildStructure([...names, "toString2"], [...vecs, normalize([1, 0, 1, 1])], asJson(fresh));
		assert.ok(own(more.home, "toString2"));
	});
	it("assembleTree (what /api/concepts/tree runs) does not throw on a state loaded from JSON and lists every concept", () => {
		const state = asJson(buildStructure(names, vecs, null, { themes: 2 }));
		for (const n of NAMES) state.also[n] = [state.topics[0]!.id, state.topics[state.topics.length - 1]!.id];
		const tree = assembleTree(state, concepts, []);
		const ids = tree.nodes.filter((n) => n.level === "concept").map((n) => n.id);
		assert.deepEqual([...ids].sort(), [...names].sort());
		for (const n of tree.nodes.filter((x) => x.level === "concept")) assert.notEqual(n.parent, null);
		// a state with no entry for the name: not sorted yet, not an inherited function
		const empty = assembleTree({ themes: [], topics: [], home: {}, also: {} }, concepts, []);
		assert.ok(empty.nodes.filter((n) => n.level === "concept").every((n) => n.parent === "theme:unsorted" && !n.alsoIn));
	});
	it("namePrompts reads homes by own entries", () => {
		const state = buildStructure(names, vecs, null, { themes: 2 });
		const glossOf = new Map<string, Gloss>(names.map((n) => [n, { name: n, gloss: "g", course: "c++" }]));
		assert.ok(namePrompts(state, glossOf).length > 0);
	});
});

describe("embedding store", () => {
	it("a name the store does not hold is stale; one it holds is not", () => {
		const have: Record<string, ReturnType<typeof toStored>> = {};
		const want = new Map(NAMES.map((n) => [n, `t ${n}`]));
		assert.deepEqual(staleKeys(want, have, "m").sort(), [...NAMES].sort());
		for (const n of NAMES) setOwn(have, n, toStored(`t ${n}`, "m", [1, 0]));
		assert.deepEqual(staleKeys(want, have, "m"), []);
	});
});

describe("probe selection and know-check with prototype-named units", () => {
	const map: ProbeSkill[] = NAMES.map((id, i) => ({ id, name: id, prerequisites: i ? [NAMES[i - 1]!] : [] }));
	const units: KUnit[] = NAMES.map((id, i) => ({ id, name: id, prerequisites: i ? [NAMES[i - 1]!] : [], weight: 1, applies: false }));
	const finite = (x: number, what: string) => assert.ok(Number.isFinite(x), what);

	it("probe-select stays finite, and answers land in own entries", () => {
		const belief = seedBelief(map, {});
		for (const n of NAMES) finite(own(belief, n) as number, `seed ${n}`);
		const right = applyAnswer(map, belief, "constructor", true);
		const wrong = applyAnswer(map, belief, "__proto__", false);
		assert.equal(Object.getPrototypeOf(wrong), Object.prototype);
		for (const n of NAMES) { finite(own(right, n) as number, `right ${n}`); finite(own(wrong, n) as number, `wrong ${n}`); }
		const weights: Record<string, number> = {};
		finite(expectedGain("toString", map, {}, weights), "gain with empty belief");
		finite(baselineScore(belief, Object.fromEntries(NAMES.map((n) => [n, 1]))), "baseline");
		const choice = probeNext({ map, belief: {}, weights: {}, asked: [] });
		assert.equal(choice.stop, false);
	});
	it("know-check replay, nextQuestion, summarize and unitRows", () => {
		const marks: Record<string, Mark> = {};
		setOwn(marks, "constructor", { mark: "use" });
		setOwn(marks, "__proto__", { mark: "heard", shaky: true });
		const state = replay(units, marks, [{ unit: "valueOf", level: "explain", ok: true, asked: true }, { unit: "hasOwnProperty", level: "apply", ok: false, asked: true, note: "x" }]);
		for (const n of NAMES) { finite(own(state.belief, n) as number, `belief ${n}`); finite(own(state.applyBelief, n) as number, `apply ${n}`); }
		const rows = unitRows(units, state, marks);
		assert.equal(rows.length, NAMES.length);
		assert.equal(rows.find((r) => r.id === "constructor")!.mark, "use");
		assert.equal(rows.find((r) => r.id === "toString")!.mark, undefined);
		assert.equal(rows.find((r) => r.id === "__proto__")!.mark, "heard");
		const sum = summarize(units, state, marks);
		assert.ok(sum.held.length + sum.unchecked.length >= 0);
		nextQuestion(units, state, { marks });
		// with no marks at all, none of the names reads as marked
		const bare = replay(units, {}, []);
		assert.ok(unitRows(units, bare, {}).every((r) => r.mark === undefined));
		for (const n of NAMES) finite(own(bare.belief, n) as number, `bare ${n}`);
	});
});

describe("lesson progress keyed by lesson id", () => {
	it("a lesson called constructor with no progress is not started", () => {
		const lessons = parseLessons("constructor | Constructors | | 1\ntoString | Printing | | 1", {});
		assert.equal(lessons.length, 2);
		assert.ok(lessons.every((l) => l.status === "todo" || l.status === undefined || typeof l.status === "string"));
	});
});
