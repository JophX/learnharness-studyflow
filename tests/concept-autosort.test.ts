/** New ideas sort themselves: embed, join the saved topics, and link, for the NEW concepts only; and a hand placement survives a tree run. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Its own data folder: it adds documents and curation files.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-autosort-"));

const lib = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { treeConcepts } = await import("../src/server/concept-curation.ts");
const { runConceptSort, setSortDeps, conceptSortStatus, unplacedConcepts, unlinkedConcepts } = await import("../src/server/concept-autosort.ts");
const { loadTreeState, saveTreeState, loadVectors } = await import("../src/store/concept-tree.ts");
const { addLink, storedLinks } = await import("../src/store/concepts.ts");
const { subscribe } = await import("../src/core/events.ts");
const { normalize, pairKey } = await import("../src/core/concept-tree.ts");

const TERMS = ["pipeline", "cache", "scheduler", "register", "kernel", "thread", "mutex", "semaphore", "compiler", "linker", "loader", "interrupt"];
const para = (t: string) => `# ${t}

A ${t} is the central idea of this chapter, and every ${t} has parts. The ${t} works with the machine. A ${t} stage passes its result on.

The ${t} is described next. Each ${t} has rules, and the ${t} depends on the design.`;
// One direction per term, except that kernel/thread and mutex/semaphore are near-duplicates of each other.
const dirOf = (name: string) => {
	const base = name === "thread" ? "kernel" : name === "semaphore" ? "mutex" : name;
	const v = new Array<number>(TERMS.length + 1).fill(0);
	const at = (t: string) => (TERMS.includes(t) ? TERMS.indexOf(t) : TERMS.length);
	v[at(base)] = 1;
	if (name !== base) v[at(name)] = 0.05;
	return normalize(v);
};
const fakeEmbedder = (calls: string[][]) => ({
	model: "fake@12",
	embed: async (texts: readonly string[]) => { calls.push([...texts]); return texts.map((t) => dirOf(t.split(":")[0] ?? t)); },
});

describe("automatic sorting of new ideas", () => {
	it("embeds the new, places them in the saved topics without a naming call, and asks links only about unlinked concepts, capped", async () => {
		const f = ensureFolder("Systems course");
		await lib.addPasted({ folder: f, title: "Notes A", text: TERMS.slice(0, 6).map(para).join("\n\n") });
		await lib.addPasted({ folder: f, title: "Notes B", text: TERMS.slice(6).map(para).join("\n\n") });
		const names = treeConcepts().map((c) => c.name);
		assert.ok(TERMS.every((t) => names.includes(t)), `concepts: ${names.join(",")}`);

		// A saved, named tree holding only the first concept; everything else is "not sorted yet".
		saveTreeState({ themes: [{ id: "theme:0", label: "Systems", summary: "" }], topics: [{ id: "topic:0.0", label: "Machines", summary: "", theme: "theme:0" }], home: { [names[0]!]: "topic:0.0" }, also: {} });
		// One pair already linked: neither of its ends is a candidate for the links step.
		// Both ends of the near-duplicate pair mutex/semaphore are linked to other ideas already, so that pair is not new: it must not be asked.
		addLink("mutex", "register", "already linked", "related", "claude", "suggested");
		addLink("semaphore", "linker", "already linked", "related", "claude", "suggested");
		assert.ok(unplacedConcepts().length >= names.length - 1);
		const unlinked = unlinkedConcepts(); 
		assert.ok(!unlinked.has("mutex") && !unlinked.has("semaphore") && unlinked.has("kernel") && unlinked.has("thread"));

		const embeds: string[][] = [], asked: { mode: string; names: string[]; pairs: [string, string][] }[] = [];
		const events: string[] = [];
		const off = subscribe((e) => events.push(e.type));
		setSortDeps({
			embedder: fakeEmbedder(embeds), room: async () => true,
			ask: async (mode, p) => { asked.push({ mode, names: p.names, pairs: p.pairs ?? [] }); return mode === "links" ? { verdicts: (p.pairs ?? []).map((_, i) => ({ n: i + 1, type: "related", how: "they go together" })) } : {}; },
		});
		try {
			const last = await runConceptSort({ linkPrompts: 1 });
			assert.ok(last && last.embedded === names.length, "every concept without a vector was embedded, once");
			assert.equal(embeds.length, 1);
			assert.equal(Object.keys(loadVectors()).length, names.length);
			// Newcomers joined the saved topic: nothing left unplaced, and the model was never asked to name anything.
			assert.equal(unplacedConcepts().length, 0);
			assert.ok(last.placed >= names.length - 1);
			assert.equal(asked.filter((a) => a.mode === "tree").length, 0);
			assert.ok(loadTreeState()!.topics.length === 1, "the saved structure was kept");
			// Links: capped at one prompt, and only pairs that include an unlinked concept.
			const linkAsks = asked.filter((a) => a.mode === "links");
			assert.equal(linkAsks.length, 1, "links were asked, capped at one prompt");
			for (const a of linkAsks) for (const [x, y] of a.pairs) assert.ok(unlinked.has(x) || unlinked.has(y), `pair ${x} / ${y} touches an unlinked concept`);
			const pairs = linkAsks.flatMap((a) => a.pairs).map(([x, y]) => pairKey(x, y));
			assert.ok(pairs.includes(pairKey("kernel", "thread")), "the new, unlinked near-duplicates were asked");
			assert.ok(!pairs.includes(pairKey("mutex", "semaphore")), "a pair of already-linked ideas was not asked");
			assert.ok(events.includes("chats-changed"), "the open map is told to reload");
			assert.equal(conceptSortStatus().running, false);

			// A second pass has nothing to embed or place.
			const again = await runConceptSort({ linkPrompts: 1 });
			assert.equal(again?.embedded, 0);
			assert.equal(embeds.length, 1, "no concept is embedded twice");
			assert.ok(storedLinks().length >= 1);
		} finally { off(); setSortDeps(null); }
	});

	it("a pass with nothing stale never calls the embedder, so a broken one cannot fail it", async () => {
		setSortDeps({ embedder: { model: "fake@12", embed: async () => { throw new Error("offline"); } }, room: async () => true, ask: async () => ({}) });
		try {
			const r = await runConceptSort({});
			assert.ok(r);
			assert.equal(conceptSortStatus().error, undefined);
		} finally { setSortDeps(null); }
	});
});

describe("a hand placement", () => {
	it("survives tree runs and a topic split, and goes back to clustering when released", async () => {
		const { buildStructure, placeByHand, SPLIT_AT } = await import("../src/core/concept-tree.ts");
		const n = Array.from({ length: SPLIT_AT + 6 }, (_, i) => `c${i}`);
		const v = n.map((_, i) => normalize([i < 15 ? 1 : 0.2, i < 15 ? 0.1 : 1, (i % 5) * 0.01, 0]));
		const base = { themes: [{ id: "theme:0", label: "A", summary: "" }, { id: "theme:1", label: "B", summary: "" }], topics: [{ id: "topic:0.0", label: "A1", summary: "", theme: "theme:0" }, { id: "topic:1.0", label: "B1", summary: "", theme: "theme:1" }], home: Object.fromEntries(n.map((x) => [x, "topic:0.0"])) as Record<string, string>, also: {} };
		base.home.c20 = "topic:1.0";
		assert.equal(placeByHand(base, "c3", "topic:nope"), false);
		assert.equal(placeByHand(base, "c3", "topic:1.0"), true);
		assert.equal(base.home.c3, "topic:1.0");
		// The next run would cluster c3 with the big topic (its vector says so); the hand placement wins, also through the split.
		const next = buildStructure(n, v, base);
		assert.equal(next.home.c3, "topic:1.0");
		assert.equal(next.manual?.c3, "topic:1.0");
		assert.ok(next.topics.length >= 3, "the over-full topic was split");
		// A concept with no vector yet keeps its hand placement too.
		const solo = { ...base, home: {}, manual: { ghost: "topic:1.0" } };
		assert.equal(buildStructure(n, v, solo).home.ghost, "topic:1.0");
		// Released: back to clustering. A vanished topic forgets the placement.
		placeByHand(next, "c3", null);
		assert.equal(next.manual, undefined);
		const gone = buildStructure(n, v, { ...base, manual: { c3: "topic:gone" } });
		assert.equal(gone.manual, undefined);
	});

	it("is saved in tree.json by placeConcept and refused for an unknown topic", async () => {
		const { placeConcept } = await import("../src/server/concept-curation.ts");
		const s = loadTreeState()!;
		s.topics.push({ id: "topic:9.9", label: "Elsewhere", summary: "", theme: "theme:0" });
		saveTreeState(s);
		const name = treeConcepts()[1]!.name;
		assert.equal(placeConcept(name, "topic:missing"), false);
		assert.equal(placeConcept(name, "topic:9.9"), true);
		assert.equal(loadTreeState()!.manual?.[name], "topic:9.9");
		assert.equal(loadTreeState()!.home[name], "topic:9.9");
	});
});
