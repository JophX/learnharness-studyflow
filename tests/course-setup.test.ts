/**
 * C10: the setup pipeline. The stages that call a model are tested in their own files (setup-facts, exam-bank, blueprint,
 * plan-rules); here they are stand-ins that leave the same files, so this tests the orchestration: the stages in order, the
 * halt for the probe, resume without repeating a finished stage, the preview, the write on the yes, and a new file. The plan
 * stage is the real one, driven by a faux model, against a mock StudyFlow port.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-setup-"));
process.env.LH_DATA_DIR = DATA;
const { ensureFolder, getFolder, getPlan, listFolders } = await import("../src/store/folders.ts");
const { saveAssessment } = await import("../src/store/learner.ts");
const { concludeCourseCheck } = await import("../src/store/know-check.ts");
const { splitPlan } = await import("../src/core/plan-parts.ts");
const exams = await import("../src/server/course-setup/exams.ts");
const { planReplies } = await import("./plan-calls.ts");
const setup = await import("../src/server/course-setup/index.ts");
type CoursePlan = import("../src/core/contracts/course-plan.ts").CoursePlan;
type Deps = import("../src/server/course-setup/index.ts").SetupDeps;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, concept: string, extra: object = {}) => ({ id, statement: `can use ${concept}`, concepts: [concept], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working", ...extra });
const brief = (tie: string) => ({ wayIn: "a puzzle", analogies: ["a"], experiences: [], misconceptions: [], tieTogether: tie, examItems: [] });
const planOf = (): CoursePlan => ({
	version: 2, course: "linear-algebra", kind: "course", title: "Linear Algebra", goal: { statement: "pass with a 5", examDate: "2027-01-10" },
	modules: [
		{ id: "m1", title: "Vectors", why: "start", requires: [], skills: [skill("m1.k1", "dot product"), skill("m1.k2", "projection", { requires: ["m1.k1"] })], brief: brief("The start."), supports: [], targetDate: "2026-11-20" },
		{ id: "m2", title: "Matrices", why: "next", requires: ["m1"], skills: [skill("m2.k1", "row reduction", { requires: ["m1.k2"] }), skill("m2.k2", "determinant", { requires: ["m2.k1"] })], brief: brief("Matrices act on Vectors."), supports: [{ assignment: "Assignment 1", skills: ["m2.k1"] }], targetDate: "2026-12-01" },
	],
	examSpine: [{ afterModule: "m2", items: ["Problem 1"] }], mocks: [{ targetDate: "2027-01-02" }],
	gradeLadder: [{ grade: "3", skills: ["m1.k1", "m2.k1"] }, { grade: "5", skills: ["m1.k2", "m2.k2"] }],
	depthBranches: [], lectures: [{ unit: "L1", title: "Vectors", docs: [], skills: ["m1.k1"] }], assumptions: [], risks: [],
	revisions: [{ at: "2026-11-05T10:00:00Z", by: "opus", reason: "first plan", summary: "two modules" }],
} as unknown as CoursePlan);

const folder = ensureFolder("Linear Algebra");
const bpFile = () => path.join(path.dirname(exams.bankPath(folder)), "blueprint.json");
const requests: string[] = [];
const plannerEngine = (...plans: object[]): PiEngine => {
	const faux = createFauxCore({});
	faux.setResponses([
		...plans.flatMap((p, i) => planReplies(p as CoursePlan, String(i)).map((m) => (ctx: { messages: unknown[] }) => { requests.push(JSON.stringify(ctx.messages)); return m; })),
		fauxAssistantMessage("done"),
	]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};

const ran: string[] = [];
const port = {
	dry: 0, applied: [] as { keys: string[]; key: string }[],
	async dryRun(patch: { items: unknown[] }) { this.dry++; return { ok: true, summary: `${patch.items.length} items would be created`, warnings: [] as string[] }; },
	async apply(patch: { items: { ref: string }[] }, key: string) { this.applied.push({ keys: patch.items.map((i) => i.ref), key }); return { courseId: "LA1", nodes: patch.items.map((i, n) => ({ ref: i.ref, nodeId: `node-${n}` })) }; },
};
const stand = (name: string, work: (ctx: { state: import("../src/server/course-setup/index.ts").SetupState }) => void) => async (ctx: { state: import("../src/server/course-setup/index.ts").SetupState }) => { ran.push(name); work(ctx); };
const deps = (over: Partial<Deps> = {}): Deps => ({
	studyflow: port,
	// StudyFlow owns the dates: every folder has one deadline there, and the plan reads it from StudyFlow.
	today: async () => {
		const slugs = listFolders().map((x) => x.slug);
		const at = new Date(2026, 11, 5, 23, 59).getTime();
		return { connected: true, ok: true, blocks: slugs.map((s) => ({ id: `b-${s}`, title: "Assignment 1", course: s.toUpperCase(), startMs: at, endMs: at, durationMin: 0, kind: "deadline", isPast: false, isActive: false })), work: [], exams: [], courses: slugs.map((s) => s.toUpperCase()), courseFolders: Object.fromEntries(slugs.map((s) => [s.toUpperCase(), s])), outbox: 0 } as never;
	},
	engines: { planner: plannerEngine(planOf()) },
	stages: {
		roles: stand("roles", () => {}),
		exams: stand("exams", () => { exams.writeBank({ version: 1, folder, exams: [], updatedAt: "now" }); }),
		skills: stand("skills", () => {}),
		tags: stand("tags", () => {}),
		blueprint: stand("blueprint", () => { fs.writeFileSync(bpFile(), JSON.stringify({ folder, exams: 3, totalPoints: 300, avgTotal: 100, untaggedShare: 0, skills: [{ skill: "dot product", points: 90, avgPoints: 30, share: 0.3, exams: 3 }, { skill: "projection", points: 60, avgPoints: 20, share: 0.2, exams: 3 }, { skill: "row reduction", points: 90, avgPoints: 30, share: 0.3, exams: 3 }, { skill: "determinant", points: 60, avgPoints: 20, share: 0.2, exams: 3 }], recurring: [], ladder: [{ grade: "3", points: 50, skills: ["dot product"], cumulative: 50, share: 0.5, reachable: true }, { grade: "5", points: 85, skills: ["determinant"], cumulative: 85, share: 0.85, reachable: true }] })); }),
		...over.stages,
	},
	...(over.engines ? { engines: over.engines } : {}),
});
const assessment = { folder, at: "now", belief: { a: 0.2 }, asked: [], answers: [], selfReport: {}, calibration: {}, baseline: 0.2, done: true };

describe("the pipeline", () => {
	it("phase 1 gathers the course in order, then waits for Create the plan (the check comes first)", async () => {
		const s = await setup.runSetup(folder, deps(), { capacityMin: 400 });
		assert.deepEqual(setup.STAGES, ["roles", "exams", "skills", "tags", "blueprint", "probe", "plan", "preview"]);
		assert.equal(ran[0], "roles");
		assert.deepEqual([...ran].sort(), ["blueprint", "exams", "roles", "skills", "tags"]);
		assert.ok(ran.indexOf("tags") > ran.indexOf("exams") && ran.indexOf("tags") > ran.indexOf("skills"), "tags need the bank and the map");
		assert.equal(s.stages.blueprint.status, "done");
		assert.equal(s.stages.probe.status, "waiting");
		assert.equal(s.stages.plan.status, "pending", "no plan is written blind");
		assert.equal(setup.readSetup(folder)!.awaiting, "probe", "the state on disk waits for the press");
		// The press with no finished check opens the check; an older check that never concluded (no probe_done) does not count.
		saveAssessment(assessment as never);
		assert.deepEqual(setup.createPlan(folder, deps()), { check: true });
		setup.openCheck(folder, "chat-1");
		assert.deepEqual(setup.createPlan(folder, deps()), { check: true, chat: "chat-1" }, "the check already open is continued");
	});
	it("the check's end (probe_done) writes the plan fitted to it, and ends at a preview that nothing was written for", async () => {
		ran.length = 0;
		concludeCourseCheck(folder, [{ strand: "vectors", assessment: "floor: adds vectors; ceiling: projections" }]);
		assert.equal(await setup.checkFinished(folder, deps()), "setup");
		const s = await setup.runSetup(folder, deps(), { capacityMin: 400 });
		assert.deepEqual(ran, [], "the finished stages are not run again");
		assert.equal(s.stages.probe.status, "done");
		assert.equal(s.plan!.fit?.by, "check", "the plan is marked fitted to the check");
		assert.match(requests.join(""), /floor: adds vectors; ceiling: projections/, "the prober's strands reach the plan writer");
		assert.equal(s.awaiting, "confirm");
		assert.equal(s.stages.plan.status, "done");
		assert.equal(s.stages.preview.status, "done");
		assert.equal(port.dry, 1);
		assert.equal(port.applied.length, 0);
		assert.equal(s.preview!.dryRun.summary, "2 items would be created");
		assert.equal(s.preview!.modules.length, 2);
		assert.match(requests.join(""), /blueprint\.json/, "the planner got pointers to the evidence");
		assert.equal(getPlan(folder), null, "nothing is written before the yes");
		assert.equal(getFolder(folder)!.lessons.length, 0);
	});
	it("refuses to apply before there is a preview, and applies on the yes: every module ends with a nodeId and a ref", async () => {
		await assert.rejects(() => setup.applySetup(ensureFolder("Empty Course"), deps()), /preview/i);
		const s = await setup.applySetup(folder, deps());
		assert.equal(port.applied.length, 1);
		assert.match(port.applied[0]!.key, /linear-algebra/);
		assert.ok(port.applied[0]!.keys.includes("hx:linear-algebra:m1") && port.applied[0]!.keys.includes("hx:linear-algebra:m2"));
		const plan = getPlan(folder)!;
		for (const m of plan.modules) {
			assert.ok(m.studyflow?.nodeId, `${m.id} has a nodeId`);
			assert.equal(m.studyflow?.ref, `hx:linear-algebra:${m.id}`);
			assert.equal(m.studyflow?.courseId, "LA1");
		}
		assert.equal(getFolder(folder)!.lessons.length, 2, "the folder page shows the lessons");
		assert.ok(s.applied?.at);
		await setup.applySetup(folder, deps());
		assert.equal(port.applied.length, 1, "a second yes writes nothing again");
	});
});

describe("resume", () => {
	const fresh = (name: string) => ensureFolder(name);
	it("a stage that fails stops there; the next run repeats only it and the stages after it", async () => {
		const f = fresh("Resume One");
		ran.length = 0;
		let failOnce = true;
		const d = deps({ stages: { skills: stand("skills", () => { if (failOnce) { failOnce = false; throw new Error("model timed out"); } }) } as never });
		const first = await setup.runSetup(f, d, { skipProbe: true });
		assert.equal(first.stages.skills.status, "failed");
		assert.match(first.stages.skills.detail!, /timed out/);
		assert.equal(first.stages.tags.status, "pending");
		const before = [...ran];
		ran.length = 0;
		const second = await setup.runSetup(f, d, { skipProbe: true, capacityMin: 400 });
		assert.ok(!ran.includes("roles") && !ran.includes("exams"), `finished stages are not repeated: ${ran}`);
		assert.ok(ran.includes("skills") && ran.includes("tags"), "the failed stage and the ones after it run");
		assert.ok(before.includes("roles"));
		assert.equal(second.stages.skills.status, "done");
	});
	it("a run killed in the middle leaves a stage running; it is repeated, the ones before it are not", async () => {
		const f = fresh("Resume Two");
		await setup.runSetup(f, deps({ stages: { exams: stand("exams", () => { throw new Error("x"); }) } as never }), { skipProbe: true });
		const state = setup.readSetup(f)!;
		state.stages.exams.status = "running";
		setup.writeSetup(state);
		ran.length = 0;
		await setup.runSetup(f, deps(), { skipProbe: true, capacityMin: 400 });
		assert.ok(ran.includes("exams"));
		assert.ok(!ran.includes("roles"));
	});
});

describe("a new file", () => {
	it("repeats only the stages its role feeds, and the plan and preview after them", async () => {
		const f = ensureFolder("New File");
		await setup.runSetup(f, deps(), { skipProbe: true, capacityMin: 400 });
		ran.length = 0;
		const s = await setup.addFileToSetup(f, "old_exam", deps({ engines: { planner: plannerEngine(planOf()) } }), { skipProbe: true, capacityMin: 400 });
		assert.deepEqual([...ran].sort(), ["blueprint", "exams", "tags"]);
		assert.equal(s.stages.plan.status, "done");
		ran.length = 0;
		await setup.addFileToSetup(f, "course_pm", deps({ engines: { planner: plannerEngine(planOf()) } }), { skipProbe: true, capacityMin: 400 });
		assert.deepEqual([...ran].sort(), [], "a course PM feeds no stage of its own: assignments and dates are StudyFlow's");
	});
});

describe("a plan that never passes", () => {
	it("fails the plan stage with the problems and writes nothing", async () => {
		const f = ensureFolder("Bad Plan");
		const bad = planOf();
		bad.modules[1]!.targetDate = "2026-12-20";
		const s = await setup.runSetup(f, deps({ engines: { planner: plannerEngine(bad, bad, bad, bad) } }), { skipProbe: true, capacityMin: 400 });
		assert.equal(s.stages.plan.status, "failed");
		assert.match(s.stages.plan.detail!, /Assignment 1/);
		assert.equal(s.stages.preview.status, "pending");
	});
});

describe("phase 2 for setups planned before the check existed, and plans the check arrives after", () => {
	it("an older setup that skipped the check by itself and whose plan stopped partway: waits for the check, then finishes from the modules already written, with no model call", async () => {
		const f = ensureFolder("Old Blind Setup");
		const { skeleton, parts } = splitPlan(planOf());
		const done = { status: "done" as const };
		setup.writeSetup({
			version: 1, folder: f, startedAt: "t", updatedAt: "t", options: {},
			stages: { roles: done, exams: done, skills: done, tags: done, blueprint: done, probe: { status: "skipped", note: "Planned from the material; what you know is found out in the lessons." }, plan: { status: "failed", error: "usage limit" }, preview: { status: "pending" } },
			planDraft: { skeleton, parts: Object.fromEntries(parts.map((p) => [p.id, p])) },
		});
		const before = requests.length;
		const d = deps({ engines: { planner: plannerEngine() } });
		const halted = await setup.runSetup(f, d);
		assert.equal(halted.awaiting, "probe", "Resume waits for Create the plan instead of finishing the plan blind");
		assert.equal(halted.stages.plan.status, "failed");
		concludeCourseCheck(f, [{ strand: "vectors", assessment: "floor: adds vectors; ceiling: projections" }]);
		assert.equal(await setup.checkFinished(f, d), "setup");
		const s = await setup.runSetup(f, d);
		assert.equal(s.stages.plan.status, "done", s.stages.plan.error);
		assert.equal(requests.length, before, "the 12 modules written before are kept: no model call");
		assert.equal(s.plan!.fit?.by, "check");
		assert.equal(s.awaiting, "confirm");
	});
	it("planning without the check is the learner's word and marks the plan not fitted; a check after it fits the plan by code, before and after the yes", async () => {
		const f = ensureFolder("Skipped Then Checked");
		const skipped = await setup.runSetup(f, deps({ engines: { planner: plannerEngine(planOf()) } }), { skipProbe: true, capacityMin: 400 });
		assert.equal(skipped.stages.probe.status, "skipped");
		assert.equal(skipped.plan!.fit?.by, "none");
		const calls = requests.length;
		const dry = port.dry;
		concludeCourseCheck(f, [{ strand: "vectors", assessment: "floor: adds vectors" }]);
		assert.equal(await setup.checkFinished(f, deps()), "refit");
		const refit = await setup.runSetup(f, deps());
		assert.equal(requests.length, calls, "a refit writes nothing again");
		assert.equal(refit.plan!.fit?.by, "check");
		assert.equal(refit.options.skipProbe, undefined);
		assert.equal(port.dry, dry + 1, "previewed again");
		assert.equal(refit.awaiting, "confirm");
		await setup.applySetup(f, deps());
		concludeCourseCheck(f, [{ strand: "vectors", assessment: "floor: projections" }]);
		assert.equal(await setup.checkFinished(f, deps()), "refit");
		const saved = getPlan(f)!;
		assert.equal(saved.fit?.by, "check");
		assert.equal(saved.revisions.at(-1)!.reason, "Fitted to the course check.");
		assert.ok(saved.modules.every((m) => m.studyflow?.nodeId), "its StudyFlow links are kept");
	});
});
