/**
 * StudyFlow owns the parts it already holds: the planner sees them (evidence), a module may name the part it covers
 * (studyflowPart, checked by the plan rules), and the preview/apply links such a module to that part and writes only
 * the modules with no match. A synthetic passport stands in for a real course: one exam item with parts (one done), one assignment.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sf-link-"));
process.env.LH_DATA_DIR = DATA;
const { ensureFolder, updateFolderMeta, getPlan } = await import("../src/store/folders.ts");
const { planProblems } = await import("../src/core/plan-rules.ts");
const { skeletonProblems, splitPlan } = await import("../src/core/plan-parts.ts");
const { partsOfPassport, passportPatchOf } = await import("../src/core/passport-patch.ts");
const { readStudyflowParts, studyflowPartsEvidence, planEvidence } = await import("../src/server/course-setup/plan.ts");
const { planReplies } = await import("./plan-calls.ts");
const setup = await import("../src/server/course-setup/index.ts");
type CoursePlan = import("../src/core/contracts/course-plan.ts").CoursePlan;
type Deps = import("../src/server/course-setup/index.ts").SetupDeps;
type ExistingPart = import("../src/core/passport-patch.ts").ExistingPart;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

/** The shape get_passports returns for `passport`, with made-up content. */
const passport = () => ({
	id: "LA1", name: "Linear algebra", kind: "course", children: [
		{ id: "written_exam", name: "Written exam", kind: "exam", origin: "ingest", children: [
			{ id: "we_vectors", name: "Study vectors and dot products", kind: "part", origin: "ai", state: "done", estimate: { hours: 6, source: "ai" }, children: [] },
			{ id: "we_matrices", name: "Study matrices", kind: "part", origin: "ai", state: "not_started", dueBy: new Date(2026, 11, 1).getTime(), estimate: { hours: 5 }, children: [] },
			{ id: "we_old_exams", name: "Work through previous exam problems", kind: "part", origin: "ai", state: "not_started", estimate: { hours: 10 }, children: [] },
		] },
		{ id: "assignment", name: "Assignment", kind: "assignment", origin: "ingest", children: [
			{ id: "as_read", name: "Read the articles", kind: "part", origin: "ai", state: "done", children: [] },
		] },
	],
});
const PARTS = partsOfPassport(passport());

const skill = (id: string, concept: string, extra: object = {}) => ({ id, statement: `can use ${concept}`, concepts: [concept], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working", ...extra });
const brief = (tie: string) => ({ wayIn: "a puzzle", analogies: ["a"], experiences: [], misconceptions: [], tieTogether: tie, examItems: [] });
const planOf = (link: Record<string, string> = {}): CoursePlan => ({
	version: 2, course: "linear-algebra", kind: "course", title: "Linear Algebra", goal: { statement: "pass with a 5" },
	modules: [
		{ id: "m1", title: "Vectors", why: "start", requires: [], skills: [skill("m1.k1", "dot product")], brief: brief("The start."), supports: [], ...(link.m1 ? { studyflowPart: link.m1 } : {}) },
		{ id: "m2", title: "Matrices", why: "next", requires: ["m1"], skills: [skill("m2.k1", "row reduction", { requires: ["m1.k1"] })], brief: brief("Matrices act on Vectors."), supports: [], ...(link.m2 ? { studyflowPart: link.m2 } : {}) },
	],
	examSpine: [{ afterModule: "m2", items: [] }], mocks: [],
	gradeLadder: [{ grade: "3", skills: ["m1.k1"] }], depthBranches: [], lectures: [{ unit: "L1", title: "Vectors", docs: [], skills: ["m1.k1"] }], assumptions: [], risks: [],
	revisions: [{ at: "2026-11-05T10:00:00Z", by: "opus", reason: "first plan", summary: "two modules" }],
} as unknown as CoursePlan);

describe("the passport's parts", () => {
	it("partsOfPassport lists the leaves under each item with id, origin, hours, done and dueBy", () => {
		assert.deepEqual(PARTS.map((p) => p.id), ["we_vectors", "we_matrices", "we_old_exams", "as_read"]);
		assert.deepEqual(PARTS[0], { id: "we_vectors", name: "Study vectors and dot products", item: "Written exam", origin: "ai", kind: "part", hours: 6, done: true });
		assert.equal(PARTS[1]!.dueBy, "2026-12-01");
		assert.equal(PARTS[1]!.done, false);
		assert.equal(PARTS[3]!.hours, undefined);
	});
});

describe("the rules for studyflowPart", () => {
	const ids = PARTS.map((p) => p.id);
	it("a known id passes; an unknown id and the same part twice are sent back in words", () => {
		assert.deepEqual(planProblems(planOf({ m1: "we_vectors", m2: "we_matrices" }), { studyflowParts: ids }), []);
		assert.deepEqual(planProblems(planOf({ m1: "we_vectors" }), { studyflowParts: ids }), [], "a module may name none");
		assert.match(planProblems(planOf({ m1: "nope" }), { studyflowParts: ids }).join("\n"), /m1: studyflowPart nope is not one of the StudyFlow parts/);
		const twice = planProblems(planOf({ m1: "we_vectors", m2: "we_vectors" }), { studyflowParts: ids }).join("\n");
		assert.match(twice, /m2: studyflowPart we_vectors is already the part of m1/);
	});
	it("without StudyFlow's parts no module may name one", () => {
		assert.match(planProblems(planOf({ m1: "we_vectors" }), {}).join("\n"), /m1: studyflowPart we_vectors cannot be checked/);
		assert.deepEqual(planProblems(planOf(), {}), []);
	});
	it("the skeleton carries the field and is checked by the same rules", () => {
		const sk = (link: Record<string, string>) => splitPlan(planOf(link)).skeleton;
		assert.equal(sk({ m1: "we_vectors" }).modules[0]!.studyflowPart, "we_vectors");
		assert.deepEqual(skeletonProblems(sk({ m1: "we_vectors" }), { studyflowParts: ids }), []);
		assert.match(skeletonProblems(sk({ m1: "bad" }), { studyflowParts: ids }).join("\n"), /m1: studyflowPart bad is not one of/);
		assert.match(skeletonProblems(sk({ m1: "we_vectors", m2: "we_vectors" }), { studyflowParts: ids }).join("\n"), /already the part of m1/);
	});
});

describe("the evidence", () => {
	it("lists id, name, item, origin, hours, done and due; says so plainly when StudyFlow was not read", () => {
		const text = planEvidence("linear-algebra", { studyflowParts: { parts: PARTS } });
		assert.match(text, /id we_vectors \| Study vectors and dot products \| under "Written exam" \(part, ai\) \| 6 h \| DONE/);
		assert.match(text, /id we_matrices .* \| 5 h \| not done \| due 2026-12-01/);
		assert.match(text, /id as_read .* no hours/);
		assert.match(planEvidence("linear-algebra", { studyflowParts: { unavailable: "StudyFlow is not connected" } }), /Not read \(StudyFlow is not connected\)\. Plan without them/);
		assert.match(studyflowPartsEvidence({ parts: [] }).join("\n"), /holds no study parts/);
	});
	it("readStudyflowParts never throws: no code, no port method, a failing read, no passport", async () => {
		assert.deepEqual(await readStudyflowParts(undefined, { parts: async () => PARTS }), { unavailable: "this folder is not tied to a StudyFlow course" });
		assert.deepEqual(await readStudyflowParts("LA1", {}), { unavailable: "StudyFlow is not connected" });
		assert.match((await readStudyflowParts("LA1", { parts: async () => { throw new Error("StudyFlow is not connected."); } }) as { unavailable: string }).unavailable, /reading StudyFlow failed \(StudyFlow is not connected\.\)/);
		assert.match((await readStudyflowParts("LA1", { parts: async () => null }) as { unavailable: string }).unavailable, /no study plan/);
		assert.deepEqual(await readStudyflowParts("LA1", { parts: async () => PARTS }), { parts: PARTS });
	});
});

describe("the patch", () => {
	it("keeps linked modules out of the items and lists them as links with the part's name and done", () => {
		const patch = passportPatchOf(planOf({ m1: "we_vectors" }), "linear-algebra", "LA1", PARTS);
		assert.deepEqual(patch.items.map((i) => i.ref), ["hx:linear-algebra:m2"]);
		assert.deepEqual(patch.links, [{ ref: "hx:linear-algebra:m1", partId: "we_vectors", name: "Study vectors and dot products", done: true }]);
		assert.equal(passportPatchOf(planOf(), "linear-algebra", "LA1").links, undefined);
	});
});

// The pipeline against a fake StudyFlow port.
const requests: string[] = [];
const engineFor = (plan: CoursePlan): PiEngine => {
	const faux = createFauxCore({});
	faux.setResponses([...planReplies(plan).map((m) => (ctx: { messages: unknown[] }) => { requests.push(JSON.stringify(ctx.messages)); return m; }), fauxAssistantMessage("done")]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};
function fakePort(parts: () => ExistingPart[] | null) {
	return {
		dry: [] as { items: string[]; links: string[] }[], applied: [] as string[][], reads: 0,
		async parts() { this.reads++; return parts(); },
		async dryRun(patch: { items: { ref: string }[]; links?: { ref: string }[] }) { this.dry.push({ items: patch.items.map((i) => i.ref), links: (patch.links ?? []).map((l) => l.ref) }); return { ok: true, summary: `${patch.items.length} new part(s) would be created`, warnings: [] as string[] }; },
		async apply(patch: { items: { ref: string }[] }) { this.applied.push(patch.items.map((i) => i.ref)); return { courseId: "LA1", nodes: patch.items.map((i, n) => ({ ref: i.ref, nodeId: `new-${n}` })) }; },
	};
}
const stub = () => async () => {};
const depsFor = (port: ReturnType<typeof fakePort>, plan: CoursePlan): Deps => ({
	studyflow: port as never,
	today: async () => ({ connected: true, ok: true, blocks: [], work: [], exams: [], courses: [], courseFolders: {}, outbox: 0 }) as never,
	engines: { planner: engineFor(plan) },
	stages: { roles: stub(), exams: stub(), skills: stub(), tags: stub(), blueprint: stub() } as never,
});
const folderWithCode = (name: string) => { const f = ensureFolder(name); updateFolderMeta(f, { studyflowCode: "LA1" }); return f; };

describe("preview and apply", () => {
	it("every module linked: the plan stage saw the parts, the dry run says so, the apply writes nothing and records the links", async () => {
		const port = fakePort(() => PARTS);
		const f = folderWithCode("All Linked");
		requests.length = 0;
		const s = await setup.runSetup(f, depsFor(port, planOf({ m1: "we_vectors", m2: "we_matrices" })), { skipProbe: true, capacityMin: 400 });
		assert.equal(s.stages.plan.status, "done", s.stages.plan.error);
		assert.match(requests.join(""), /id we_vectors .*DONE/, "the planner got the parts and their done state");
		assert.equal(s.preview!.dryRun.summary, "2 modules linked to your existing StudyFlow parts, 0 added.");
		assert.equal(port.dry.length, 0, "no dry run is sent when nothing would be added");
		assert.deepEqual(s.preview!.modules.map((m) => [m.id, m.link?.partId, m.link?.done, m.hours]), [["m1", "we_vectors", true, 6], ["m2", "we_matrices", false, 5]]);
		const applied = await setup.applySetup(f, depsFor(port, planOf()));
		assert.deepEqual(port.applied, [], "no write call to StudyFlow");
		const plan = getPlan(f)!;
		assert.deepEqual(plan.modules.map((m) => m.studyflow), [
			{ courseId: "LA1", nodeId: "we_vectors", ref: `hx:${f}:m1` },
			{ courseId: "LA1", nodeId: "we_matrices", ref: `hx:${f}:m2` },
		]);
		assert.ok(applied.applied?.at);
	});
	it("mixed: only the unmatched module is sent as new, the linked one is recorded", async () => {
		const port = fakePort(() => PARTS);
		const f = folderWithCode("Mixed Link");
		const s = await setup.runSetup(f, depsFor(port, planOf({ m1: "we_vectors" })), { skipProbe: true, capacityMin: 400 });
		assert.deepEqual(port.dry, [{ items: [`hx:${f}:m2`], links: [`hx:${f}:m1`] }]);
		assert.equal(s.preview!.dryRun.summary, "1 module linked to your existing StudyFlow parts, 1 added. 1 new part(s) would be created");
		assert.equal(s.preview!.modules[1]!.link, undefined, "the new module shows as a new part");
		await setup.applySetup(f, depsFor(port, planOf()));
		assert.deepEqual(port.applied, [[`hx:${f}:m2`]]);
		assert.deepEqual(getPlan(f)!.modules.map((m) => m.studyflow?.nodeId), ["we_vectors", "new-0"]);
	});
	it("none linked: every module is added, as before", async () => {
		const port = fakePort(() => PARTS);
		const f = folderWithCode("None Linked");
		const s = await setup.runSetup(f, depsFor(port, planOf()), { skipProbe: true, capacityMin: 400 });
		assert.deepEqual(port.dry, [{ items: [`hx:${f}:m1`, `hx:${f}:m2`], links: [] }]);
		assert.equal(s.preview!.dryRun.summary, "2 new part(s) would be created");
		await setup.applySetup(f, depsFor(port, planOf()));
		assert.deepEqual(port.applied, [[`hx:${f}:m1`, `hx:${f}:m2`]]);
	});
	it("StudyFlow unreadable: the plan is made without its parts and the stage does not fail; a link is refused", async () => {
		const down = () => { throw new Error("StudyFlow is not connected."); };
		const f = folderWithCode("No Read");
		requests.length = 0;
		const s = await setup.runSetup(f, depsFor(fakePort(down), planOf()), { skipProbe: true, capacityMin: 400 });
		assert.equal(s.stages.plan.status, "done", s.stages.plan.error);
		assert.match(requests.join(""), /Not read \(reading StudyFlow failed \(StudyFlow is not connected\.\)\)/);
		const g = folderWithCode("No Read Link");
		const bad = await setup.runSetup(g, depsFor(fakePort(down), planOf({ m1: "we_vectors" })), { skipProbe: true, capacityMin: 400 });
		assert.equal(bad.stages.plan.status, "failed");
		assert.match(bad.stages.plan.error!, /cannot be checked/);
	});
	it("a linked part that vanished before the preview blocks the yes", async () => {
		let list: ExistingPart[] = PARTS;
		const port = fakePort(() => list);
		const f = folderWithCode("Gone Part");
		const d = depsFor(port, planOf({ m1: "we_vectors" }));
		const first = await setup.runSetup(f, d, { skipProbe: true, capacityMin: 400 });
		assert.equal(first.preview!.dryRun.ok, true);
		list = PARTS.filter((p) => p.id !== "we_vectors");
		const state = setup.readSetup(f)!;
		state.stages.preview = { status: "pending" };
		setup.writeSetup(state);
		const again = await setup.runSetup(f, d, { skipProbe: true, capacityMin: 400 });
		assert.equal(again.preview!.dryRun.ok, false);
		assert.match(again.preview!.dryRun.summary, /no longer has the part linked to m1/);
	});
});
