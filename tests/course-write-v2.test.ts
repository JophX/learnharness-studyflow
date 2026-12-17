/** B02: course_write writes a v2 plan and gives the validator's problems back; module_expand adds lessons and refined skills. Faux model only. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cw2-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { coursePlanTools } = await import("../src/agent/tools/course-plan.ts");
const { chatStore } = await import("../src/store/chats.ts");
const folders = await import("../src/store/folders.ts");
const plans = await import("../src/store/plans.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

/** A faux model that calls the given tools in order; returns the text of every tool result it got back. */
async function drive(chatId: string, calls: { name: string; args: object }[]): Promise<string[]> {
	const faux = createFauxCore({});
	faux.setResponses([
		...calls.map((c, i) => fauxAssistantMessage([fauxToolCall(c.name, c.args as never, { id: `c${i}` })], { stopReason: "toolUse" })),
		fauxAssistantMessage([fauxText("done")]),
	]);
	let last: { role: string; content?: unknown }[] = [];
	const streamFn: typeof faux.streamSimple = (model, context, options) => { last = context.messages as never; return faux.streamSimple(model, context, options); };
	const tools = coursePlanTools({ chatId, chatStore });
	await createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn }, tools }).prompt("go");
	return last.filter((m) => m.role === "toolResult").map((m) => (m.content as { text?: string }[]).map((c) => c.text ?? "").join(""));
}

const skill = (id: string, extra: object = {}) => ({ id, statement: `can do ${id}`, concepts: ["row reduction"], requires: [], plannedMin: 15, examWeight: 0.25, depth: "working", ...extra });
const experience = (id: string, kind: string, extra: object = {}) => ({ id, kind, title: id, why: "w", timeboxMin: 20, before: "predict", steps: ["do it"], deliverable: "a note", skills: [], ...extra });
const brief = (kind = "by-hand") => ({ wayIn: "a puzzle", analogies: ["a"], experiences: [experience("x1", kind)], misconceptions: [], tieTogether: "ties", examItems: [] });
const plan = (): Record<string, unknown> => ({
	version: 2, course: "ignored", kind: "course", title: "Linear Algebra", goal: { statement: "pass with a 5" },
	modules: [
		{ id: "m1", title: "Vectors", why: "start", requires: [], skills: [skill("m1.k1"), skill("m1.k2", { requires: ["m1.k1"] })], brief: brief("by-hand"), supports: [] },
		{ id: "m2", title: "Matrices", why: "next", requires: ["m1"], skills: [skill("m2.k1", { requires: ["m1.k2"] }), skill("m2.k2")], brief: brief("run"), supports: [] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
});
const args = (p: object) => ({ title: "Linear Algebra", goal: "pass with a 5", hoursPerDay: 2, why: "builds up", plan: JSON.stringify(p) });
const planner = () => { const c = chatStore.createChat("design"); chatStore.markPlanner(c.id); return c.id; };

describe("course_write v2", () => {
	it("gives a bad plan its problems; the fixed plan saves as v2", async () => {
		const bad = plan();
		const mods = bad.modules as { skills: { plannedMin: number; statement: string }[]; brief: { experiences: { path?: string }[] } }[];
		mods[0]!.skills[0]!.plannedMin = 90;
		mods[1]!.skills[0]!.statement = "row operations";
		mods[1]!.brief.experiences[0]!.path = "C:\\no\\such\\folder\\data.csv";
		const chatId = planner();
		const results = await drive(chatId, [{ name: "course_write", args: args(bad) }, { name: "course_write", args: args(plan()) }]);
		assert.match(results[0]!, /Not saved/);
		assert.match(results[0]!, /m1\.k1.*5 to 30/);
		assert.match(results[0]!, /m2\.k1.*"can/);
		assert.match(results[0]!, /does not exist/);
		assert.match(results[1]!, /Saved "Linear Algebra"/);
		const saved = plans.readPlanFile("linear-algebra")!;
		assert.equal(saved.version, 2);
		assert.equal(saved.course, "linear-algebra");
		assert.equal(folders.getFolder("linear-algebra")!.lessons.length, 2);
		assert.equal(chatStore.getChat(chatId)!.folder, "linear-algebra");
	});

	it("keeps the old checks: a lesson without an experience, no installed library, one kind throughout", async () => {
		const p = plan();
		const mods = p.modules as { brief: { experiences: unknown[] } }[];
		mods[0]!.brief.experiences = [];
		mods[1]!.brief.experiences = [experience("x2", "run", { steps: ["use scipy.linalg to solve it"] })];
		const [r] = await drive(planner(), [{ name: "course_write", args: { ...args(p), title: "Second" } }]);
		assert.match(r!, /m1.*experience/);
		const sixKinds = plan();
		const six = Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, title: "T", why: "w", requires: [], skills: [skill(`n${i}.k1`)], brief: brief("run"), supports: [] }));
		sixKinds.modules = six;
		const [v] = await drive(planner(), [{ name: "course_write", args: { ...args(sixKinds), title: "Third" } }]);
		assert.match(v!, /at least 3 different kinds/);
		assert.match(v!, /real|address|url/i);
	});

	it("says what is wrong with text that is not JSON, and refuses a new course outside a course-design session", async () => {
		const [a] = await drive(planner(), [{ name: "course_write", args: { ...args({}), plan: "l1 | Surprise | none | 2 | surprise | -ln p | Run: x" } }]);
		assert.match(a!, /Not saved/);
		assert.match(a!, /JSON/);
		const loose = chatStore.createChat("question").id;
		const [b] = await drive(loose, [{ name: "course_write", args: { ...args(plan()), title: "Fresh One" } }]);
		assert.match(b!, /course session/);
		assert.equal(plans.readPlanFile("fresh-one"), null);
	});
});

describe("module_expand", () => {
	const lessons = (l: object[]) => JSON.stringify(l);
	async function course(title: string): Promise<{ chatId: string; slug: string }> {
		const chatId = planner();
		await drive(chatId, [{ name: "course_write", args: { ...args(plan()), title } }]);
		return { chatId, slug: folders.folderSlug(title) };
	}

	it("refuses lessons that do not cover the module's skills", async () => {
		const { chatId, slug } = await course("Expand One");
		const [r] = await drive(chatId, [{ name: "module_expand", args: { module: "m1", lessons: lessons([{ id: "m1-a", title: "A", skills: ["m1.k1"], plannedMin: 15 }]) } }]);
		assert.match(r!, /Not saved/);
		assert.match(r!, /m1\.k2/);
		assert.equal(plans.readPlanFile(slug)!.modules[0]!.lessons, undefined);
	});

	it("saves lessons that cover every skill, and the folder then lists them", async () => {
		const { chatId, slug } = await course("Expand Two");
		const [r] = await drive(chatId, [{ name: "module_expand", args: { module: "m1", lessons: lessons([{ id: "m1-a", title: "A", skills: ["m1.k1"], plannedMin: 15 }, { id: "m1-b", title: "B", skills: ["m1.k2"], plannedMin: 15 }]) } }]);
		assert.match(r!, /m1: 2 lessons/);
		assert.deepEqual(plans.readPlanFile(slug)!.modules[0]!.lessons?.map((l) => l.id), ["m1-a", "m1-b"]);
		assert.deepEqual(folders.getFolder(slug)!.lessons.map((l) => l.id), ["m1-a", "m1-b", "m2"]);
	});

	it("takes refined skills, keeps the module's exam weight, and refuses a skill other skills depend on vanishing", async () => {
		const { chatId, slug } = await course("Expand Three");
		const refined = [skill("m1.k1", { examWeight: 0.1 }), skill("m1.k2", { examWeight: 0.1, requires: ["m1.k1"] }), skill("m1.k3", { examWeight: 0.4, requires: ["m1.k1"] })];
		const cover = lessons([{ id: "m1-a", title: "A", skills: ["m1.k1", "m1.k2", "m1.k3"], plannedMin: 45 }]);
		const [heavy, gone, ok] = await drive(chatId, [
			{ name: "module_expand", args: { module: "m1", lessons: cover, skills: JSON.stringify(refined) } },
			{ name: "module_expand", args: { module: "m1", lessons: lessons([{ id: "m1-a", title: "A", skills: ["m1.k1"], plannedMin: 15 }]), skills: JSON.stringify([skill("m1.k1", { examWeight: 0.5 })]) } },
			{ name: "module_expand", args: { module: "m1", lessons: cover, skills: JSON.stringify([refined[0], refined[1], { ...refined[2], examWeight: 0.3 }]) } },
		]);
		assert.match(heavy!, /exam weight/i);
		assert.match(gone!, /m1\.k2/);
		assert.match(ok!, /m1: 1 lesson/);
		assert.equal(plans.readPlanFile(slug)!.modules[0]!.skills.length, 3);
	});

	it("converts a v1 course on its first expansion, and knows nothing of a module that is not there", async () => {
		const slug = folders.writeCourse({ title: "Old One", goal: "g", hoursPerDay: 1, why: "w", plan: "a | A | none | 1 | one, two | t | By hand: x\nb | B | a | 1 | three | t | Run: y" });
		const chatId = chatStore.createChat("teach").id;
		chatStore.setFolder(chatId, slug);
		const [none, r] = await drive(chatId, [
			{ name: "module_expand", args: { module: "zz", lessons: lessons([]) } },
			{ name: "module_expand", args: { module: "a", lessons: lessons([{ id: "a-1", title: "A1", skills: ["a.k1", "a.k2"], plannedMin: 60 }]) } },
		]);
		assert.match(none!, /no module zz/i);
		assert.match(r!, /a: 1 lesson/);
		assert.equal(plans.readPlanFile(slug)!.version, 2);
	});
});
