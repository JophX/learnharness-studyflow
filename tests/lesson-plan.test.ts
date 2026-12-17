/** The lesson planner (docs/LESSON_ARCHITECTURE.md 3.1-3.8): one send-back then give up, never a loop, one run at a time, cache by input key. Faux model, no network. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import type { runSubmitAgent } from "../src/agent/subagents/submit-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { BACKOFF_MS, prepareRunbook, resetLessonPlanState, type PrepareArgs } from "../src/server/lesson-plan/index.ts";
import { readRunbook, readRunbookIndex } from "../src/store/runbooks.ts";
import { writeStoredZip } from "./helpers/make-zip.ts";
import { completeRunbook, runbookShapeProblems, lessonIdForTopic } from "../src/core/runbook-shape.ts";

const good = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const engine = { model: { provider: "test", id: "faux-opus" }, streamFn: (() => { throw new Error("never called"); }) as never } as unknown as PiEngine;
const probe = async (file: string) => (/^(where|which)$/.test(file) ? { ok: false, out: "" } : { ok: false, out: "" });

const vs = Buffer.from("// once per vertex\nvoid main() {}\n");
let root = "";
const zipFile = () => path.join(root, "ws1.zip");
beforeEach(() => {
	resetLessonPlanState();
	root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lp-"));
	writeStoredZip(zipFile(), [{ name: "workshops/ws1/shaders/vshader.glsl", size: vs.length, fill: () => vs }]);
});

/** A model that submits each of `subs` in turn until the validator accepts one or the run is over; counts its own runs and overlap. */
function faux(subs: unknown[], stats = { runs: 0, active: 0, maxActive: 0, submits: 0 }) {
	const agent = (async (opts: { fill: (i: unknown) => unknown; validate: (v: unknown) => string | null; done: () => boolean; neverSubmitted: string; repair?: { apply: (i: unknown, prev: unknown) => unknown } }) => {
		stats.runs++; stats.active++; stats.maxActive = Math.max(stats.maxActive, stats.active);
		try {
			await new Promise((r) => setTimeout(r, 5));
			let last: unknown;
			for (const s of subs) {
				stats.submits++;
				// { patches } is the model fixing its last submit with the repair tool; anything else is a whole submit.
				const patching = !!s && typeof s === "object" && "patches" in (s as object);
				const v = patching ? opts.repair!.apply(s, last) : opts.fill({ runbook: s });
				if (typeof v === "string") { if (opts.done()) break; continue; }
				last = v;
				if (!opts.validate(v)) return v;
				if (opts.done()) break;
			}
			throw new Error(opts.neverSubmitted);
		} finally { stats.active--; }
	}) as unknown as typeof runSubmitAgent;
	return { agent, stats };
}
const args = (lesson: string, agent: typeof runSubmitAgent, extra: Partial<PrepareArgs> = {}): PrepareArgs => ({
	course: "cg", lesson, title: "OpenGL pipeline and GLFW", topic: "OpenGL pipeline and GLFW", searchRoots: [], extraRoots: [zipFile()], probe: probe as never, engine, submitAgent: agent, ...extra,
});
/** A plan the validator sends back: a step serves a hard part the plan does not name. */
const broken = () => { const rb = good(); rb.steps[1]!.for = "h9"; return rb; };

describe("prepareRunbook", () => {
	it("a stage-1 plan (the opening, the first step, an outline) is saved opening-ready and asked for as STAGE 1", async () => {
		const rb = good();
		const outline = rb.steps.slice(1).map((s) => ({ id: s.id, title: s.title, for: s.for, minutes: s.minutes }));
		let prompt = "";
		const inner = faux([{ ...rb, stage: "opening", steps: rb.steps.slice(0, 1), outline, endCheck: [] }]);
		const agent = ((o: { prompt: string }) => { prompt = o.prompt; return (inner.agent as unknown as (x: unknown) => unknown)(o); }) as unknown as typeof runSubmitAgent;
		const out = await prepareRunbook(args("t-stage1", agent));
		assert.equal(out.status, "generated", JSON.stringify(out));
		assert.match(prompt, /STAGE 1/);
		assert.equal(readRunbookIndex("cg")["t-stage1"]!.status, "opening-ready");
		assert.equal(readRunbook("cg", "t-stage1")!.outline!.length, 2);
	});
	it("a valid runbook is saved ready, with its provenance filled by code", async () => {
		const { agent, stats } = faux([good()]);
		const out = await prepareRunbook(args("t-one", agent));
		assert.equal(out.status, "generated");
		assert.equal(stats.runs, 1);
		const saved = readRunbook("cg", "t-one")!;
		assert.equal(saved.key, "cg/t-one");
		assert.equal(saved.lesson.id, "t-one");
		assert.equal(saved.provenance.model, "test:faux-opus");
		assert.equal(saved.provenance.effort, "high");
		assert.equal(readRunbookIndex("cg")["t-one"]!.status, "ready");
		assert.equal(readRunbookIndex("cg")["t-one"]!.inputKey, saved.provenance.inputKey);
	});

	it("a failed check is sent back once, with the problems; the second try passes", async () => {
		const { agent, stats } = faux([broken(), good()]);
		const out = await prepareRunbook(args("t-two", agent));
		assert.equal(out.status, "generated");
		assert.equal(out.status === "generated" && out.attempts, 2);
		assert.equal(stats.submits, 2);
		const log = fs.readFileSync(path.join(process.env.LH_DATA_DIR!, "runbooks", "cg", "t-two.log.jsonl"), "utf8");
		assert.match(log, /sent-back/);
		assert.match(log, /not one of the hard parts/);
	});

	it("a failed check is repaired with a patch of only the flagged fields, not a rewrite of the plan", async () => {
		const { agent, stats } = faux([broken(), { patches: [{ path: "steps", value: good().steps }] }]);
		const out = await prepareRunbook(args("t-patch", agent));
		assert.equal(out.status, "generated");
		assert.equal(out.status === "generated" && out.attempts, 2);
		assert.equal(stats.submits, 2);
		const small = good();
		small.steps[0]!.good = "";
		const fix = faux([small, { patches: [{ path: "steps.s1.good", value: "Vertex 0 reads -0.5, -0.5, 0, 1 after VERTEX; stepping vertex 1 checks it." }] }]);
		const again = await prepareRunbook(args("t-patch2", fix.agent));
		assert.equal(again.status, "generated");
		assert.equal(readRunbook("cg", "t-patch2")!.steps[0]!.good.slice(0, 8), "Vertex 0");
	});

	it("a patch to a path that does not exist is refused in words and counts toward the bound", async () => {
		const { agent } = faux([broken(), { patches: [{ path: "steps.s9.say", value: ["x"] }] }, { patches: [{ path: "steps.s9.say", value: ["x"] }] }]);
		const out = await prepareRunbook(args("t-patch3", agent));
		assert.equal(out.status, "failed");
	});

	it("three failed checks end the attempt: marked failed with the real reason, nothing saved, no further try, and a backoff after", async () => {
		const { agent, stats } = faux([broken(), broken(), broken(), good()]);
		const out = await prepareRunbook(args("t-three", agent));
		assert.equal(out.status, "failed");
		assert.match(out.status === "failed" ? out.error : "", /failed the checks 3 times: .*not one of the hard parts/);
		assert.equal(stats.submits, 3, "the good fourth one is never reached: no loop");
		assert.equal(readRunbook("cg", "t-three"), null);
		assert.equal(readRunbookIndex("cg")["t-three"]!.status, "failed");
		const again = await prepareRunbook(args("t-three", faux([good()]).agent));
		assert.equal(again.status, "backoff");
		let clock = Date.now() + BACKOFF_MS + 1;
		const later = faux([good()]);
		assert.equal((await prepareRunbook(args("t-three", later.agent, { now: () => clock }))).status, "generated");
		assert.equal(later.stats.runs, 1);
		clock += 0;
	});

	it("an unchanged input key is served from disk with no model call", async () => {
		const first = faux([good()]);
		await prepareRunbook(args("t-four", first.agent));
		const second = faux([good()]);
		const out = await prepareRunbook(args("t-four", second.agent));
		assert.equal(out.status, "cached");
		assert.equal(second.stats.runs, 0);
	});

	it("one planner run at a time across lessons; the same lesson asked twice joins the run", async () => {
		const stats = { runs: 0, active: 0, maxActive: 0, submits: 0 };
		const { agent } = faux([good()], stats);
		const [a, b, c] = await Promise.all([prepareRunbook(args("t-five", agent)), prepareRunbook(args("t-six", agent)), prepareRunbook(args("t-five", agent))]);
		assert.equal(a.status, "generated"); assert.equal(b.status, "generated"); assert.equal(c.status, "generated");
		assert.equal(stats.runs, 2, "t-five once (joined), t-six once");
		assert.equal(stats.maxActive, 1);
	});

	it("a runbook that points at a path nobody saw fails the evidence check in words", async () => {
		const bad = good();
		bad.steps[0]!.activity.where = { place: "app", path: "workshops/ws1/shaders/not-there.glsl" };
		const { agent } = faux([bad, bad]);
		const out = await prepareRunbook(args("t-eight", agent));
		assert.equal(out.status, "failed");
		assert.match(out.status === "failed" ? out.problems.join("\n") : "", /not in the evidence pack/);
	});
});

describe("the shape check", () => {
	it("completes the optional lists and names what is missing", () => {
		const rb = good() as unknown as Record<string, any>;
		delete rb.facts; delete rb.endCheck; delete rb.tieTogether; delete rb.steps[0].faq; delete rb.steps[0].check; delete rb.steps[1].say;
		assert.deepEqual(runbookShapeProblems(completeRunbook(rb)), []);
		const broke = good() as unknown as { steps: { decision: unknown }[] };
		broke.steps[0]!.decision = { what: "x", options: [{ option: "a" }] };
		assert.match(runbookShapeProblems(completeRunbook(broke)).join("\n"), /decision must be \{ what, options/);
		const noHard = good() as unknown as Record<string, unknown>;
		delete noHard.hard;
		assert.match(runbookShapeProblems(completeRunbook(noHard)).join("\n"), /"hard" must be a list of \{ id, what, why \}/);
		assert.match(runbookShapeProblems("nope").join(""), /one JSON object/);
	});
	it("names a topic's lesson", () => {
		assert.equal(lessonIdForTopic("OpenGL pipeline and GLFW"), "t-opengl-pipeline-and-glfw");
		assert.match(lessonIdForTopic("Prestanda: cachar åäö!"), /^t-prestanda-cachar-aao$/);
		assert.equal(lessonIdForTopic("???"), "t-lesson");
	});
});

describe("lab spec nudges in the plan", () => {
	it("a runbook whose lab has no nudges passes the shape; more than 3 does not; the builder brief never asks for a Try-this list", async () => {
		const rb = good();
		delete (rb.labs[0]!.spec as { nudges?: string[] }).nudges;
		assert.deepEqual(runbookShapeProblems(rb), []);
		rb.labs[0]!.spec!.nudges = ["a", "b", "c", "d"];
		assert.match(runbookShapeProblems(rb).join(" "), /nudges/);
		const { labSpecToDemoInput } = await import("../src/server/lesson-plan/demo-adapter.ts");
		const spec = { ...good().labs[0]!.spec!, nudges: ["push B past A"] };
		const brief = labSpecToDemoInput(spec).brief;
		assert.doesNotMatch(brief, /Try this/);
		assert.match(brief, /NUDGES the teacher may say in chat.*push B past A/);
		assert.doesNotMatch(labSpecToDemoInput({ ...spec, nudges: undefined }).brief, /NUDGES/);
	});
});
