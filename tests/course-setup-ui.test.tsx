/** C11: the setup view, one static render per stage state. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setupWording } from "../src/core/course-state.ts";
import { CourseSetupView, type SetupViewProps } from "../components/course-setup.tsx";

type State = NonNullable<SetupViewProps["state"]>;
const STAGES = ["roles", "exams", "skills", "tags", "blueprint", "probe", "plan", "preview"] as const;
const stagesWith = (over: Record<string, object> = {}) => Object.fromEntries(STAGES.map((s) => [s, { status: "pending", ...over[s] }])) as State["stages"];
const base = (over: Partial<State> = {}): State => ({ version: 1, folder: "linear-algebra", startedAt: "t", updatedAt: "t", options: {}, stages: stagesWith(), ...over }) as State;
const plan = (applied = false) => ({
	title: "Linear Algebra",
	goal: { statement: "pass with a 5" },
	modules: [
		{ id: "m1", title: "Vectors", why: "start", skills: [{ plannedMin: 30 }, { plannedMin: 30 }], brief: { tieTogether: "The start." }, ...(applied ? { studyflow: { courseId: "LA1", nodeId: "node-0", ref: "hx:linear-algebra:m1" } } : {}) },
		{ id: "m2", title: "Matrices", why: "next", skills: [{ plannedMin: 45 }], brief: { tieTogether: "Matrices act on Vectors." }, ...(applied ? { studyflow: { courseId: "LA1", nodeId: "node-1", ref: "hx:linear-algebra:m2" } } : {}) },
	],
}) as unknown as State["plan"];
const preview = (ok = true) => ({
	dryRun: { ok, summary: ok ? "4 items would be created" : "StudyFlow is not connected.", warnings: ok ? ["Lab 1 has no date"] : [] },
	patch: { course: "linear-algebra", title: "Linear Algebra", items: [] },
	modules: [{ id: "m1", title: "Vectors", ref: "hx:linear-algebra:m1", hours: 1 }, { id: "m2", title: "Matrices", ref: "hx:linear-algebra:m2", hours: 0.8 }],
});
const props = (over: Partial<SetupViewProps> = {}): SetupViewProps => ({
	folders: [{ slug: "linear-algebra", title: "Linear Algebra" }, { slug: "ai", title: "AI" }],
	folder: "linear-algebra", state: null, running: false,
	onPick() {}, onStart() {}, onSkipProbe() {}, onCreatePlan() {}, onOpen() {}, onApply() {},
	...over,
});
const html = (over: Partial<SetupViewProps>) => renderToStaticMarkup(<CourseSetupView {...props(over)} />);

describe("the setup view", () => {
	it("a course StudyFlow already holds says it is adding, with the goal, before setup starts (F-A-09)", () => {
		const out = html({ docCount: 3, wording: setupWording("linked", "CG"), goal: "Get ready for the exam 15 Dec" });
		assert.match(out, /Adding to CG in StudyFlow/);
		assert.match(out, /15 Dec/);
		assert.doesNotMatch(html({ docCount: 3, wording: setupWording("none" as never, "CG") }), /setup-link-state/);
	});

	it("asks for a folder first, listing them", () => {
		const out = html({ folder: undefined });
		assert.match(out, /Or choose an existing course folder/);
		// 7 Nov: a student starting a brand-new course must be able to name it here, above the existing folders.
		assert.match(out, /data-testid="new-course-name"/);
		assert.match(out, /Create course/);
		assert.ok(out.indexOf('data-testid="new-course-name"') < out.indexOf("Linear Algebra"), "name field above the list");
		assert.match(out, /Linear Algebra/);
		assert.match(out, /AI/);
		assert.doesNotMatch(out, /data-stage/);
	});
	it("a folder that has not started is in phase 1 and offers the start; the three phases are named", () => {
		const out = html({});
		assert.match(out, /Gather the course<\/button>/);
		assert.ok(out.indexOf("1. Gather the course") < out.indexOf("2. Create the plan") && out.indexOf("2. Create the plan") < out.indexOf("3. Preview and confirm"));
		// The files go in on this page (7 Nov: a new, empty course sent the learner to another page first).
		assert.match(out, /add them below/i);
		assert.match(out, /Open the course/);
		assert.doesNotMatch(out, /Add the documents on the folder page first/i);
	});
	it("the files come before the start button; an empty folder says what is missing instead of starting", () => {
		const files = <section data-testid="files">Documents</section>;
		const out = html({ files, docCount: 0 });
		assert.ok(out.indexOf('data-testid="files"') < out.search(/Add the course.{1,6}s files first/), "files section first");
		assert.match(out, /<button[^>]*disabled[^>]*>Add the course.{1,6}s files first, or let me find them below/);
		assert.doesNotMatch(out, /Gather the course<\/button>/);
		const ready = html({ files, docCount: 3 });
		assert.ok(ready.indexOf('data-testid="files"') < ready.indexOf("Gather the course</button>"));
		assert.doesNotMatch(ready, /Add the course/);
	});
	const gathered = { roles: { status: "done" }, exams: { status: "done" }, skills: { status: "done" }, tags: { status: "done" }, blueprint: { status: "done" } };
	it("phase 2: Create the plan opens the conversation about what they know; planning without it is their choice; never a self-rating form", () => {
		const out = html({ state: base({ awaiting: "probe", stages: stagesWith({ ...gathered, probe: { status: "waiting" } }) }) });
		assert.match(out, /data-testid="create-plan"[^>]*>Create the plan</);
		assert.match(out, /Plan without it/);
		assert.match(out, /I don&#x27;t know|I don&apos;t know|I don't know/);
		assert.doesNotMatch(out, /new to me|heard of it|can explain it|rate yourself|mark each/i);
		const open = html({ state: base({ awaiting: "probe", probeChat: "c1", stages: stagesWith({ ...gathered, probe: { status: "waiting", note: "The check is open" } }) }) });
		assert.match(open, /Continue the conversation/);
	});
	it("a setup an older version planned without asking, whose plan stopped, starts phase 2 with the check, not Resume", () => {
		const out = html({ state: base({ stages: stagesWith({ ...gathered, probe: { status: "skipped", note: "old" }, plan: { status: "failed", error: "usage limit" } }) }) });
		assert.match(out, />Create the plan</);
		assert.doesNotMatch(out, />Resume</);
	});
	it("a plan made without the check says so and offers to fit it", () => {
		const out = html({ state: base({ awaiting: "confirm", plan: { ...plan(), fit: { by: "none", at: "t" } } as never, preview: preview(), stages: stagesWith(Object.fromEntries(STAGES.map((s) => [s, { status: s === "probe" ? "skipped" : "done" }]))) }) });
		assert.match(out, /not fitted to what you know yet/);
		assert.match(out, /Fit it to what I know/);
		const fitted = html({ state: base({ awaiting: "confirm", plan: { ...plan(), fit: { by: "check", at: "t" } } as never, preview: preview(), stages: stagesWith(Object.fromEntries(STAGES.map((s) => [s, { status: "done" }]))) }) });
		assert.doesNotMatch(fitted, /not fitted/);
	});
	it("shows every stage with its status, the running one with its note", () => {
		const out = html({ running: true, state: base({ stages: stagesWith({ roles: { status: "done" }, exams: { status: "running", note: "2 of 5: Tentamen 2023" }, skills: { status: "skipped", note: "No lecture material." } }) }) });
		for (const s of ["roles", "exams", "skills", "tags", "blueprint"]) assert.match(out, new RegExp(`data-stage="${s}"`));
		assert.match(out, /data-stage="exams" data-status="running"/);
		assert.match(out, /2 of 5: Tentamen 2023/);
		assert.match(out, /No lecture material\./);
		assert.doesNotMatch(out, /Yes, write/);
	});
	it("a failed stage shows its error and a button to resume", () => {
		const out = html({ state: base({ stages: stagesWith({ roles: { status: "done" }, exams: { status: "failed", error: "model timed out" } }) }) });
		assert.match(out, /data-stage="exams" data-status="failed"/);
		assert.doesNotMatch(out.replace(/<details.*?<\/details>/g, ""), /model timed out/, "raw text only inside the collapsed details");
		assert.match(out, /Resume/);
	});
	it("a usage-limit failure is calm words about what happens next, the raw text only in details", () => {
		const raw = "You've hit your 5-hour limit";
		const out = html({ state: base({ stages: stagesWith({ roles: { status: "done" }, exams: { status: "done" }, skills: { status: "done" }, tags: { status: "done" }, blueprint: { status: "done" }, plan: { status: "failed", error: raw } }) }) });
		assert.match(out, /Paused: the model&#x27;s usage limit was reached/);
		assert.match(out, /the draft so far is kept/);
		assert.doesNotMatch(out.replace(/<details.*?<\/details>/g, ""), /5-hour/);
	});
	it("the find-material box sits in phase 1, before phase 2", () => {
		const out = html({ find: <div data-testid="find-box" /> });
		assert.ok(out.indexOf("1. Gather the course") < out.indexOf('data-testid="find-box"') && out.indexOf('data-testid="find-box"') < out.indexOf("2. Create the plan"));
	});
	it("the preview shows the plan, StudyFlow's dry run, and the yes", () => {
		const out = html({ state: base({ awaiting: "confirm", plan: plan(), preview: preview(), stages: stagesWith(Object.fromEntries(STAGES.map((s) => [s, { status: "done" }]))) }) });
		assert.match(out, /Vectors/);
		assert.match(out, /Matrices/);
		assert.match(out, /Matrices act on Vectors/);
		assert.match(out, /1 h/);
		assert.doesNotMatch(out, /Left out|leave open/);
		assert.match(out, /4 items would be created/);
		assert.match(out, /Lab 1 has no date/);
		assert.match(out, /Yes, write it to StudyFlow/);
		assert.doesNotMatch(out, /disabled=""/);
	});
	it("the preview shows, per module, the StudyFlow part it links to (name, done) or 'new part'", () => {
		const p = preview();
		p.modules[0] = { ...p.modules[0]!, link: { ref: "hx:linear-algebra:m1", partId: "w_vectors", name: "Study vectors and dot products", done: true } } as never;
		p.dryRun.summary = "1 module linked to your existing StudyFlow parts, 1 added.";
		const out = html({ state: base({ awaiting: "confirm", plan: plan(), preview: p }) });
		assert.match(out, /1 module linked to your existing StudyFlow parts, 1 added\./);
		assert.match(out, /Vectors<\/span>\s*<span[^>]*>linked to your StudyFlow part &quot;Study vectors and dot products&quot;, done/);
		assert.match(out, /Matrices<\/span>\s*<span[^>]*>new part/);
		assert.doesNotMatch(out, /w_vectors/);
		const open = preview();
		open.modules[0] = { ...open.modules[0]!, link: { ref: "r", partId: "x", name: "Caches", done: false } } as never;
		assert.match(html({ state: base({ awaiting: "confirm", plan: plan(), preview: open }) }), /&quot;Caches&quot;, not done/);
	});
	it("a dry run that did not pass blocks the yes and says why", () => {
		const out = html({ state: base({ awaiting: "confirm", plan: plan(), preview: preview(false) }) });
		assert.match(out, /StudyFlow is not connected\./);
		assert.match(out, /<button[^>]*disabled=""[^>]*>Yes, write it to StudyFlow/);
	});
	it("after the yes it lists each module without raw ids", () => {
		const out = html({ state: base({ plan: plan(true), preview: preview(), applied: { at: "t", courseId: "LA1", key: "k" } as never }) });
		assert.match(out, /Written to StudyFlow/);
		assert.match(out, /Matrices/);
		assert.doesNotMatch(out, /node-0|hx:linear-algebra/);
		assert.doesNotMatch(out, /Yes, write/);
		assert.match(out, /href="\/folder\/linear-algebra"/);
	});
	it("shows an error from the server", () => {
		assert.match(html({ error: "Unknown action." }), /Unknown action\./);
	});
});
