/**
 * New course from a topic (12 Nov: "create new course ... does nothing"): the learner's own folder is planned from the topic
 * alone, saved as the course with no preview or yes, and nothing of it reaches StudyFlow.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-topic-"));
process.env.LH_DATA_DIR = DATA;
const { getFolder, getPlan } = await import("../src/store/folders.ts");
const { folderRole } = await import("../src/core/folder-role.ts");
const { planReplies } = await import("./plan-calls.ts");
const setup = await import("../src/server/course-setup/index.ts");
const { createTopicCourse, topicTitle } = await import("../src/server/course-setup/topic-course.ts");
const { courseView } = await import("../src/core/course-state.ts");
const { courseState } = await import("../src/server/course-facts.ts");
const { createFailure } = await import("../components/new-course-dialog.tsx");
type CoursePlan = import("../src/core/contracts/course-plan.ts").CoursePlan;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const skill = (id: string, concept: string, extra: object = {}) => ({ id, statement: `can use ${concept}`, concepts: [concept], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working", ...extra });
const brief = (tie: string) => ({ wayIn: "a puzzle", analogies: ["a"], experiences: [], misconceptions: [], tieTogether: tie, examItems: [] });
const planOf = (): CoursePlan => ({
	version: 2, course: "ray-tracing", kind: "deep-dive", title: "Ray tracing", goal: { statement: "understand ray tracing" },
	modules: [
		{ id: "m1", title: "Rays", why: "start", requires: [], skills: [skill("m1.k1", "ray"), skill("m1.k2", "intersection", { requires: ["m1.k1"] })], brief: brief("The start."), supports: [] },
		{ id: "m2", title: "Shading", why: "next", requires: ["m1"], skills: [skill("m2.k1", "normal", { requires: ["m1.k2"] }), skill("m2.k2", "phong", { requires: ["m2.k1"] })], brief: brief("Shading uses Rays."), supports: [] },
	],
	examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: ["I assumed you have never written a ray caster.", "made from the topic alone"], risks: [],
	revisions: [{ at: "2026-11-12T10:00:00Z", by: "opus", reason: "first plan", summary: "two modules" }],
} as unknown as CoursePlan);
/** What the course designer was given: its messages (the system prompt is the first) and its options, per call. */
const seen: { messages: { role: string; content: unknown }[]; options?: unknown }[] = [];
const systemOf = (c: (typeof seen)[number]) => String(c.messages.find((m) => m.role === "system")?.content ?? "");
const engine = (): PiEngine => {
	const faux = createFauxCore({});
	const [sk, ...mods] = planReplies(planOf(), "0");
	faux.setResponses([(ctx: unknown, options: unknown) => { seen.push({ ...(ctx as { messages: [] }), options }); return sk!; }, ...mods, fauxAssistantMessage("done")]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
};
const touched: string[] = [];
const boom = (what: string) => async () => { touched.push(what); throw new Error(`${what} must not be used`); };
const deps = (): import("../src/server/course-setup/index.ts").SetupDeps => ({
	studyflow: { dryRun: boom("dryRun"), apply: boom("apply"), parts: boom("parts") } as never,
	today: boom("today") as never,
	ensureCourse: boom("ensureCourse") as never,
	engines: { planner: engine() },
});
const settle = async (slug: string) => { for (let i = 0; i < 400 && setup.isRunning(slug); i++) await new Promise((r) => setTimeout(r, 25)); };

describe("New course from a topic", () => {
	it("makes the learner's own folder, plans it from the topic alone, saves it as the course, and never touches StudyFlow", async () => {
		const made = createTopicCourse("  Ray   tracing ", deps());
		assert.ok(made.ok);
		assert.equal(made.title, "Ray tracing");
		assert.equal(made.started, true);
		assert.equal(folderRole(getFolder(made.slug)!), "own", "before its plan it is the learner's own topic");
		const mid = await courseState(made.slug);
		assert.ok(mid && ["running", "idle"].includes(mid.facts.setup));
		await settle(made.slug);
		assert.deepEqual(touched, [], "nothing went to StudyFlow");
		const s = setup.readSetup(made.slug)!;
		assert.equal(s.options.own, true);
		assert.equal(s.awaiting, undefined, "no preview and no yes");
		assert.equal(getPlan(made.slug)?.modules.length, 2);
		// A deep dive (12 Nov core audit, finding 1): its own designer, and who they are; no exam framing.
		assert.equal(getPlan(made.slug)?.kind, "deep-dive");
		assert.match(systemOf(seen[0]!), /There is no exam\. They want to understand this/);
		assert.doesNotMatch(systemOf(seen[0]!), /almost always to pass its exam/);
		const asked = JSON.stringify(seen[0]);
		assert.match(asked, /Who they are \(their profile/);
		assert.doesNotMatch(asked, /assume nothing is held/);
		// The course page opens on what it is for, with no guess about them (opening policy item 4).
		assert.match(getFolder(made.slug)?.goal ?? "", /understand ray tracing/);
		assert.doesNotMatch(getFolder(made.slug)?.goal ?? "", /I assumed/);
		assert.equal(getFolder(made.slug)?.studyflowCode, undefined);
		const st = await courseState(made.slug);
		assert.equal(st?.facts.link, "none");
		const f = getFolder(made.slug)!;
		const first = f.lessons.find((l) => l.id === f.next);
		assert.ok(first, "the saved plan gives the folder a first lesson");
		const view = courseView(st!.facts, { ...st!.context, lesson: { title: first.title, started: false, first: true } });
		assert.equal(view.primary.kind, "lesson", "the first lesson is the primary action once the plan is there");
	});
	it("a course that already has a plan is opened, not planned again", () => {
		const again = createTopicCourse("Ray tracing", deps());
		assert.ok(again.ok && again.existed && !again.started);
	});
	it("create_course from a lesson: the course is seeded with the chat it came from, the passage and the detour", async () => {
		const { chatStore } = await import("../src/store/chats.ts");
		const { createCourseFromChat } = await import("../src/server/course-setup/topic-course.ts");
		const chat = chatStore.createChat("Screening MB papers");
		const passage = `J(pi) = sum_t E[r(s_t, a_t) + alpha H(pi(.|s_t))]. ${"The entropy term rewards a policy for staying random. ".repeat(8)}`;
		chatStore.saveMessages(chat.id, [{ role: "user", content: passage, timestamp: 1 } as never, { role: "user", content: "i want to understand this", timestamp: 2 } as never]);
		chatStore.patchChat(chat.id, { runbook: { key: "mb/t-x", version: 1, at: "s2", levels: {}, done: [], skipped: [], branches: [], detours: [{ step: "s2", note: "Went into the entropy term with their bot's exploration as the case.", at: "2026-11-12T10:00:00Z" }], stepStartedAt: "2026-11-12T10:00:00Z" } } as never);
		const r = createCourseFromChat(chat.id, { topic: "Entropy in soft actor-critic", focus: "understand the equations" }, deps());
		assert.ok("text" in r, JSON.stringify(r));
		const slug = (await import("../src/store/folders.ts")).slugForTitle("Entropy in soft actor-critic");
		await settle(slug);
		const seed = getPlan(slug)?.seed;
		assert.equal(seed?.chat, chat.id);
		assert.match(seed?.text ?? "", /Screening MB papers/);
		assert.match(seed?.text ?? "", /entropy term with their bot's exploration/);
		assert.ok((seed?.text ?? "").includes("alpha H(pi(.|s_t))"), "the passage they pasted travels with the course");
	});
	it("an empty topic is refused in words; a long one is cut", () => {
		const r = createTopicCourse("   ", deps());
		assert.ok(!r.ok && /what you want to learn/i.test(r.error));
		assert.ok(topicTitle("x".repeat(500)).length <= 120);
	});
	it("a failure is said in plain words", () => {
		assert.match(createFailure(null, null), /could not be reached/);
		assert.match(createFailure({ status: 500 } as Response, { error: "disk full" }), /No course was made: disk full/);
		assert.match(createFailure({ status: 500 } as Response, null), /No course was made/);
	});
});
