/**
 * "What do you already know?" (user feedback, 5 Nov): self-marks set a prior, an explanation credits every unit it covers and
 * (Knowledge Space Theory) the prerequisites those units rest on, and the next question is chosen by information gain
 * given everything so far. Every number below is computed by hand from the constants in src/core/know-check.ts:
 * SELF_R 0.39 (Falchikov and Boud 1989), BASE 0.15, claimed values new 0, heard 0.3, explain 0.7, use 0.85,
 * shaky halves the move away from BASE, credit belief explain 0.9, surmise 0.95 per hop (two hops), held at 0.85.
 */
import { setOwn } from "../src/core/own.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	CREDIT_WEIGHT, HELD, applyOwnGain, creditTargets, genericConcepts, groupUnits, markGroup, markPrior, shownName, markWeight, nextQuestion, rankInput, replay, specificFirst, summarize, titledBy, unitsFromConcepts,
	type Credit, type KUnit, type Mark,
} from "../src/core/know-check.ts";

const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
const u = (id: string, prerequisites: string[] = [], extra: Partial<KUnit> = {}): KUnit => ({ id, name: id, prerequisites, weight: 1, applies: false, ...extra });

// Out-of-order execution rests on data dependency; the cache is unrelated.
const cpu: KUnit[] = [u("dependency"), u("ooo", ["dependency"]), u("cache")];

describe("a self-mark sets a prior, never evidence", () => {
	it("shrinks the claim 39% of the way from 0.15", () => {
		near(markPrior("new"), 0.15 + 0.39 * (0 - 0.15)); // 0.0915
		near(markPrior("heard"), 0.15 + 0.39 * (0.3 - 0.15)); // 0.2085
		near(markPrior("explain"), 0.15 + 0.39 * (0.7 - 0.15)); // 0.3645
		near(markPrior("use"), 0.15 + 0.39 * (0.85 - 0.15)); // 0.423
	});
	it("shaky halves the distance from 0.15, and does nothing to 'new to me'", () => {
		near(markPrior("explain", true), 0.15 + 0.5 * 0.2145); // 0.25725
		near(markPrior("use", true), 0.15 + 0.5 * 0.273); // 0.2865
		near(markPrior("new", true), markPrior("new"));
	});
	it("the ledger weight is 0.39 times how strong the claim is, halved when shaky", () => {
		near(markWeight("explain"), 0.39);
		near(markWeight("heard"), 0.39 * 0.3);
		near(markWeight("explain", true), 0.195);
	});
	it("no self-mark can reach the held line on its own", () => {
		for (const m of ["new", "heard", "explain", "use"] as const) assert.ok(markPrior(m) < HELD);
	});
});

describe("an explanation credits the units it covers and what they rest on", () => {
	const credit: Credit = { unit: "ooo", level: "explain", ok: true, asked: true };
	it("the asked unit goes to 0.9; its prerequisite one hop away to 0.9 x 0.95 = 0.855 (held), two hops to 0.81225", () => {
		const s = replay(cpu, {}, [credit]);
		near(s.belief.ooo!, 0.9);
		near(s.belief.dependency!, 0.855);
		assert.ok(s.belief.dependency! >= HELD);
		near(s.belief.cache!, 0.15, 1e-9);
		const chain = [u("a"), u("b", ["a"]), u("c", ["b"])];
		near(replay(chain, {}, [{ unit: "c", level: "explain", ok: true, asked: true }]).belief.a!, 0.81225);
	});
	it("the ledger rows: explain 0.8 on the unit, 0.4 one hop down and 0.2 two hops down, as recall", () => {
		const chain = [u("a"), u("b", ["a"]), u("c", ["b"])];
		const rows = creditTargets(chain, [{ unit: "c", level: "explain", ok: true, asked: true }]);
		const by = Object.fromEntries(rows.map((r) => [r.unit, r]));
		near(by.c!.weight, CREDIT_WEIGHT.explain);
		near(by.c!.weight, 0.8);
		assert.equal(by.c!.level, "explain");
		near(by.b!.weight, 0.4);
		near(by.a!.weight, 0.2);
		assert.equal(by.b!.level, "recall");
		assert.equal(by.b!.surmised, true);
		assert.equal(by.a!.correct, true);
	});
	it("one explanation can credit several units; a unit credited directly is not also surmised, and the larger weight wins", () => {
		const rows = creditTargets(cpu, [
			{ unit: "ooo", level: "explain", ok: true, asked: true },
			{ unit: "dependency", level: "recall", ok: true },
		]);
		const dep = rows.filter((r) => r.unit === "dependency");
		assert.equal(dep.length, 1);
		assert.equal(dep[0]!.surmised, undefined);
		near(dep[0]!.weight, CREDIT_WEIGHT.recall);
	});
	it("understanding is not applying: an explain credit leaves the apply belief at 0.9 x 0.5 = 0.45", () => {
		const s = replay(cpu, {}, [credit]);
		near(s.applyBelief.ooo!, 0.45);
		assert.equal(s.applied.has("ooo"), false);
	});
	it("a missed apply task lowers apply and leaves explain alone; a passed one raises apply to 0.9", () => {
		const bad = replay(cpu, {}, [credit, { unit: "ooo", level: "apply", ok: false, asked: true, note: "mixed up the stall" }]);
		near(bad.belief.ooo!, 0.9);
		near(bad.applyBelief.ooo!, 0.1);
		const good = replay(cpu, {}, [credit, { unit: "ooo", level: "apply", ok: true, asked: true }]);
		near(good.applyBelief.ooo!, 0.9);
		assert.ok(good.applied.has("ooo"));
	});
	it("a missed explanation of the asked unit cuts it to 0.1 and what is built on it", () => {
		const s = replay(cpu, {}, [{ unit: "dependency", level: "explain", ok: false, asked: true, note: "no mention of write-after-read" }]);
		near(s.belief.dependency!, 0.1);
		near(s.belief.ooo!, 0.15 * 0.5); // one hop dependent: cut by half
		assert.deepEqual(s.missed.get("dependency"), ["no mention of write-after-read"]);
	});
});

describe("the next question is chosen by information gain, and a credited prerequisite is not asked", () => {
	it("before the explanation the dependency is a candidate", () => {
		const q = nextQuestion(cpu, replay(cpu, {}, []), { budget: 8 });
		assert.ok(!q.stop && q.candidates.includes("dependency"), JSON.stringify(q));
	});
	it("after a detailed out-of-order-execution explanation the dependency is skipped, and the cache is next", () => {
		const s = replay(cpu, {}, [{ unit: "ooo", level: "explain", ok: true, asked: true }]);
		const q = nextQuestion(cpu, s, { budget: 8 });
		assert.ok(!q.stop);
		assert.ok(!q.stop && !q.candidates.includes("dependency"), `dependency still offered: ${JSON.stringify(q)}`);
		assert.ok(!q.stop && !q.candidates.includes("ooo"), "the unit just explained is not asked again");
		assert.equal(!q.stop && q.unit, "cache");
		assert.equal(!q.stop && q.kind, "explain");
	});
	it("a unit the person flagged shaky is checked even when an explanation implied it", () => {
		const marks: Record<string, Mark> = { dependency: { mark: "explain", shaky: true } };
		const s = replay(cpu, marks, [{ unit: "ooo", level: "explain", ok: true, asked: true }]);
		near(s.belief.dependency!, 0.855); // implied
		const q = nextQuestion(cpu, s, { budget: 8 });
		assert.ok(!q.stop && q.candidates.includes("dependency"));
		assert.equal(!q.stop && q.unit, "dependency", "the flag boosts its gain by 1.5");
	});
	it("an explained unit that the course wants applied gets one short apply task when that gains most", () => {
		const two = [u("ooo", [], { applies: true }), u("cache", [], { applies: true })];
		const s = replay(two, {}, [
			{ unit: "ooo", level: "explain", ok: true, asked: true },
			{ unit: "cache", level: "explain", ok: true, asked: true },
		]);
		// apply belief 0.45: pRight 0.46, H(0.46) = 0.99538, minus 0.468996 = 0.5264
		near(applyOwnGain(0.45), 0.5264, 2e-3);
		const q = nextQuestion(two, s, { budget: 8 });
		assert.ok(!q.stop);
		assert.equal(!q.stop && q.kind, "apply");
		near(!q.stop ? q.gain : 0, 0.5264, 2e-3);
	});
	it("no apply task for a unit whose goal depth stops at knowing it", () => {
		const two = [u("ooo")];
		const q = nextQuestion(two, replay(two, {}, [{ unit: "ooo", level: "explain", ok: true, asked: true }]), { budget: 8 });
		assert.equal(q.stop, true);
	});
	it("stops at the budget, counting explain and apply questions", () => {
		const s = replay(cpu, {}, [{ unit: "ooo", level: "explain", ok: true, asked: true }]);
		const q = nextQuestion(cpu, s, { budget: 1 });
		assert.deepEqual(q, { stop: true, reason: "budget" });
	});
	it("a unit the person marked 'can use' is still checked: its prior 0.423 is far below held", () => {
		const s = replay(cpu, { cache: { mark: "use" } }, []);
		const q = nextQuestion(cpu, s, { budget: 8 });
		assert.ok(!q.stop && q.candidates.includes("cache"));
	});
});

describe("the result in plain words", () => {
	const names: KUnit[] = [u("data dependency"), u("out-of-order execution", ["data dependency"]), u("tlb"), u("cache"), u("simd")];
	const marks: Record<string, Mark> = { tlb: { mark: "explain", shaky: true }, simd: { mark: "new" } };
	const credits: Credit[] = [
		{ unit: "out-of-order execution", level: "explain", ok: true, asked: true },
		{ unit: "tlb", level: "explain", ok: false, asked: true, note: "the page-walk on a miss" },
	];
	it("counts what is held and names the rest honestly", () => {
		const r = summarize(names, replay(names, marks, credits), marks);
		assert.deepEqual(r.held, ["out-of-order execution"]);
		assert.deepEqual(r.likely, ["data dependency"]);
		assert.equal(r.total, 5);
		assert.deepEqual(r.shaky.map((x) => x.name), ["tlb"]);
		assert.match(r.shaky[0]!.why, /you said so/);
		assert.match(r.shaky[0]!.why, /your explanation missed the page-walk on a miss/);
		assert.deepEqual(r.fresh, ["cache", "simd"]);
		assert.equal(r.text, "You already hold 1 of 5 concepts: solid on out-of-order execution; shaky on tlb (you said so, and your explanation missed the page-walk on a miss); probably solid, from what you explained that builds on it: data dependency; new: cache, simd. Explained but not yet used: out-of-order execution.");
	});
	it("a word named in passing is not holding a skill: a recall credit, or being implied by a better one, never says holds", () => {
		const softCaches: KUnit[] = [u("caches"), u("software-caches", ["caches"]), u("prefetching", ["software-caches"])];
		const passing = replay(softCaches, {}, [{ unit: "software-caches", level: "recall", ok: true }]);
		assert.deepEqual(summarize(softCaches, passing, {}).held, []);
		// explaining the unit built on it implies the rest (belief stays, so it is not asked again) but shows nothing of its own
		const implied = replay(softCaches, {}, [{ unit: "prefetching", level: "explain", ok: true, asked: true }]);
		const r = summarize(softCaches, implied, {});
		assert.deepEqual(r.held, ["prefetching"]);
		assert.deepEqual(r.likely, ["software-caches"]);
		assert.ok(implied.belief["software-caches"]! >= HELD);
		// its own explanation, or real evidence from the learner model, does count
		assert.deepEqual(summarize(softCaches, replay(softCaches, {}, [{ unit: "software-caches", level: "explain", ok: true }]), {}).held, ["software-caches"]);
		assert.deepEqual(summarize(softCaches, replay(softCaches, {}, [], 0.15, { "software-caches": 0.9 }), {}).held, ["software-caches"]);
	});
	it("a claim that was never checked is said to be unchecked, not held", () => {
		const m: Record<string, Mark> = { cache: { mark: "use" } };
		const r = summarize(names, replay(names, m, []), m);
		assert.deepEqual(r.held, []);
		assert.deepEqual(r.unchecked, ["cache"]);
		assert.match(r.text, /^You hold none of the 5 concepts yet/);
		assert.match(r.text, /not checked yet: cache/);
	});
	it("a unit used as well as explained is listed as both", () => {
		const c: Credit[] = [{ unit: "cache", level: "explain", ok: true, asked: true }, { unit: "cache", level: "apply", ok: true, asked: true }];
		const r = summarize(names, replay(names, {}, c), {});
		assert.deepEqual(r.applied, ["cache"]);
		assert.deepEqual(r.explainedOnly, []);
		assert.match(r.text, /Can use: cache\./);
	});
});

describe("units from concepts", () => {
	it("keeps the course's concepts, drops one-character and sentence-long names, reads 'needs' links as prerequisites", () => {
		const units = unitsFromConcepts([
			{ name: "pipeline", docs: 5, links: [{ other: "instruction", role: "needs" }] },
			{ name: "instruction", docs: 9, links: [] },
			{ name: "x", docs: 3, links: [] },
			{ name: "this is a whole sentence of words that is no concept", docs: 3, links: [] },
			{ name: "stat", docs: 2, links: [{ other: "pipeline", role: "needs", evidence: "statistical" }] },
		]);
		assert.deepEqual(units.map((x) => x.id), ["instruction", "pipeline", "stat"]);
		assert.deepEqual(units.find((x) => x.id === "pipeline")!.prerequisites, ["instruction"]);
		assert.deepEqual(units.find((x) => x.id === "stat")!.prerequisites, [], "a statistical link is not a prerequisite");
		assert.equal(units.every((x) => x.applies === false), true);
	});
});

describe("what the learner model already shows counts (a repeat run)", () => {
	it("a unit with real evidence starts at what the model holds, a claim of 'new to me' notwithstanding", () => {
		const s = replay(cpu, { cache: { mark: "new" } }, [], 0.15, { cache: 0.9 });
		near(s.belief.cache!, 0.9);
		near(s.belief.dependency!, 0.15, 1e-9);
		// and a lower known value never pulls a mark down
		near(replay(cpu, { cache: { mark: "use" } }, [], 0.15, { cache: 0.2 }).belief.cache!, 0.423);
	});
	it("a unit the model holds is not a question", () => {
		const s = replay(cpu, {}, [], 0.15, { cache: 0.9, dependency: 0.9, ooo: 0.9 });
		assert.equal(nextQuestion(cpu, s).stop, true);
	});
});

describe("a suggested cross-course link is not a prerequisite", () => {
	it("only a stated 'needs' link counts", () => {
		const units = unitsFromConcepts([
			{ name: "a1", docs: 2, links: [{ other: "b1", role: "needs", evidence: "suggested" }] },
			{ name: "b1", docs: 1, links: [] },
		]);
		assert.deepEqual(units.find((x) => x.id === "a1")!.prerequisites, []);
	});
});

describe("both levels are kept per unit", () => {
	it("a row says explained and applied separately", async () => {
		const { unitRows } = await import("../src/core/know-check.ts");
		const units = [u("ooo", ["dependency"], { applies: true }), u("dependency")];
		const credits: Credit[] = [{ unit: "ooo", level: "explain", ok: true, asked: true }, { unit: "ooo", level: "apply", ok: false, asked: true, note: "the reorder buffer" }];
		const s = replay(units, { ooo: { mark: "explain", shaky: true } }, credits);
		const rows = unitRows(units, s, { ooo: { mark: "explain", shaky: true } });
		const r = rows.find((x) => x.id === "ooo")!;
		assert.deepEqual([r.explained, r.applied, r.shaky, r.mark, r.missed], [true, false, false, "explain", ["the reorder buffer"]]);
		const d = rows.find((x) => x.id === "dependency")!;
		assert.deepEqual([d.explained, d.held], [false, false], "implied by the explanation, not shown directly: probably solid, never \"holds\"");
	});
});

describe("specific units before generic ones", () => {
	// Shaped like the PRESTANDA course: a few words that are everywhere, and the terms the course is really about.
	const c = (name: string, docs: number) => ({ name, docs, links: [] as { other: string }[] });
	const prestanda = [
		c("memory", 99), c("array", 84), c("byte", 43), c("register", 30), c("core", 28), c("semantics", 20), c("power", 15), c("timer", 8),
		c("memory bound", 4), c("memory operand", 4), c("register operand", 1), c("multi core processor", 7), c("language semantics", 3), c("timer precision tprec", 1), c("padding bytes", 2),
		c("spatial locality", 11), c("translation lookaside buffer", 6), c("tiling", 4), c("loop invariant code motion", 2), c("operational intensity", 2),
		c("lookup table", 14), c("branch target", 3), c("loop unswitching", 2), c("speedup", 2), c("slowdown", 1),
	];
	it("the generic one-word units come after every specific one, none is dropped", () => {
		const units = unitsFromConcepts(prestanda);
		const names = units.map((x) => x.name);
		assert.equal(names.length, prestanda.length);
		const generic = ["memory", "array", "byte", "register", "core", "semantics", "power", "timer"];
		const firstGeneric = Math.min(...generic.map((g) => names.indexOf(g)));
		for (const s of ["spatial locality", "translation lookaside buffer", "tiling", "loop invariant code motion", "operational intensity", "memory bound"]) {
			assert.ok(names.indexOf(s) < firstGeneric, `${s} should rank before the generic units`);
		}
		for (const g of generic) assert.ok(names.includes(g));
		assert.deepEqual(names.slice(0, 3), ["lookup table", "spatial locality", "multi core processor"], "within a tier the most documented first");
		assert.notEqual(names[0], "memory");
	});
	it("the generic units are found from the data (contained in other names, or in far more documents than usual)", () => {
		assert.deepEqual([...genericConcepts(prestanda)].sort(), ["array", "byte", "core", "memory", "power", "register", "semantics", "timer"]);
	});
	it("there is no cap: a course with many concepts keeps every one", () => {
		const many = Array.from({ length: 120 }, (_, i) => c(`topic ${i} term`, 1 + (i % 5)));
		assert.equal(unitsFromConcepts(many).length, 120);
	});
});

describe("concepts are ordered by importance to the course (one ordering for the page, the check and Today)", () => {
	const c = (name: string, docs: number, extra: Record<string, unknown> = {}, needs: string[] = []) => ({ name, docs, links: needs.map((other) => ({ other, role: "needs" })), ...extra });
	it("a titled, defining, built-on concept beats a weak phrase that is merely frequent; function-word phrases go last", () => {
		const set = [
			c("as if", 60), c("data structure", 50), c("memory usage", 40),
			c("virtual memory", 5, { titled: true, defined: true }), c("translation lookaside buffer", 4, { titled: true }), c("page table", 6),
			c("cache line", 8, {}, ["page table"]), c("tlb miss", 3, {}, ["page table"]),
		];
		const names = specificFirst(set).map((x) => x.name);
		assert.deepEqual(names.slice(0, 3), ["virtual memory", "translation lookaside buffer", "page table"], "titled/defined/built-on first");
		assert.equal(names.at(-1), "as if", "a phrase made only of function words is last");
		assert.ok(names.indexOf("page table") < names.indexOf("data structure"), "two concepts build on it, so it beats the frequent weak phrase");
	});
	it("a suggested or statistical link says nothing about what builds on what", () => {
		const set = [c("alpha", 5), c("beta", 5, { links: [{ other: "alpha", role: "needs", evidence: "suggested" }, { other: "alpha", role: "needs", source: "text" }] }), c("gamma", 6)];
		assert.deepEqual(specificFirst(set).map((x) => x.name), ["gamma", "alpha", "beta"]);
	});
	it("with an exam blueprint the heavier skill's concepts come first; with flat weights the data decides", () => {
		const set = [c("a topic", 20, { weight: 0.1 }), c("b topic", 2, { weight: 0.4 }), c("c topic", 9, { weight: 0.1 })];
		assert.deepEqual(specificFirst(set).map((x) => x.name), ["b topic", "a topic", "c topic"]);
		const flat = set.map((x) => ({ ...x, weight: 0.1 }));
		assert.deepEqual(specificFirst(flat).map((x) => x.name), ["a topic", "c topic", "b topic"]);
	});
	it("rankInput reads the course's own documents: a section title naming it, a definition, the weight", () => {
		const concept = { name: "memory allocation", links: [], docs: [{ folder: "x", sectionTitle: "Dynamic Memory Allocation", defines: true }, { folder: "y", sectionTitle: "" }], weights: { x: 0.3 } };
		assert.deepEqual([rankInput(concept, "x").titled, rankInput(concept, "x").defined, rankInput(concept, "x").weight, rankInput(concept, "x").docs], [true, true, 0.3, 1]);
		assert.deepEqual([rankInput(concept, "y").titled, rankInput(concept, "y").defined], [false, false]);
		assert.equal(titledBy("cache", ["A chapter about how every part of a computer uses a cache for data"]), false, "a long sentence of a title is not a title for it");
	});
});

describe("grouping the self-marking by the concept tree", () => {
	const tree = { topics: [{ id: "t1", label: "Caches" }, { id: "t2", label: "Branches" }, { id: "t3", label: "Lonely" }], home: { a: "t1", b: "t1", c: "t1", d: "t2", e: "t2", f: "t3", g: "gone" } as Record<string, string> };
	const units = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => ({ id }));
	it("biggest topic first; one-unit topics and unplaced units join Other", () => {
		assert.deepEqual(groupUnits(units, tree).map((g) => [g.label, g.unitIds]), [["Caches", ["a", "b", "c"]], ["Branches", ["d", "e"]], ["Other", ["g", "h", "f"]]]);
	});
	it("no tree, or one group only, leaves the list flat", () => {
		assert.deepEqual(groupUnits(units, null), []);
		assert.deepEqual(groupUnits([{ id: "a" }, { id: "b" }], tree), []);
	});
	it("a unit named like an object member is placed by its own entry only", () => {
		assert.deepEqual(groupUnits([{ id: "constructor" }, { id: "a" }, { id: "b" }], tree).flatMap((g) => g.unitIds), ["a", "b", "constructor"]);
	});
	it("a group mark is one claim per unit, the same shape as a single mark; the same tap again clears", () => {
		const m = markGroup({ z: { mark: "heard" }, a: { mark: "use", shaky: true } }, ["a", "b", "constructor"], "explain");
		assert.deepEqual(m, { z: { mark: "heard" }, a: { mark: "explain" }, b: { mark: "explain" }, constructor: { mark: "explain" } });
		assert.deepEqual(markGroup(m, ["a", "b", "constructor"], null), { z: { mark: "heard" } });
	});
});

describe("a course's own suffix is not shown", () => {
	it("dropped inside its course, kept for another course or when it would make two units look the same", () => {
		assert.equal(shownName("vector (prestanda)", "prestanda"), "vector");
		assert.equal(shownName("vector (cg)", "prestanda"), "vector (cg)");
		assert.equal(shownName("vector (prestanda)", "prestanda", new Set(["vector"])), "vector (prestanda)");
		assert.equal(shownName("plain", "prestanda"), "plain");
	});
});

describe("a skill-map course is grouped by its plan's modules", () => {
	it("map ids placed by module, 55 skills over 4 modules", () => {
		const modules = ["m1", "m2", "m3", "m4"];
		const home: Record<string, string> = {};
		const units = Array.from({ length: 55 }, (_, i) => { setOwn(home, `s${i}`, modules[i % 4]!); return { id: `s${i}` }; });
		const groups = groupUnits(units, { topics: modules.map((m) => ({ id: m, label: `Module ${m}` })), home });
		assert.deepEqual(groups.map((g) => g.unitIds.length), [14, 14, 14, 13]);
	});
});

describe("specific before generic in the selection", () => {
	const concepts = [
		{ name: "memory", docs: 20, links: [] }, { name: "semantics", docs: 9, links: [] },
		{ name: "memory bound", docs: 2, links: [] }, { name: "cache line", docs: 2, links: [] }, { name: "branch predictor", docs: 2, links: [] },
	];
	it("a generic unit loses to a specific one however large its gain, and is asked only when nothing specific is worth asking", () => {
		const units = unitsFromConcepts(concepts).map((u) => (u.id === "memory" ? { ...u, prerequisites: [] } : u));
		assert.ok(units.find((u) => u.id === "memory")!.generic, "memory is generic (inside 'memory bound')");
		// Make "memory" a prerequisite of everything specific, so its information gain is the largest.
		const wired = units.map((u) => (u.id !== "memory" && u.id !== "semantics" ? { ...u, prerequisites: ["memory"] } : u));
		const q = nextQuestion(wired, replay(wired, {}, []), { budget: 8 });
		assert.ok(!q.stop && !wired.find((u) => u.id === q.unit)!.generic, `asked ${!q.stop && q.unit}`);
		// Everything specific already shown: only then is a generic unit asked.
		const shown = wired.filter((u) => !u.generic).map((u) => ({ unit: u.id, level: "explain" as const, ok: true, asked: true }));
		const later = nextQuestion(wired, replay(wired, {}, shown), { budget: 20 });
		assert.ok(later.stop || wired.find((u) => u.id === later.unit)!.generic);
	});
});

describe("checkAnswered (the exam card and the result view agree)", () => {
	const row = { explained: false, applied: false, missed: [] as string[] };
	it("is false with nothing shown, true once anything is explained, applied or missed", async () => {
		const { checkAnswered } = await import("../src/core/know-check.ts");
		assert.equal(checkAnswered([]), false);
		assert.equal(checkAnswered([row]), false);
		assert.equal(checkAnswered([row, { ...row, explained: true }]), true);
		assert.equal(checkAnswered([{ ...row, applied: true }]), true);
		assert.equal(checkAnswered([{ ...row, missed: ["x"] }]), true);
	});
});

describe("the next question stays near the last one (13 Nov: \"why are we jumping around?\")", () => {
	// Two equal topics, chains a1 <- a2 <- a3 and b1 <- b2 <- b3, after one question on a2.
	const units = [u("a1"), u("a2", ["a1"]), u("a3", ["a2"]), u("b1"), u("b2", ["b1"]), u("b3", ["b2"])];
	it("a missed a2: a1 is worth 0.63 of the best (b1), so the next question stays in topic a", () => {
		const q = nextQuestion(units, replay(units, {}, [{ unit: "a2", level: "explain", ok: false, asked: true }]), { budget: 20 });
		assert.equal(q.stop, false);
		if (!q.stop) assert.equal(q.unit, "a1");
	});
	it("a shown a2: a3 is worth only 0.57 of the best, so it moves on to b1", () => {
		const q = nextQuestion(units, replay(units, {}, [{ unit: "a2", level: "explain", ok: true, asked: true }]), { budget: 20 });
		assert.equal(q.stop, false);
		if (!q.stop) assert.equal(q.unit, "b1");
	});
});
