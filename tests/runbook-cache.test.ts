/** G22 (docs/LESSON_ARCHITECTURE.md 8.3): same inputs give 0 planner calls; a material change gives 1; a prompt bump is lazy; changed dates give 0. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import type { runSubmitAgent } from "../src/agent/subagents/submit-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { PROMPT_VERSION } from "../src/server/lesson-plan/evidence.ts";
import { prepareRunbook, resetLessonPlanState } from "../src/server/lesson-plan/index.ts";
import { inputKey, readRunbookIndex, usableRunbook } from "../src/store/runbooks.ts";

const { ensureFolder, updateFolderMeta } = await import("../src/store/folders.ts");

const good = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const engine = { model: { provider: "test", id: "faux-opus" }, streamFn: (() => { throw new Error("never called"); }) as never } as unknown as PiEngine;
const probe = async () => ({ ok: false, out: "" });
let calls = 0;
const agent = (async (opts: { fill: (i: unknown) => unknown; validate: (v: unknown) => string | null }) => {
	calls++;
	const v = opts.fill({ runbook: good() });
	const problem = opts.validate(v);
	if (problem) throw new Error(problem);
	return v;
}) as unknown as typeof runSubmitAgent;

describe("the runbook cache (G22)", () => {
	it("0 calls for the same inputs or a moved date; 1 for new material; a prompt bump marks nothing until the lesson is asked for again", async () => {
		resetLessonPlanState();
		const slug = ensureFolder("Cache Course");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cache-"));
		fs.mkdirSync(path.join(dir, "workshops", "ws1", "shaders"), { recursive: true });
		fs.writeFileSync(path.join(dir, "workshops", "ws1", "shaders", "vshader.glsl"), "// once per vertex\n");
		const ask = () => prepareRunbook({ course: slug, lesson: "t-cache", title: "OpenGL pipeline and GLFW", topic: "OpenGL pipeline", searchRoots: [], extraRoots: [dir], probe: probe as never, engine, submitAgent: agent });

		const first = await ask();
		assert.equal(first.status, "generated", first.status === "failed" ? first.error + first.problems.join("|") : "");
		assert.equal(calls, 1);
		assert.equal((await ask()).status, "cached");
		assert.equal(calls, 1, "the same inputs: 0 calls");

		updateFolderMeta(slug, { examDate: "2027-01-12", examSource: "studyflow" });
		assert.equal((await ask()).status, "cached");
		updateFolderMeta(slug, { examDate: "2027-03-30", examSource: "studyflow" });
		assert.equal((await ask()).status, "cached");
		assert.equal(calls, 1, "a block or exam moved in StudyFlow regenerates nothing");
		const deadlines = fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "runbooks", slug, "t-cache.evidence", "deadlines.md"), "utf8");
		assert.match(deadlines, /2027-03-30/, "the date is still in the evidence, for ordering");

		fs.writeFileSync(path.join(dir, "workshops", "Makefile"), "checkpoint_run:\n\t./run\n");
		assert.equal((await ask()).status, "generated");
		assert.equal(calls, 2, "new course material: 1 call");

		// A prompt bump: the key differs, but nothing is rebuilt or marked until the lesson is next prepared; the old plan stays usable.
		const base = { kitVersion: 0, materialDigest: {}, learnerBands: {}, openMisconceptions: [], machineDigest: "m", minutesBucket: 45 as const };
		assert.notEqual(inputKey({ ...base, promptVersion: PROMPT_VERSION }), inputKey({ ...base, promptVersion: PROMPT_VERSION + 1 }));
		const index = path.join(process.env.LH_DATA_DIR!, "runbooks", slug, "index.json");
		const idx = JSON.parse(fs.readFileSync(index, "utf8"));
		idx["t-cache"].inputKey = "made-by-an-older-prompt";
		fs.writeFileSync(index, JSON.stringify(idx));
		assert.ok(usableRunbook(slug, "t-cache"), "the lesson in progress keeps the version it has");
		assert.equal(calls, 2, "reading costs nothing");
		assert.equal((await ask()).status, "generated");
		assert.equal(calls, 3, "asked for again: rebuilt once");
		assert.equal(readRunbookIndex(slug)["t-cache"]!.status, "ready");
	});
});
