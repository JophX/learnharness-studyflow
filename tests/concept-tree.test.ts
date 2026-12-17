import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DUP_SYSTEM, agglomerate, applyNames, distinctGlosses, dupCandidates, dupPrompts, keepOf, parseDup, assembleTree, buildStructure, candidatePairs, cut, namePrompts, normalize, pairKey, pairPrompts, parsePairs, SPLIT_AT, type Gloss, type TreeConcept } from "../src/core/concept-tree.ts";
import { assertFit, geminiEmbedder, localEmbedder, staleKeys, toStored } from "../src/core/embed-port.ts";
import { bridgeTypeOfLink, curationFrom, dupKey, pairId, glossPrompts, parseGloss, linkTypeOfBridge, parseHomonyms, parseQuality } from "../src/core/concept-curation.ts";

// Three well separated directions in 4-d: "memory", "pipeline", "scheduling"; a few members each.
const dir: Record<string, number[]> = { mem: [1, 0.1, 0, 0], pipe: [0, 1, 0.1, 0], sched: [0, 0, 1, 0.1] };
const names: string[] = [], vecs: number[][] = [];
for (const [g, d] of Object.entries(dir)) for (let i = 0; i < 4; i++) { names.push(`${g}${i}`); vecs.push(normalize(d.map((x, k) => x + (k === i % 4 ? 0.05 : 0)))); }

describe("clustering", () => {
	it("cuts nest and separate the three groups", () => {
		const root = agglomerate(vecs)!;
		const three = cut(root, 3).map((c) => c.items.map((i) => names[i]!.replace(/\d/, "")).sort());
		assert.equal(three.length, 3);
		for (const c of three) assert.equal(new Set(c).size, 1);
		const two = cut(root, 2);
		for (const c of three) assert.ok(two.some((t) => c.every((x) => t.items.map((i) => names[i]!.replace(/\d/, "")).includes(x))));
	});
	it("builds themes and topics; every concept has one home", () => {
		const s = buildStructure(names, vecs, null, { themes: 3 });
		assert.equal(s.themes.length, 3);
		assert.ok(names.every((n) => s.topics.some((t) => t.id === s.home[n])));
		assert.ok(s.topics.every((t) => s.themes.some((th) => th.id === t.theme)));
	});
	it("keeps structure for existing concepts and drops the vanished; a new one joins the nearest topic without a model call", () => {
		const s = buildStructure(names, vecs, null, { themes: 3 });
		s.themes.forEach((t, i) => { t.label = `T${i}`; });
		s.topics.forEach((t, i) => { t.label = `P${i}`; });
		const more = [...names.slice(1), "newmem"], mv = [...vecs.slice(1), normalize([1, 0.12, 0, 0])];
		const t = buildStructure(more, mv, s);
		assert.equal(t.home.newmem, s.home.mem1);
		assert.equal(t.home.mem0, undefined);
		assert.ok(t.topics.every((p) => p.label));
	});
	it("a topic grown past SPLIT_AT is split into new unnamed topics", () => {
		const n = Array.from({ length: SPLIT_AT + 6 }, (_, i) => `c${i}`);
		const v = n.map((_, i) => normalize([i < 15 ? 1 : 0.2, i < 15 ? 0.1 : 1, (i % 5) * 0.01, 0]));
		const base = { themes: [{ id: "theme:0", label: "A", summary: "" }], topics: [{ id: "topic:0.0", label: "A1", summary: "", theme: "theme:0" }], home: Object.fromEntries(n.map((x) => [x, "topic:0.0"])), also: {} };
		const t = buildStructure(n, v, base);
		assert.ok(t.topics.length > 1);
		assert.ok(t.topics.every((p) => p.theme === "theme:0" && !p.label));
	});
	it("alsoIn is a clear second home only: none for well-placed concepts, set for one nearer another topic than its own", () => {
		const n = [..."123456".split("").map((i) => `a${i}`), ..."123456".split("").map((i) => `b${i}`), "mid"];
		const v = [...[1, 2, 3, 4, 5, 6].map((i) => [1, i * 0.01]), ...[1, 2, 3, 4, 5, 6].map((i) => [i * 0.01, 1]), [0.9, 0.3]].map(normalize);
		const s = buildStructure(n, v, null, { themes: 1 });
		assert.notEqual(s.home.a1, s.home.b1);
		assert.deepEqual(Object.keys(s.also).filter((x) => x !== "mid"), []);
		// Placed in the b topic by hand (as an earlier run might have), it is nearer the a topic: that is its also-in.
		const placed = { ...s, home: { ...s.home, mid: s.home.b1! }, also: {} };
		const t = buildStructure(n, v, placed);
		assert.deepEqual(t.also.mid, [s.home.a1]);
	});
	it("Ward keeps clusters balanced: no theme over a third, 5 to 12 themes, a small group stays its own", () => {
		const all: number[][] = [];
		for (let g = 0; g < 4; g++) for (let i = 0; i < 20; i++) all.push([0, 0, 0, 0, 0].map((_, k) => (k === g ? 1 : 0.05 * ((i * (k + 3)) % 5))));
		const small = Array.from({ length: 6 }, (_, i) => [0.1, 0.2, 0.1, 0.2, 1 + (i % 3) * 0.05]);
		const vs = [...all, ...small].map(normalize);
		const nm = vs.map((_, i) => `c${i}`);
		const s = buildStructure(nm, vs, null);
		const themeOf = (x: string) => s.topics.find((p) => p.id === s.home[x])!.theme;
		const sizes = s.themes.map((t) => nm.filter((x) => themeOf(x) === t.id).length);
		assert.ok(sizes.length >= 5 && sizes.length <= 12, sizes.join());
		assert.ok(Math.max(...sizes) <= nm.length / 3, sizes.join());
		const smallThemes = new Set(nm.slice(80).map(themeOf));
		assert.equal(smallThemes.size, 1);
		assert.ok(nm.slice(0, 80).every((x) => !smallThemes.has(themeOf(x))));
	});
});

describe("naming", () => {
	const s = buildStructure(names, vecs, null, { themes: 3 });
	const g = new Map<string, Gloss>(names.map((n) => [n, { name: n, gloss: `${n} means something`, course: "c" }]));
	it("one prompt per theme with an unnamed part; named ones are skipped; only listed ids apply", () => {
		assert.equal(namePrompts(s, g).length, 3);
		const th = s.themes[0]!, tp = s.topics.filter((t) => t.theme === th.id);
		assert.equal(applyNames(s, th.id, { theme: { label: "Memory", summary: "x" }, topics: [{ id: tp[0]!.id, label: "Layout", summary: "y" }, { id: "nope", label: "Z", summary: "" }, { id: s.topics.find((t) => t.theme !== th.id)!.id, label: "Cross", summary: "" }] }), 2);
		assert.equal(th.label, "Memory");
		assert.ok(!s.topics.some((t) => t.label === "Z" || t.label === "Cross"));
		for (const t of s.topics) t.label ||= "L";
		assert.equal(namePrompts(s, g).length, 2);
	});
});

describe("retrieve then verify", () => {
	it("candidates take the nearest of EACH course, so a big course cannot crowd out a small one; once per pair; decided ones skipped; no global cap", () => {
		const nm = [...names, "x", "x2", "x3", "x4"];
		const vs = [...vecs, normalize([0.5, 0.5, 0, 0]), normalize([0, 0, 1, 0.5]), normalize([0, 0, 1, 0.4]), normalize([0, 0, 1, 0.6])];
		const course = new Map(nm.map((n) => [n, n.startsWith("mem") ? "cg" : n.startsWith("pipe") ? "pr" : "mb"]));
		const p = candidatePairs(nm, vs, course, { k: 2, z: 0.5 });
		assert.equal(new Set(p.map((x) => pairKey(x.a, x.b))).size, p.length);
		assert.ok(p.some((x) => [x.a, x.b].includes("x") && [x.a, x.b].some((y) => y.startsWith("mem"))), "x reaches the cg group");
		assert.ok(p.some((x) => [x.a, x.b].includes("x") && [x.a, x.b].some((y) => y.startsWith("pipe"))), "x reaches the pr group");
		const skipped = candidatePairs(nm, vs, course, { k: 2, z: 0.5, skip: new Set([pairKey(p[0]!.a, p[0]!.b)]) });
		assert.equal(skipped.length, p.length - 1);
		assert.ok(candidatePairs(nm, vs, course, { k: 3, z: 0 }).length > 12);
	});
	it("pair prompts batch and carry the pairs; the verdict parser keeps only asked pairs with a real type and sentence, with direction", () => {
		const g = new Map<string, Gloss>([["ooo", { name: "ooo", gloss: "reorders", course: "x" }], ["ctx", { name: "ctx", gloss: "switches", course: "y" }], ["a", { name: "a", gloss: "", course: "x" }], ["b", { name: "b", gloss: "", course: "x" }]]);
		const ps = pairPrompts([{ a: "ooo", b: "ctx", sim: 0.9 }, { a: "a", b: "b", sim: 0.8 }], g, (c) => c.toUpperCase(), 1);
		assert.equal(ps.length, 2);
		assert.deepEqual(ps[0]!.pairs, [["ooo", "ctx"]]);
		const pairs = [["ooo", "ctx"], ["a", "b"], ["a", "b"]] as [string, string][];
		const v = parsePairs({ verdicts: [{ n: 1, type: "contrast", how: "Out-of-order execution reorders inside the CPU; context switching swaps programs." }, { n: 2, type: "none", how: "nothing much here at all" }, { n: 3, type: "needs", how: "b is needed before a can make sense.", direction: "second-is-prerequisite" }, { n: 9, type: "overlaps", how: "not asked at all, ignored" }, { n: 1, type: "overlaps", how: "short" }] }, pairs);
		assert.equal(v.length, 2);
		assert.equal(v.find((x) => x.type === "needs")!.a, "b");
		assert.equal(v.find((x) => x.type === "contrast")!.a, "ooo");
	});
	it("link types round-trip through the existing store types", () => {
		assert.equal(bridgeTypeOfLink(linkTypeOfBridge("contrast")), "contrast");
		assert.equal(bridgeTypeOfLink(linkTypeOfBridge("needs")), "needs");
		assert.equal(bridgeTypeOfLink(linkTypeOfBridge("overlaps")), "overlaps");
		assert.equal(linkTypeOfBridge("kind-of"), "part-of");
	});
});

describe("assembleTree", () => {
	const s = buildStructure(names, vecs, null, { themes: 3 });
	const cs: TreeConcept[] = names.map((n) => ({ name: n, courses: [n.startsWith("mem") ? "cg" : "pr"], gloss: `${n} gloss`, contexts: [{ kind: "course", id: "cg", label: "CG", gloss: `${n} gloss` }], ...(n === "mem0" ? { can: 0.5 } : {}) }));
	it("themes, topics and concepts with parents, gloss summary, contexts, bridges only between known concepts", () => {
		const t = assembleTree(s, [...cs, { name: "orphan", courses: ["cg"], gloss: "loose", contexts: [] }], [{ a: "mem0", b: "pipe0", how: "x", type: "contrast", courses: ["cg", "pr"], evidence: "suggested" }, { a: "mem0", b: "gone", how: "x", type: "overlaps", courses: ["cg", "pr"], evidence: "suggested" }]);
		const by = new Map(t.nodes.map((x) => [x.id, x]));
		assert.equal(t.bridges.length, 1);
		const c = by.get("mem0")!;
		assert.equal(c.summary, "mem0 gloss");
		assert.equal(by.get(c.parent!)!.level, "topic");
		assert.equal(by.get(by.get(c.parent!)!.parent!)!.level, "theme");
		assert.equal(by.get("orphan")!.parent, "theme:unsorted");
		assert.equal(by.get(by.get(c.parent!)!.parent!)!.size >= 4, true);
		assert.ok(t.nodes.every((x) => x.parent === null || by.has(x.parent)));
	});
});

describe("embedding port", () => {
	it("a vector is stale when new, edited, from another model, or malformed", () => {
		const have = { a: toStored("t", "m1", [3, 4]), b: toStored("t", "m1", [1, 0]) };
		assert.equal(have.a.dim, 2);
		assert.deepEqual(staleKeys(new Map([["a", "t"], ["b", "edited"], ["c", "t"]]), have, "m1").sort(), ["b", "c"]);
		assert.deepEqual(staleKeys(new Map([["a", "t"]]), have, "m2"), ["a"]);
	});
	it("gemini batches, backs off on 429, needs a key, never calls without one", async () => {
		const calls: number[] = [];
		const slept: number[] = [];
		let first = true;
		const fake = (async (_u: string, init: { body: string }) => {
			const n = (JSON.parse(init.body) as { requests: unknown[] }).requests.length;
			calls.push(n);
			if (first) { first = false; return { ok: false, status: 429, json: async () => ({}) }; }
			return { ok: true, status: 200, json: async () => ({ embeddings: Array.from({ length: n }, () => ({ values: [3, 4] })) }) };
		}) as unknown as typeof fetch;
		const e = geminiEmbedder({ key: () => "k", batch: 2, fetch: fake, sleep: async (ms) => void slept.push(ms) });
		const out = await e.embed(["a", "b", "c"]);
		assert.deepEqual(calls, [2, 2, 1]);
		assert.equal(slept.length, 1);
		assert.equal(out.length, 3);
		assert.ok(Math.abs(out[0]![0]! - 0.6) < 1e-9);
		await assert.rejects(geminiEmbedder({ key: () => undefined, fetch: (async () => { throw new Error("must not call"); }) as unknown as typeof fetch }).embed(["x"]), /No Gemini key/);
	});
	it("local loads only inside embed, batches, and the guard aborts on a build or high commit charge", async () => {
		let loaded = 0;
		const load = async () => { loaded++; return async (t: string[]) => ({ tolist: () => t.map(() => [0, 2]) }); };
		const e = localEmbedder({ load, batch: 2, guard: { commitCharge: () => 0.5, buildRunning: () => false } });
		assert.equal(loaded, 0);
		const out = await e.embed(["a", "b", "c"]);
		assert.equal(loaded, 1);
		assert.deepEqual(out[2], [0, 1]);
		await assert.rejects(localEmbedder({ load, guard: { commitCharge: () => 0.9, buildRunning: () => false } }).embed(["a"]), /Commit charge/);
		await assert.rejects(localEmbedder({ load, guard: { commitCharge: () => 0.1, buildRunning: () => true } }).embed(["a"]), /build is running/);
		assert.throws(() => assertFit({ commitCharge: () => 0.81, buildRunning: () => false }), /81%/);
		assert.equal(loaded, 1);
	});
});

describe("curation verdicts", () => {
	it("a failing or unlisted answer yields nothing; the newest verdict wins", () => {
		assert.deepEqual(parseQuality({ verdicts: [{ name: "nope", verdict: "drop", reason: "x" }] }, new Set(["a"]), new Set(["a"])), []);
		assert.deepEqual(parseHomonyms(undefined, new Set(["a"])), []);
		const c = curationFrom([{ kind: "quality", name: "a", verdict: "drop" }, { kind: "quality", name: "a", verdict: "keep" }]);
		assert.equal(c.dropped.has("a"), false);
	});
});

describe("near-duplicates", () => {
	const g = new Map<string, Gloss>();
	const nm = ["cspace", "cspace representation", "vertex", "vertex shader", "vector (cg)", "vector (mb)", "unrelated"];
	const vs = [[1, 0, 0], [1, 0.01, 0], [0, 1, 0], [0, 0.99, 0.1], [0, 0, 1], [0, 0.01, 1], [0.6, 0.6, 0.5]].map(normalize);
	it("candidates: one name inside the other, or near-identical vectors; split homonyms never; judged ones skipped", () => {
		const p = dupCandidates(nm, vs).map((x) => `${x.a}|${x.b}`).sort();
		assert.deepEqual(p, ["cspace|cspace representation", "vertex|vertex shader"]);
		assert.equal(dupCandidates(nm, vs, { skip: new Set([dupKey("cspace", "cspace representation")]) }).length, 1);
	});
	it("prompts carry the pairs; the parser keeps one verdict per asked pair; the shorter name stays", () => {
		const ps = dupPrompts([{ a: "cspace", b: "cspace representation", sim: 1 }, { a: "vertex", b: "vertex shader", sim: 0.9 }], g);
		assert.equal(ps.length, 1);
		const v = parseDup({ verdicts: [{ n: 1, same: true }, { n: 2, same: false }, { n: 7, same: true }, { n: 1, same: false }] }, ps[0]!.pairs!);
		assert.deepEqual(v.map((x) => x.same), [false, false]);
		assert.deepEqual(keepOf("cspace representation", "cspace"), ["cspace", "cspace representation"]);
	});
	it("a dup verdict folds the longer name into the shorter; a judged pair is remembered", () => {
		const c = curationFrom([{ kind: "dup", name: "cspace representation", other: "cspace", same: true }, { kind: "dup", name: "vertex shader", other: "vertex", same: false }]);
		assert.equal(c.merged.get("cspace representation"), "cspace");
		assert.equal(c.merged.has("vertex shader"), false);
		assert.ok(c.judged.dup.has(dupKey("vertex", "vertex shader")));
	});
	it("distinct glosses: a sentence naming two terms goes to the one with no other choice", () => {
		const m = distinctGlosses(new Map([["a", [{ text: "A and B are shapes" }, { text: "A alone" }]], ["b", [{ text: "A and B are shapes" }]]]));
		assert.equal(m.get("b")!.text, "A and B are shapes");
		assert.equal(m.get("a")!.text, "A alone");
	});
});

describe("written meanings", () => {
	const items = Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, passages: i % 2 ? [{ course: "CG", text: `slide ${i}` }] : [] }));
	it("prompts hold about 25 concepts, skip glossed ones, mark a missing passage", () => {
		const ps = glossPrompts(items, new Set(["c0"]));
		assert.equal(ps.length, 2);
		assert.equal(ps[0]!.names.length, 25);
		assert.ok(ps[0]!.prompt.includes("(no passage)"));
		assert.equal(glossPrompts(items, new Set(items.map((i) => i.name))).length, 0);
	});
	it("the parser keeps only listed names with a real definition; grounded false is model-written", () => {
		const l = parseGloss({ glosses: [
			{ name: "c1", gloss: "A shader is a small program that runs on the GPU.", grounded: true },
			{ name: "c2", gloss: "c2", grounded: true },
			{ name: "zz", gloss: "Not asked about at all, so ignored.", grounded: true },
			{ name: "c3", gloss: "An actuator is the mechanism that drives a joint.", grounded: false },
		] }, new Set(["c1", "c2", "c3"]));
		assert.deepEqual(l.map((x) => [x.name, x.source]), [["c1", "passages"], ["c3", "model"]]);
	});
	it("curation keeps the written meaning; a reset dup line undoes a merge and asks again", () => {
		const c = curationFrom([
			{ kind: "gloss", name: "a", text: "A thing that does something.", source: "model" },
			{ kind: "dup", name: "language semantics", other: "semantics", same: true },
			{ kind: "dup", name: "language semantics", other: "semantics", same: false, reset: true },
		]);
		assert.equal(c.glosses.get("a")!.source, "model");
		assert.ok(c.judged.gloss.has("a"));
		assert.equal(c.merged.has("language semantics"), false);
		assert.equal(c.judged.dup.has(dupKey("language semantics", "semantics")), false);
	});
});

describe("related is not the same", () => {
	const different: [string, string][] = [["collision avoidance", "obstacle avoidance"], ["relational graph", "topological map"], ["carrot point", "goal point"], ["short term perception map", "local occupancy grid"]];
	it("the dup question names these four pairs as different, and demands the same content, not just related", () => {
		for (const [a, b] of different) assert.ok(DUP_SYSTEM.includes(`'${a}' and '${b}'`), `${a} | ${b}`);
		assert.ok(/SAME thing/.test(DUP_SYSTEM) && /Related is not the same/.test(DUP_SYSTEM));
	});
	it("a later different verdict undoes the merge, and the pair stays judged so it is not asked again", () => {
		const lines = different.flatMap(([a, b]) => [{ kind: "dup" as const, name: a, other: b, same: true }, { kind: "dup" as const, name: a, other: b, same: false }]);
		const c = curationFrom(lines);
		for (const [a, b] of different) {
			assert.equal(c.merged.has(a), false);
			assert.ok(c.judged.dup.has(dupKey(a, b)));
		}
		const left = dupCandidates(different.flat(), different.flat().map((_, i) => normalize([1, i * 0.001])), { skip: c.judged.dup }).map((p) => dupKey(p.a, p.b));
		for (const [a, b] of different) assert.equal(left.includes(dupKey(a, b)), false);
	});
});

describe("links are asked once and in order n", () => {
	const names = Array.from({ length: 24 }, (_, i) => `c${i}`);
	const vecs = names.map((_, i) => normalize([1, Math.sin(i), Math.cos(i * 2), (i % 5) * 0.3]));
	const course = (ns: string[]) => new Map(ns.map((n, i) => [n, i % 2 ? "x" : "y"]));
	it("pairId and pairKey are the same key, so a judged pair is found whichever module wrote it", () => {
		assert.equal(pairId("b", "a"), pairKey("a", "b"));
		const c = curationFrom([{ kind: "pair", name: "b", other: "a" }]);
		assert.ok(c.judged.pair.has(pairKey("a", "b")));
	});
	it("a second run asks nothing: every answered pair is skipped", () => {
		const first = candidatePairs(names, vecs, course(names), { z: 0.5 });
		assert.ok(first.length > 5);
		const judged = new Set(first.map((p) => pairKey(p.a, p.b)));
		assert.deepEqual(candidatePairs(names, vecs, course(names), { z: 0.5, skip: judged }), []);
	});
	it("one added document asks only pairs that include one of its new concepts", () => {
		const old = names.slice(0, 20), all = names;
		const before = candidatePairs(old, vecs.slice(0, 20), course(old), { z: 0.5 });
		const judged = new Set(before.map((p) => pairKey(p.a, p.b)));
		const fresh = new Set(names.slice(20));
		const next = candidatePairs(all, vecs, course(all), { z: 0.5, skip: judged, fresh });
		assert.ok(next.length > 0);
		assert.ok(next.every((p) => fresh.has(p.a) || fresh.has(p.b)));
		assert.ok(next.every((p) => !judged.has(pairKey(p.a, p.b))));
	});
	it("a needs verdict names the prerequisite and says why; without a direction or a reason it is not written", () => {
		const pairs: [string, string][] = [["gpu", "shader"], ["shader", "gpu"], ["x", "y"], ["m", "n"], ["leaf", "tree"]];
		const v = parsePairs({ verdicts: [
			{ n: 1, type: "needs", direction: "first-is-prerequisite", how: "A shader runs on the GPU, so the GPU comes first." },
			{ n: 2, type: "needs", direction: "second-is-prerequisite", how: "A shader runs on the GPU, so the GPU comes first." },
			{ n: 3, type: "needs", how: "No direction was given, so this is dropped." },
			{ n: 4, type: "needs", direction: "first-is-prerequisite", how: "short" },
			{ n: 5, type: "part-of", direction: "first-is-inside", how: "A leaf is part of a tree structure." },
		] }, pairs);
		assert.deepEqual(v.map((x) => [x.type, x.a, x.b]), [["needs", "gpu", "shader"], ["needs", "gpu", "shader"], ["part-of", "leaf", "tree"]]);
		assert.ok(v.every((x) => x.how.length >= 12));
	});
});

describe("language of a gloss", () => {
	it("tells Swedish text from English without a model", async () => {
		const { isSwedishText } = await import("../src/core/concept-curation.ts");
		const sv = new Map([["och", 0.03], ["som", 0.01], ["används", 0.002], ["för", 0.01]]);
		const en = new Map([["and", 0.03], ["the", 0.05], ["used", 0.002], ["for", 0.01]]);
		const freq = { sv: (w: string) => sv.get(w) ?? 0, en: (w: string) => en.get(w) ?? 0 };
		assert.equal(isSwedishText("Metod som används för att räkna ut en bana", freq), true);
		assert.equal(isSwedishText("A method used for the path and the cost", freq), false);
	});
});

describe("English beside a foreign concept name (rule 43)", () => {
	const sv = new Map([["begriplighet", 0.0001]]);
	const en = new Map([["mobil", 0], ["robot", 0.0002], ["timer", 0.0001]]);
	const freq = { sv: (w: string) => sv.get(w) ?? 0, en: (w: string) => en.get(w) ?? 0 };
	it("needsEnglish: Swedish letters, Swedish words, else the language of its documents", async () => {
		const { needsEnglish } = await import("../src/core/concept-curation.ts");
		assert.equal(needsEnglish("konstruktiv länkning", ["en"], freq), true);
		assert.equal(needsEnglish("begriplighet", ["en"], freq), true);
		assert.equal(needsEnglish("mobile robot", ["en"], freq), false);
		assert.equal(needsEnglish("hanterbarhet", ["sv", "sv", "en"], freq), true);
		assert.equal(needsEnglish("hanterbarhet", ["en", "en", "sv"], freq), false);
	});
	it("parses the answers, drops the name echoed back, and records a judged-empty line so it is not asked again", async () => {
		const { parseEnglish, englishPrompts, curationFrom } = await import("../src/core/concept-curation.ts");
		const lines = parseEnglish({ terms: [{ name: "begriplighet", english: " comprehensibility " }, { name: "timer", english: "timer" }, { name: "other", english: "x" }] }, new Set(["begriplighet", "timer"]));
		const respelled = parseEnglish({ terms: [{ name: "inter process communication", english: "inter-process communication" }, { name: "timer precision tprec", english: "timer precision" }] }, new Set(["inter process communication", "timer precision tprec"]));
		assert.deepEqual(respelled.map((l) => l.text), ["", ""]);
		assert.deepEqual(lines.map((l) => [l.name, l.text]), [["begriplighet", "comprehensibility"], ["timer", ""]]);
		const cur = curationFrom(lines);
		assert.equal(cur.english.get("begriplighet"), "comprehensibility");
		assert.equal(cur.english.has("timer"), false);
		assert.equal(englishPrompts(["begriplighet", "timer", "ny"], cur.judged.en).flatMap((p) => p.names).join(), "ny");
	});
	it("names that are Object.prototype keys do not break the record", async () => {
		const { curationFrom } = await import("../src/core/concept-curation.ts");
		assert.equal(curationFrom([{ kind: "en", name: "constructor", text: "builder" }]).english.get("constructor"), "builder");
	});
});

describe("tree runs save their placements", () => {
	it("saves after a run with nothing to name (newcomers placed without a model call) and after partial success; not when all failed", async () => {
		const { treeRunSaves } = await import("../src/server/concept-curation.ts");
		assert.equal(treeRunSaves({ asked: 0, failed: 0 }), true);
		assert.equal(treeRunSaves({ asked: 3, failed: 1 }), true);
		assert.equal(treeRunSaves({ asked: 2, failed: 2 }), false);
	});
});

describe("which name a merge keeps", () => {
	it("the model's keep wins; without it the shorter; a newer verdict the other way flips the kept name; a newer 'different' undoes either direction", () => {
		const pairs: [string, string][] = [["lookup table", "lut"], ["memory bandwidth", "bandwidth"]];
		const v = parseDup({ verdicts: [{ n: 1, same: true, keep: "first" }, { n: 2, same: false }] }, pairs);
		assert.equal(v[0]!.keep, "first");
		assert.equal(v[1]!.keep, undefined);
		assert.deepEqual(keepOf("lookup table", "lut"), ["lut", "lookup table"]);
		const flip = curationFrom([
			{ kind: "dup", name: "lookup table", other: "lut", same: true },
			{ kind: "dup", name: "lut", other: "lookup table", same: true },
		]);
		assert.equal(flip.merged.get("lut"), "lookup table");
		assert.equal(flip.merged.has("lookup table"), false);
		const undo = curationFrom([
			{ kind: "dup", name: "random graph", other: "rrg", same: true },
			{ kind: "dup", name: "rrg", other: "random graph", same: false },
		]);
		assert.equal(undo.merged.size, 0);
	});
});
