/** A name shared by two courses is one concept only once the homonym pass said "same"; until judged it is course-local. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Its own data folder: it adds documents, which other test files running on the shared folder must not see.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-homonym-guard-"));

const { curate, curationFrom, emptyCuration } = await import("../src/core/concept-curation.ts");
const { resolverFor } = await import("../src/store/concepts.ts");

const folderOf = (doc: string) => doc.split(":")[0];
const mk = (name: string, docs: string[]) => ({ name, aliases: [], keys: [name], docs: docs.map((doc) => ({ doc, score: 1 })), occurrences: docs.map((doc) => ({ doc, section: "s1", snippet: name, defines: true })) });
const lib = () => ({ concepts: [mk("pipeline", ["cpu:1", "gfx:1"]), mk("loop", ["cpu:1"])], links: [] }) as unknown as Parameters<typeof curate>[0];
const names = (cur: ReturnType<typeof emptyCuration>) => curate(lib(), folderOf, cur).concepts.map((c) => c.name).sort();

describe("homonym guard", () => {
	it("an unjudged shared name is course-local, not one concept across courses", () => {
		assert.deepEqual(names(emptyCuration()), ["loop", "pipeline (cpu)", "pipeline (gfx)"]);
	});
	it("a 'same' verdict makes it one concept again", () => {
		assert.deepEqual(names(curationFrom([{ kind: "homonym", name: "pipeline", same: true }])), ["loop", "pipeline"]);
	});
	it("a 'different' verdict splits as before", () => {
		assert.deepEqual(names(curationFrom([{ kind: "homonym", name: "pipeline", same: false }])), ["loop", "pipeline (cpu)", "pipeline (gfx)"]);
	});
	it("a reset verdict falls back to course-local", () => {
		assert.deepEqual(names(curationFrom([{ kind: "homonym", name: "pipeline", same: true }, { kind: "homonym", name: "pipeline", same: true, reset: true }])), ["loop", "pipeline (cpu)", "pipeline (gfx)"]);
	});
	it("inside a course, the bare name resolves to that course's copy (so evidence stays local)", () => {
		const cs = [{ name: "pipeline (cpu)", folders: ["cpu"] }, { name: "pipeline (gfx)", folders: ["gfx"] }, { name: "loop", folders: ["cpu"] }];
		assert.equal(resolverFor(cs, { folder: "cpu" })("pipeline"), "pipeline (cpu)");
		assert.equal(resolverFor(cs, { folder: "gfx" })("Pipeline"), "pipeline (gfx)");
		assert.equal(resolverFor(cs, { folder: "cpu" })("loop"), "loop");
	});
});

describe("automatic homonym check", () => {
	it("the plan asks only about shared names without a verdict", async () => {
		const { homonymPrompts } = await import("../src/core/concept-curation.ts");
		const cc = (name: string, folder: string) => ({ name, folder, gist: "x" });
		const concepts = [cc("pipeline", "cpu"), cc("pipeline", "gfx"), cc("frame", "cpu"), cc("frame", "gfx"), cc("loop", "cpu")];
		const asked = homonymPrompts(concepts, (f) => f, new Set(["frame"])).flatMap((p) => p.names);
		assert.deepEqual(asked, ["pipeline"]);
	});
	it("checkNewSharedNames: a fake model is asked once for the new shared name only; errors are swallowed", async () => {
		const lib = await import("../src/store/library.ts");
		const { ensureFolder } = await import("../src/store/folders.ts");
		const { checkNewSharedNames } = await import("../src/server/concept-curation.ts");
		const { loadCuration } = await import("../src/store/concept-curation.ts");
		const text = (t: string) => `# ${t}\n\nA pipeline is a chain of stages that work on different items at once. The pipeline is the central idea of this chapter. Every pipeline has stages.\n\nA pipeline stage passes its result on. The pipeline hazard stalls a pipeline.`;
		const a = ensureFolder("Cpu course"), b = ensureFolder("Gfx course");
		await lib.addPasted({ folder: a, title: "Cpu notes", text: text("Cpu") });
		await lib.addPasted({ folder: b, title: "Gfx notes", text: text("Gfx") });
		const shared = lib.rawLibraryConcepts().concepts.filter((c) => new Set(c.docs.map((d) => lib.getDoc(d.doc)?.folder)).size >= 2).map((c) => c.name);
		assert.ok(shared.includes("pipeline"), `shared: ${shared.join(",")}`);
		// A failing model leaves nothing judged (the safe default stays).
		assert.equal(await checkNewSharedNames(async () => { throw new Error("offline"); }).then((r) => r?.failed), shared.length ? 1 : undefined);
		assert.equal(loadCuration().judged.homonym.size, 0);
		const seen: string[][] = [];
		const run = await checkNewSharedNames(async (_m, p) => { seen.push(p.names); return { names: p.names.map((name) => ({ name, same: true })) }; });
		assert.ok(run && run.recorded === 0);
		assert.ok(seen.flat().includes("pipeline"));
		assert.ok(loadCuration().judged.homonym.has("pipeline"));
		// Everything judged: no new shared name, no model call.
		let calls = 0;
		assert.equal(await checkNewSharedNames(async () => { calls++; return {}; }), null);
		assert.equal(calls, 0);
	});
});
