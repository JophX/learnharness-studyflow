/**
 * E12: bridges chosen by Personalized PageRank from today's concepts, the distance scorer kept behind a switch.
 * Synthetic graph: the session concept "a" (ml) reaches "zeta" (stats) by three disjoint two-step routes and
 * "aardvark" (stats) by one; "far" (stats) is four steps away, past the distance scorer's reach.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NOW as FIX_NOW, semesterMemory } from "./helpers/context-pack-fixture.ts";
import { buildContextPack, type PackConcept, type PackInput } from "../src/core/context-pack.ts";

const NOW = new Date("2026-11-05T12:00:00Z");
const link = (other: string, how: string) => ({ other, how, type: "application" as const, role: "application", source: "teacher" as const });
const edges: [string, string][] = [["a", "m1"], ["a", "m2"], ["a", "m3"], ["m1", "zeta"], ["m2", "zeta"], ["m3", "zeta"], ["m1", "aardvark"], ["m3", "n1"], ["n1", "n2"], ["n2", "far"]];
const folderOf = (n: string) => (["zeta", "aardvark", "far"].includes(n) ? ["stats"] : ["ml"]);
const mk = (list: [string, string][], tweak: (c: PackConcept) => PackConcept = (c) => c): PackConcept[] =>
	[...new Set(list.flat())].map((name) => tweak({
		name, state: "solid", folders: folderOf(name),
		links: list.filter(([x, y]) => x === name || y === name).map(([x, y]) => link(x === name ? y : x, `${x} is used for ${y}`)),
	}));
const concepts = mk(edges);
const input = (over: Partial<PackInput> = {}): PackInput => ({ purpose: "plan", now: NOW, session: { concepts: ["a"], folder: "ml" }, concepts, notes: [], folderTitles: { ml: "ML", stats: "Statistics" }, ...over });
const bridges = (p: ReturnType<typeof buildContextPack>) => p.items.filter((i) => i.part === "bridges");

describe("personalized PageRank bridges", () => {
	it("ranks the concept reached by several routes first", () => {
		const b = bridges(buildContextPack(input({ bridgeScorer: "ppr" })));
		assert.match(b[0]!.text, /"zeta"/);
		assert.match(b[0]!.why, /ppr/);
	});
	it("reaches a concept four steps away that the distance scorer cannot", () => {
		const ppr = bridges(buildContextPack(input({ bridgeScorer: "ppr", budget: 6000 }))).map((i) => i.text).join("\n");
		const old = bridges(buildContextPack(input({ bridgeScorer: "distance", budget: 6000 }))).map((i) => i.text).join("\n");
		assert.match(ppr, /"far"/);
		assert.doesNotMatch(old, /"far"/);
	});
	it("the old scorer is still there behind the switch, and picks by tie-break", () => {
		assert.match(bridges(buildContextPack(input({ bridgeScorer: "distance" })))[0]!.text, /"aardvark"/);
	});
	it("only offers concepts they can answer: a planned concept is never a bridge", () => {
		const planned = concepts.map((c) => (c.name === "zeta" ? { ...c, state: "planned" as const } : c));
		const b = bridges(buildContextPack(input({ bridgeScorer: "ppr", concepts: planned }))).map((i) => i.text).join("\n");
		assert.doesNotMatch(b, /"zeta"/);
	});
	it("prefers a concept that is due soon, all else equal", () => {
		const one = mk(edges.filter(([x, y]) => !(y === "zeta" && x !== "m1")), (c) => (c.name === "aardvark" ? { ...c, review: { due: new Date(NOW.getTime() + 86_400_000).toISOString() } } : c));
		assert.match(bridges(buildContextPack(input({ bridgeScorer: "ppr", concepts: one })))[0]!.text, /"aardvark"/);
	});
	it("is deterministic and defaults to PPR", () => {
		const a = buildContextPack(input());
		const b = buildContextPack(input({ concepts: [...concepts].reverse() }));
		assert.equal(a.text, b.text);
		assert.equal(a.text, buildContextPack(input({ bridgeScorer: "ppr" })).text);
	});
	it("one idea under two names is one bridge (stability and stabilitet)", () => {
		const mem = semesterMemory();
		const p = buildContextPack({ purpose: "lesson", now: FIX_NOW, session: { concepts: ["gradient descent", "learning rate"], folder: "machine-learning" }, concepts: mem.concepts, notes: mem.notes, folderTitles: mem.folderTitles, bridgeScorer: "ppr" });
		const text = bridges(p).map((i) => i.text).join(" ");
		assert.match(text, /"stability"/);
		assert.doesNotMatch(text, /(and|reaches) "stabilitet"/);
	});
	it("a planned concept stays a bridge when the learner wrote the link themselves, and says so", () => {
		const own = (src: "you" | "teacher") => concepts.map((c) => (c.name === "zeta" ? { ...c, state: "planned" as const, links: [{ ...c.links[0]!, source: src }, ...c.links.slice(1)] } : c));
		const text = (src: "you" | "teacher") => bridges(buildContextPack(input({ bridgeScorer: "ppr", concepts: own(src) }))).map((i) => i.text).join(" | ");
		assert.match(text("you"), /"zeta"[^|]*a link you wrote yourself/);
		assert.doesNotMatch(text("teacher"), /"zeta"/);
	});
	it("the pack says which scorer ran", () => {
		assert.equal(buildContextPack(input()).scorer, "ppr");
		assert.equal(buildContextPack(input({ bridgeScorer: "distance" })).scorer, "distance");
	});
});
