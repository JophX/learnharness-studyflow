import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { curate, curationFrom, parseRenames, renamePrompts } from "../src/core/concept-curation.ts";
import type { IndexedConcept, LibraryConcepts } from "../src/core/concept-extract.ts";

const concept = (name: string, aliases: string[] = []): IndexedConcept => ({ name, keys: [name], aliases, docs: [{ doc: "d1", score: 1 }], occurrences: [{ doc: "d1", section: "s", count: 1, defines: false, snippet: `${name} text` } as IndexedConcept["occurrences"][number]] });
const lib = (...names: string[]): LibraryConcepts => ({ concepts: names.map((n) => concept(n)), links: [{ a: names[0]!, b: names[1] ?? names[0]!, type: "related" } as LibraryConcepts["links"][number]] });
const folder = () => "c1";

describe("renaming a concept named by a symbol", () => {
	it("shows the new name, keeps the old as an alias, and carries verdicts, links and meaning over", () => {
		const cur = curationFrom([
			{ kind: "gloss", name: "xobs", text: "The obstacle region of the configuration space.", source: "passages" },
			{ kind: "rename", name: "xobs", to: "obstacle region" },
		]);
		const out = curate(lib("xobs", "path"), folder, cur);
		const c = out.concepts.find((x) => x.name === "obstacle region")!;
		assert.ok(c);
		assert.deepEqual(c.aliases, ["xobs"]);
		assert.ok(c.keys.includes("xobs"), "the old keys still find it");
		assert.equal(out.concepts.some((x) => x.name === "xobs"), false);
		assert.equal(out.links[0]!.a, "obstacle region");
		assert.equal(cur.glosses.get("obstacle region")?.text, "The obstacle region of the configuration space.");
		assert.ok(cur.judged.gloss.has("obstacle region"), "the meaning is not written again");
	});
	it("renaming onto an existing concept merges into it", () => {
		const cur = curationFrom([{ kind: "rename", name: "xobs", to: "obstacle region" }]);
		const out = curate(lib("xobs", "obstacle region"), folder, cur);
		assert.deepEqual(out.concepts.map((x) => x.name), ["obstacle region"]);
		assert.ok(out.concepts[0]!.aliases.includes("xobs"));
	});
	it("two names given the same new term end as one concept", () => {
		const cur = curationFrom([{ kind: "rename", name: "xobs", to: "obstacle region" }, { kind: "rename", name: "xo", to: "obstacle region" }]);
		const out = curate(lib("xobs", "xo"), folder, cur);
		assert.deepEqual(out.concepts.map((x) => x.name), ["obstacle region"]);
		assert.deepEqual([...out.concepts[0]!.aliases].sort(), ["xo", "xobs"]);
	});
	it("a judged-fine name (to empty) and a name the library lacks change nothing; the newest line wins", () => {
		const keep = curationFrom([{ kind: "rename", name: "vertex", to: "" }, { kind: "rename", name: "ghost", to: "spirit" }]);
		assert.deepEqual(curate(lib("vertex", "edge"), folder, keep).concepts.map((x) => x.name), ["vertex", "edge"]);
		const undone = curationFrom([{ kind: "rename", name: "xobs", to: "obstacle region" }, { kind: "rename", name: "xobs", to: "" }]);
		assert.equal(undone.renamed.size, 0);
	});
	it("a re-run asks nothing: judged names, and the new names, are not put again", () => {
		const items = [{ name: "xobs", gloss: "the obstacle region" }, { name: "vertex", gloss: "a point" }];
		assert.equal(renamePrompts(items, new Set()).length, 1);
		const cur = curationFrom([{ kind: "rename", name: "xobs", to: "obstacle region" }, { kind: "rename", name: "vertex", to: "" }]);
		assert.equal(renamePrompts(items, cur.judged.rename).length, 0);
		assert.equal(renamePrompts([{ name: "obstacle region", gloss: "x" }], cur.judged.rename).length, 0);
		const more = renamePrompts([...items, { name: "qgoal", gloss: "the goal" }], cur.judged.rename);
		assert.deepEqual(more.map((p) => p.names), [["qgoal"]]);
		assert.match(more[0]!.prompt, /qgoal :: the goal/);
	});
	it("the parser keeps only listed names with a real new term", () => {
		const listed = new Set(["xobs", "qgoal", "vertex", "numnodes"]);
		const got = parseRenames({ renames: [
			{ name: "xobs", term: "  Obstacle   Region " },
			{ name: "unlisted", term: "something real" },
			{ name: "qgoal", term: "" },
			{ name: "vertex", term: "Vertex" },
			{ name: "numnodes", term: "42" },
			{ name: "xobs", term: 7 },
		] }, listed);
		assert.deepEqual(got, [{ kind: "rename", name: "xobs", to: "obstacle region" }]);
		assert.deepEqual(parseRenames(undefined, listed), []);
		assert.deepEqual(parseRenames({ renames: [{ name: "qgoal", term: "a b c d e f" }] }, listed), []);
	});
});
