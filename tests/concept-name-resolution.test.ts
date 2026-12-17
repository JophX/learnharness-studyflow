import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

if (!process.env.LH_DATA_DIR) process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-name-res-"));
const { resolverFor, headMatch, isKindOf } = await import("../src/store/concepts.ts");
const { extractConcepts } = await import("../src/core/concept-extract.ts");
const { singularEn } = await import("../src/core/study-text.ts");
const { nearest, clearlyNearest, sameHead } = await import("../src/server/name-settle.ts");

const course = ["tiling", "prefetching", "associative cache", "padding", "cache conflict", "eviction policy", "cache", "parallel arrays", "multi level cache hierarchy", "cache hierarchy"]
	.map((name) => ({ name, keys: [name], aliases: [] as string[], folders: ["prestanda"] }));

describe("a name is merged by its meaning, never by shared words alone (gap 12)", () => {
	const resolve = resolverFor(course);
	it("a kind of a concept is a concept of its own: the head match only proposes", () => {
		assert.equal(resolve("loop tiling"), "loop tiling");
		assert.equal(resolve("hardware prefetching"), "hardware prefetching");
		assert.equal(resolve("set associative cache"), "set associative cache");
		assert.equal(headMatch("loop tiling", course), "tiling", "the proposal the meaning match may weigh");
		assert.equal(headMatch("set associative cache", course), "associative cache", "the longest run is the proposal");
	});
	it("live, 12 Nov: 'scaling matrix' and 'translation matrix' never land on 'matrix'", () => {
		const cg = [{ name: "matrix", keys: ["matrix"], aliases: ["matrices"], folders: ["cg", "linalg"] }];
		for (const folder of [undefined, "cg"]) {
			const r = resolverFor(cg, folder ? { folder } : {});
			assert.equal(r("scaling matrix"), "scaling matrix");
			assert.equal(r("translation matrix"), "translation matrix");
			assert.equal(r("matrices"), "matrix", "the same word in another form is the same concept");
		}
		assert.equal(isKindOf("scaling matrix", "matrix"), true);
		assert.equal(isKindOf("replacement policy", "eviction policy"), false);
		assert.equal(isKindOf("matrix", "matrix"), false);
	});
	it("live, 12 Nov: CG's 'materials' never lands on MATRIS's own copy 'material (matris)'", () => {
		const split = [{ name: "material (matris)", keys: ["material matris", "material"], aliases: ["materials"], folders: ["matris"] }];
		assert.equal(resolverFor(split, { folder: "cg" })("materials"), "materials");
		assert.equal(resolverFor(split)("materials"), "materials", "nor from no course at all");
		assert.equal(resolverFor(split, { folder: "matris" })("materials"), "material (matris)", "inside its own course the bare name means it");
		assert.equal(resolverFor(split, { folder: "cg" })("material (matris)"), "material (matris)", "its exact name still reaches it");
	});
	it("an old decision that put a kind onto its head is read as never made", () => {
		const r = resolverFor([{ name: "matrix", folders: [] }], { decided: (n) => (n === "scaling matrix" ? "matrix" : undefined) });
		assert.equal(r("scaling matrix"), "scaling matrix");
	});
	it("a name headed by something else does not join: the head is the word before 'of'", () => {
		assert.equal(resolve("struct of arrays"), "struct of arrays");
		assert.equal(resolve("cache of results"), "cache of results");
	});
	it("two concepts tied on length make the proposal ambiguous", () => {
		assert.equal(headMatch("loop tiling", [{ name: "x", aliases: ["tiling"] }, { name: "y", aliases: ["tiling"] }]), undefined);
	});
	it("outside concepts and unrelated names stay free, in one form", () => {
		for (const n of ["python", "c++", "git", "kubernetes", "gradient descent"]) assert.equal(resolve(n), n);
		assert.equal(resolve("  Python "), "python");
	});
	it("a folder narrows the proposal to that course's concepts", () => {
		const two = [{ name: "tiling", folders: ["prestanda"] }, { name: "prefetching", folders: ["other"] }];
		assert.equal(headMatch("loop tiling", two, "prestanda"), "tiling");
		assert.equal(headMatch("hardware prefetching", two, "prestanda"), undefined);
	});
	it("a name settled by meaning (the cache file) is used, but only when its concept exists", () => {
		const settled = new Map([["replacement policy", "eviction policy"], ["ghost", "not a concept"]]);
		const r = resolverFor(course, { decided: (n) => settled.get(n) });
		assert.equal(r("replacement policy"), "eviction policy");
		assert.equal(r("ghost"), "ghost");
	});
});

describe("the meaning match", () => {
	const unit = (x: number[]) => { const n = Math.hypot(...x); return x.map((v) => v / n); };
	const rnd = (n: number) => { const x = Math.sin(n * 12.9898) * 43758.5453; return (x - Math.floor(x)) - 0.5; };
	const field: Record<string, number[]> = { a: unit([1, 0, 0, 0]), b: unit([0, 1, 0, 0]), c: unit([0, 0, 1, 0]), d: unit([0, 0, 0, 1]), e: unit([1, 1, 1, 1]) };
	it("takes a name only when it is clearly ahead of the field", () => {
		assert.equal(nearest(field.a!, { a: field.a!, b: field.b! }), undefined, "a field of two has no z-score worth trusting");
		const many: Record<string, number[]> = {};
		for (let i = 0; i < 40; i++) { const v = Array.from({ length: 64 }, (_, j) => rnd(i * 64 + j)); many[`c${i}`] = unit(v); }
		const near = nearest(many.c3!, many);
		assert.equal(near?.name, "c3");
		assert.equal(clearlyNearest(near), true);
		const far = nearest(unit(Array.from({ length: 64 }, (_, j) => rnd(9999 + j))), many);
		assert.equal(clearlyNearest(far), false);
	});
	it("only a name with the same head noun can join: policies yes, regression and algebra no", () => {
		assert.equal(sameHead("replacement policy", "eviction policy"), true);
		assert.equal(sameHead("cache set conflicts", "cache conflict"), true);
		assert.equal(sameHead("linear regression", "linear algebra"), false);
		assert.equal(sameHead("gradient descent", "gradient"), false);
	});
});

describe("one idea is one concept, whatever the plural", () => {
	it("'constructor' is a word, not Object()'s constructor", () => {
		assert.equal(singularEn("constructor"), "constructor");
		assert.equal(singularEn("constructors"), "constructor");
		assert.equal(singularEn("hasownproperty"), "hasownproperty");
		assert.equal(singularEn("valueof"), "valueof");
	});
	const docs = (held: string[]) => extractConcepts([
		{ id: "d", folder: "f", lang: "en" as const, sections: [
			{ id: "s1", title: "1 Caches", text: "An **associative cache** maps each block to a set. The associative cache has several ways. Associative caches trade hit time for misses. A direct mapped cache has one way; direct mapped caches conflict. The move constructor takes ownership. Move constructors are cheap." },
			{ id: "s2", title: "2 More", text: "Every associative cache is a set of lines. Many associative caches exist. A direct mapped cache is simple. Direct mapped caches are fast. The move constructor steals. Move constructors matter." },
		] },
	], { keep: held });
	for (const held of [[], ["associative caches"], ["associative cache", "associative caches", "direct mapped caches", "direct mapped cache", "move constructors", "move constructor"]]) {
		it(`one concept for singular and plural (held: ${held.length ? held.join(", ") : "nothing"})`, () => {
			const names = docs(held).concepts.map((c) => c.name);
			for (const [one, many] of [["associative cache", "associative caches"], ["direct mapped cache", "direct mapped caches"], ["move constructor", "move constructors"]] as const) {
				assert.ok(!(names.includes(one) && names.includes(many)), `${one} and ${many} are both concepts: ${names.join(" | ")}`);
				const c = docs(held).concepts.find((x) => x.name === one || x.name === many);
				if (!c) continue;
				if (held.length > 1) assert.equal(c.name, one, "the singular is the name when both are held");
				if (held.length > 1) assert.ok(c.aliases.includes(many), "the plural stays as an alias");
			}
		});
	}
	it("'-ches' plurals meet their '-che' singular and not unrelated words", () => {
		const r = extractConcepts([{ id: "d", folder: "f", lang: "en" as const, sections: [{ id: "s", title: "1", text: "A **cache** holds lines. The cache is small. Caches are fast. Many caches exist. A branch is taken. Branches are predicted. The branch unit works." }] }]);
		const names = r.concepts.map((c) => c.name);
		assert.ok(!(names.includes("cache") && names.includes("caches")), names.join("|"));
		assert.ok(!names.includes("branche"));
	});
});
