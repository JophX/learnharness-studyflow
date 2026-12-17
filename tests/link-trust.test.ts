/** Removed links stay removed (one reader of links.jsonl), and only links with evidence are stated as facts. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-linktrust-"));
process.env.LH_DATA_DIR = DATA;
const { storedLinks } = await import("../src/store/concepts.ts");
const { conceptIndex } = await import("../src/server/learner-model.ts");
const { courseBridges, confusable, linkVouched } = await import("../src/core/link-trust.ts");
const { specificFirst, shownName } = await import("../src/core/know-check.ts");
const { guessRole } = await import("../src/core/doc-role.ts");

const file = path.join(DATA, "mind", "links.jsonl");
fs.mkdirSync(path.dirname(file), { recursive: true });
const rows = [
	{ a: "anti dependency", b: "interleaved", how: "x", type: "contrast", source: "claude", evidence: "suggested", at: "1" },
	{ a: "anti dependency", b: "interleaved", how: "", removed: true, at: "2" },
	{ a: "alpha", b: "beta", how: "x", type: "prerequisite", source: "claude", at: "1" },
	{ a: "gamma", b: "delta", how: "x", type: "related", source: "teacher", at: "1" },
	{ a: "delta", b: "gamma", how: "", type: "related", removed: true, at: "2" },
	{ a: "back", b: "again", how: "x", type: "contrast", source: "teacher", at: "1" },
	{ a: "again", b: "back", how: "", removed: true, at: "2" },
	{ a: "back", b: "again", how: "re-added", type: "contrast", source: "teacher", at: "3" },
];
fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("links.jsonl has one reader that applies tombstones", () => {
	it("a tombstone without a type hides the pair whatever its type or order", () => {
		const live = storedLinks().filter((l) => !l.removed).map((l) => [l.a, l.b].sort().join("|"));
		assert.ok(!live.includes("anti dependency|interleaved"));
		assert.ok(live.includes("alpha|beta"));
	});
	it("a typed tombstone hides that type; a later link stands again", () => {
		const live = storedLinks().filter((l) => !l.removed).map((l) => [l.a, l.b].sort().join("|"));
		assert.ok(!live.includes("delta|gamma"));
		assert.ok(live.includes("again|back"));
	});
	it("the concept index never carries a tombstoned pair", () => {
		const idx = conceptIndex([]);
		assert.equal(idx.get("anti dependency")?.links.some((l) => l.other === "interleaved") ?? false, false);
		assert.equal(idx.get("interleaved")?.links.some((l) => l.other === "anti dependency") ?? false, false);
		assert.equal(idx.get("gamma")?.links.some((l) => l.other === "delta") ?? false, false);
		assert.ok(idx.get("back")?.links.some((l) => l.other === "again"));
	});
});

describe("only links with evidence are stated", () => {
	it("a suggested link needs both ends held; statistical never", () => {
		assert.equal(linkVouched({ evidence: "suggested" }, "learning", "solid"), false);
		assert.equal(linkVouched({ evidence: "suggested" }, "solid", "solid"), true);
		assert.equal(linkVouched({ evidence: "statistical" }, "solid", "solid"), false);
		assert.equal(linkVouched({ source: "teacher" }, "planned", "planned"), true);
		assert.equal(linkVouched({ source: "text", role: "leads-to" }, "solid", "solid"), false, "a name-in-name match is not evidence");
		assert.equal(linkVouched({ source: "text", role: "same-as" }, "planned", "planned"), true);
		assert.equal(linkVouched({ source: "claude" }, "planned", "planned"), true);
	});
	const c = (name: string, folders: string[], links: { other: string; role?: string; evidence?: string; source?: string }[], state: "solid" | "planned" = "planned") => ({ name, state, folders, links });
	const titles: Record<string, string> = { a: "A", b: "B" };
	const view = (cs: ReturnType<typeof c>[]) => courseBridges(cs, "a", (f) => titles[f] ?? f);
	it("the course page lists no suggested link and a plain contrast is not 'vs'", () => {
		const cs = [
			c("software cache", ["a"], [{ other: "reactive", role: "uses", evidence: "suggested", source: "claude" }]),
			c("reactive", ["b"], []),
			c("memory", ["a"], [{ other: "spatial memory", role: "leads-to", evidence: "suggested" }]),
			c("spatial memory", ["b"], []),
			c("operating system", ["a"], [{ other: "robot operating system", role: "leads-to", source: "text" }]),
			c("robot operating system", ["b"], []),
			c("latency", ["a"], [{ other: "robot arm", role: "contrast", source: "teacher" }]),
			c("robot arm", ["b"], []),
			c("vector (prestanda)", ["a"], [{ other: "vector (cg)", role: "contrast", source: "teacher" }]),
			c("vector (cg)", ["b"], []),
		];
		const pairs = view(cs).flatMap((b) => b.pairs);
		assert.ok(!pairs.some((p) => /reactive|spatial|robot operating/.test(p)), pairs.join(" | "));
		assert.ok(pairs.includes("latency and robot arm"), pairs.join(" | "));
		assert.ok(pairs.includes("vector (prestanda) vs vector (cg)"), pairs.join(" | "));
	});
	it("held suggestions are listed", () => {
		const cs = [c("x1", ["a"], [{ other: "y1", role: "leads-to", evidence: "suggested" }], "solid"), c("y1", ["b"], [], "solid")];
		assert.deepEqual(view(cs).flatMap((b) => b.pairs), ["x1 leads to y1"]);
	});
	it("confusable: a shared word or alias, not mere relatedness", () => {
		assert.equal(confusable("vector (cg)", "vector (prestanda)"), true);
		assert.equal(confusable("vertex", "node", [], ["vertex"]), true);
		assert.equal(confusable("pipelining", "latency"), false);
	});
});

describe("concept list order and names", () => {
	it("specific before generic, the course suffix hidden", () => {
		const cs = [
			{ name: "memory", docs: 9, links: [] }, { name: "memory bound", docs: 2, links: [] }, { name: "vector (prestanda)", docs: 5, links: [] },
			{ name: "roofline model", docs: 1, links: [] }, { name: "constructor", docs: 4, links: [] },
		];
		const order = specificFirst(cs).map((x) => x.name);
		assert.ok(order.indexOf("memory bound") < order.indexOf("memory"), order.join());
		assert.ok(order.indexOf("roofline model") < order.indexOf("memory"));
		assert.equal(shownName("vector (prestanda)", "prestanda"), "vector");
	});
});

describe("document role", () => {
	const sec = (n: number, words: number) => Array.from({ length: n }, (_, i) => ({ title: `s${i}`, text: "word ".repeat(words) }));
	it("a compendium or one long text is course notes, not slides", () => {
		assert.equal(guessRole({ title: "compendium", fileName: "compendium.pdf", kind: "pdf", sections: sec(3, 10) }).role, "lecture_notes");
		assert.equal(guessRole({ title: "Doc", fileName: "doc.pdf", kind: "pdf", sections: sec(174, 400) }).role, "lecture_notes");
		assert.equal(guessRole({ title: "Doc", fileName: "doc.pdf", kind: "pdf", sections: sec(5, 100) }).role, null);
		assert.equal(guessRole({ title: "Deck", fileName: "deck.pptx", kind: "pptx", sections: sec(174, 400) }).role, "lecture_slides");
	});
});

describe("todayConcepts (Today's /api/concepts?today=1)", () => {
	it("sends only name, state, courses and aliases", async () => {
		const { todayConcepts } = await import("../src/server/concept-slim.ts");
		const r = todayConcepts([{ name: "x", state: "learning", lessons: [], sessions: [], notes: [{ kind: "k", said: "s" }], links: [], folders: ["f"] }], (f) => f);
		assert.deepEqual(r.concepts, [{ name: "x", state: "learning", folders: ["f"] }]);
		assert.deepEqual(r.bridges, []);
	});
});

describe("folderConcepts (a course page's /api/concepts?folder=)", () => {
	it("keeps only this course's concepts, without snippets or link explanations", async () => {
		const { folderConcepts } = await import("../src/server/concept-slim.ts");
		const mk = (name: string, folders: string[]) => ({ name, state: "learning" as const, lessons: [], sessions: [{ id: "s", title: "t" }], notes: [{ kind: "k", said: "s" }], links: [{ other: "y", how: "long text", role: "uses" as const }], folders, docs: [{ doc: "d", docTitle: "T", folder: folders[0]!, folderTitle: "F", section: "s1", sectionTitle: "S", snippet: "big", count: 1, defines: true }] });
		const r = folderConcepts([mk("x", ["a"]), mk("y", ["b"])], "a", (f) => f);
		assert.deepEqual(r.concepts.map((c) => c.name), ["x"]);
		assert.equal(r.concepts[0]!.sessions.length, 0);
		assert.equal("docs" in r.concepts[0]!, false);
		assert.deepEqual(r.concepts[0]!.rank, { docs: 1, titled: false, defined: true });
		assert.equal(r.concepts[0]!.links.length, 0, "a link outside the course's verified needs is dropped");
		const k = folderConcepts([mk("x", ["a"])], "a", (f) => f, new Set(["x"]));
		assert.equal(k.concepts[0]!.links[0]!.how, "");
		assert.equal(k.concepts[0]!.links[0]!.other, "y", "a lesson's concept keeps its links");
	});
});
