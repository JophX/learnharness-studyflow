/**
 * The course page is a pure function of independent fact dimensions. This walks the FULL CROSS PRODUCT of the dimensions'
 * value sets (generated from the table in course-state.ts, never hand-listed) and asserts the invariants on every one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allFacts, combinationCount, courseView, dueSoon, DIMENSIONS, setupWording, type CourseContext, type CourseFacts } from "../src/core/course-state.ts";

const ctx: CourseContext = { slug: "prestanda", title: "PRESTANDA", dateText: "14 Jan", passed: ["Lab 1", "Lab 2"], unpassed: ["Written exam"], partsTotal: 3, openWork: 1, attempt: 2, awaiting: { what: "Written exam", dateText: "23 Oct", sat: true } };
const SF = /studyflow/i;

describe("course state: the whole cross product", () => {
	it("covers every combination the dimensions allow", () => {
		let n = 0;
		for (const _ of allFacts()) n++;
		assert.equal(n, combinationCount());
		assert.equal(n, Object.values(DIMENSIONS).reduce((a, v) => a * v.length, 1));
		assert.ok(n > 100_000, `only ${n}`);
	});

	it("holds every invariant in every combination", () => {
		const bad: string[] = [];
		const fail = (f: CourseFacts, why: string) => { if (bad.length < 12) bad.push(`${why}: ${JSON.stringify(f)}`); };
		for (const f of allFacts()) {
			const v = courseView(f, ctx);
			const sf = f.link === "linked" || f.link === "created-here";
			const all = [v.primary, ...v.secondary];
			const eff = sf ? f : { ...f, sfPlan: "none" as const, sitting: "none" as const, history: "first-time" as const };
			const awaiting = eff.history === "awaiting-result";
			const past = eff.sitting === "all-past" || ((eff.sitting === "first-upcoming" || eff.sitting === "resit-upcoming") && eff.time === "over");
			const upcoming = eff.sitting === "first-upcoming" || eff.sitting === "resit-upcoming";

			// exactly one primary action, at most two others, none repeated
			if (!v.primary?.kind || !v.primary.label || !v.primary.href) fail(f, "no primary");
			if (v.secondary.length > 3) fail(f, "more than three secondary");
			if (new Set(all.map((a) => a.kind)).size !== all.length) fail(f, "repeated action");

			// StudyFlow wording only where the course is in StudyFlow; lost / unreachable say so plainly in the facts line
			const text = JSON.stringify({ all, w: [v.wording.previewHeading, v.wording.previewSummary(2, 1), v.wording.confirmLabel, v.wording.appliedHeading] });
			if (!sf && SF.test(text)) fail(f, "StudyFlow wording on a course not in it");
			if (f.link === "none" && v.factsLine) fail(f, "facts line without StudyFlow");
			if ((f.link === "lost" || f.link === "unreachable") && !(v.factsLine && SF.test(v.factsLine))) fail(f, "lost/unreachable not said");
			if (sf && !v.factsLine) fail(f, "no facts line");

			// wording: a course that came from StudyFlow gets "Adding N ... in StudyFlow", never "set up in" / "goes to"
			const w = setupWording(f.link, "PRESTANDA");
			const lines = [w.previewHeading, w.previewSummary(3, 2), w.previewSummary(0, 2), w.confirmLabel, w.appliedHeading, ...all.map((a) => a.label)].join(" | ");
			if (/set up in StudyFlow|goes to StudyFlow|what goes to/i.test(lines)) fail(f, "forbidden StudyFlow phrase");
			if (f.link === "linked" && !/Adding 3 new parts to PRESTANDA in StudyFlow · 2 already there/.test(w.previewSummary(3, 2))) fail(f, "linked wording");

			// nothing ever asks the learner what they know (user, 11 Nov): the view has no know-check action; with nothing known the step is to study
			if (all.some((a) => (a.kind as string) === "probe" || /\?probe=/.test(a.href) || /what you (still|already) know|said you know|remember of it/i.test(a.label))) fail(f, "asks what the learner knows");
			// a course not set up leads with setting it up (user, 12 Nov: "That is what I should be seeing when I've started a new course")
			if (f.setup === "idle" && f.appPlan === "none" && !past && (v.primary.kind !== "setup" || v.primary.label !== "Set up this course")) fail(f, "a course not set up does not lead with setting it up");
			if (f.knowledge === "unknown" && f.setup === "idle" && f.appPlan === "none" && f.material === "none" && v.primary.kind === "study") fail(f, "study offered with nothing to study from");

			// nothing StudyFlow knows is asked; the probe carries it
			if (v.probe.known) {
				if (v.probe.ask.includes("status")) fail(f, "asks status StudyFlow knows");
				if (upcoming && v.probe.ask.includes("examDate")) fail(f, "asks a date StudyFlow has");
			} else if (!v.probe.ask.includes("status")) fail(f, "does not ask status when nothing is known");
			if (!sf && v.probe.known) fail(f, "known without StudyFlow");

			// a resit or partly-passed course targets the next sitting and the unpassed parts
			if (sf && eff.history !== "first-time" && !past) {
				if (v.target.parts !== "unpassed" || v.probe.focus !== "unpassed") fail(f, "not aimed at the unpassed parts");
			}
			if (upcoming && !past && v.target.sitting !== "next") fail(f, "not aimed at the next sitting");
			if ((v.primary.kind === "study" || v.primary.kind === "setup") && upcoming && !past && f.setup === "idle") {
				if (!v.goal || !/^Get ready for the (re-exam|exam)/.test(v.goal)) fail(f, "goal does not name the sitting");
				if (eff.sitting === "resit-upcoming" && !/re-exam/.test(v.goal ?? "")) fail(f, "resit not named");
			}
			// the goal is said once: buttons never repeat it, and there is none after the exam
			if (all.some((a) => /get ready for/i.test(a.label))) fail(f, "goal repeated in a button");
			if (all.some((a) => a.label.length > 48)) fail(f, "long button label");
			if (past && v.goal) fail(f, "goal after the exam");
			// dates being past is never phrased as "passed"
			if (v.factsLine && /sittings?( so far)? (has|have) passed/i.test(v.factsLine)) fail(f, "past dates phrased as passed");
			// an exam sat with no result yet: said in the facts line, the result asked for beside the way on
			if (sf && awaiting) {
				if (!v.factsLine || !/result not in yet/.test(v.factsLine)) fail(f, "awaiting result not said");
				if (!all.some((a) => a.kind === "result")) fail(f, "awaiting result without the result action");
			} else if (all.some((a) => a.kind === "result")) fail(f, "result asked for with nothing awaiting");

			// all sittings past or no time: no "get ready for the exam"
			if (past && all.some((a) => /get ready/i.test(a.label))) fail(f, "exam prep after the exam");
			if (past && v.flags.examPrep) fail(f, "examPrep flag after the exam");
			if (past && !all.some((a) => ["practice", "review", "study"].includes(a.kind)) && f.setup === "idle" && !(f.material === "none" && f.appPlan === "none" && f.knowledge === "unknown")) fail(f, "no practice/review");

			// setup running / failed: progress or the failure, never a second "Set up"
			if (f.setup === "running" && v.primary.kind !== "progress") fail(f, "running without progress");
			if (f.setup === "failed" && v.primary.kind !== "retry-setup") fail(f, "failed without retry");
			if (f.setup === "awaiting-probe" && v.primary.label !== "Continue setting up: create the plan") fail(f, "a setup waiting for Create the plan does not carry on from its page");
			if (f.setup === "awaiting-confirm" && (v.primary.kind !== "setup" || v.primary.label !== "Look at your plan")) fail(f, "a plan waiting for the yes does not lead with looking at it");
			if (f.setup !== "idle" && f.setup !== "awaiting-confirm" && all.some((a) => a.kind === "setup" || a.kind === "refresh-plan")) fail(f, "a second setup while setup is not idle");

			// a stale plan offers a refresh, not a fresh setup
			if (f.appPlan === "stale" && f.setup === "idle" && !past) {
				if (all.some((a) => a.kind === "setup")) fail(f, "fresh setup on a stale plan");
				if (f.knowledge !== "unknown" && v.primary.kind !== "refresh-plan") fail(f, "stale plan without refresh");
			}
			if (f.appPlan === "built" && f.setup !== "awaiting-confirm" && all.some((a) => a.kind === "setup")) fail(f, "setup offered on a built plan");

			// material: asked for only when nothing else (the know-check, StudyFlow's parts, a plan) can start the course
			if (v.primary.kind === "walk" || v.primary.kind === "add-files") {
				if (!(f.material === "none" && eff.sfPlan === "none" && f.appPlan === "none" && f.setup === "idle")) fail(f, "material asked while something else can start");
			}
			if (f.material === "none" && f.walk === "idle" && f.appPlan === "none" && f.setup === "idle" && !past && !awaiting && !all.some((a) => a.kind === "walk")) fail(f, "the Canvas walk is not offered");
			if (f.walk === "done" && all.some((a) => a.kind === "walk")) fail(f, "walk offered after it finished");
			if (v.primary.kind === "walk" && !/Canvas/.test(v.primary.label)) fail(f, "walk label");
		}
		assert.deepEqual(bad, [], `${bad.length} violations (first ones)`);
	});
});

describe("course state: readable cases", () => {
	const base: CourseFacts = { link: "linked", sfPlan: "parts-with-progress", sitting: "resit-upcoming", history: "failed-before", material: "some", knowledge: "unknown", appPlan: "none", time: "plenty", setup: "idle", walk: "idle" };

	it("PRESTANDA: linked, parts, resit, failed before, some material, unknown knowledge, no plan: set it up first, studying beside", () => {
		const v = courseView(base, ctx);
		assert.equal(v.primary.kind, "setup");
		assert.equal(v.goal, "Get ready for the re-exam 14 Jan");
		assert.equal(v.primary.label, "Set up this course");
		assert.equal(v.secondary[0]?.kind, "study");
		assert.equal(v.factsLine, "In StudyFlow: Re-exam 14 Jan (attempt 2) · 2 of 3 parts passed · 1 open assignment");
		assert.deepEqual(v.target, { sitting: "next", parts: "unpassed" });
		assert.equal(v.probe.known?.unpassed[0], "Written exam");
		assert.deepEqual(v.probe.ask, ["grade", "worstQuestions"]);
	});

	it("AI: made here, nothing in StudyFlow yet, no material: setting it up leads, the Canvas walk beside it, never a study button", () => {
		const v = courseView({ ...base, link: "created-here", sfPlan: "none", sitting: "none", history: "first-time", material: "none" }, { slug: "ai", title: "AI" });
		assert.equal(v.primary.kind, "setup");
		assert.deepEqual(v.secondary.map((a) => a.kind), ["walk", "add-files"]);
		assert.deepEqual(v.probe.ask, ["status", "examDate", "grade"]);
		assert.equal(v.wording.previewSummary(4, 0), "Creating AI in StudyFlow with 4 parts");
	});

	it("an app-only course never mentions StudyFlow", () => {
		const v = courseView({ ...base, link: "none", knowledge: "shown", appPlan: "built" }, { slug: "x", title: "X", lesson: { title: "Caches", started: false, first: false } });
		assert.equal(v.primary.label, "Next lesson: Caches");
		assert.doesNotMatch(JSON.stringify(v), SF);
	});

	it("a course StudyFlow lost keeps working and says so", () => {
		const v = courseView({ ...base, link: "lost", knowledge: "shown" }, ctx);
		assert.match(v.factsLine!, /no longer has this course/);
		assert.equal(v.primary.kind, "setup");
	});

	it("after the exam: practice or review, never exam prep", () => {
		const v = courseView({ ...base, sitting: "all-past", knowledge: "shown", appPlan: "built" }, ctx);
		assert.equal(v.primary.kind, "practice");
		assert.ok(v.secondary.some((a) => a.kind === "review"));
		assert.ok(v.secondary.some((a) => a.label === "Add the re-exam date in StudyFlow"));
		assert.match(v.factsLine!, /No later sitting is booked/);
	});

	it("PRESTANDA as StudyFlow has it: exam sat, result not in, a re-exam booked", () => {
		const v = courseView({ ...base, history: "awaiting-result" }, { ...ctx, passed: [], unpassed: ["Written exam", "Assignment"] });
		assert.equal(v.goal, "Get ready for the re-exam 14 Jan");
		assert.equal(v.factsLine, "In StudyFlow: Written exam sat 23 Oct, result not in yet · Re-exam 14 Jan (attempt 2) · 0 of 3 parts passed · 1 open assignment");
		assert.equal(v.primary.kind, "setup");
		assert.deepEqual(v.secondary.map((a) => a.kind), ["result", "study"]);
	});

	it("AI: parts in StudyFlow, no material, nothing known: the plan from the StudyFlow outline leads, the Canvas walk beside it", () => {
		const v = courseView({ ...base, history: "first-time", sitting: "resit-upcoming", material: "none" }, ctx);
		assert.equal(v.primary.kind, "setup");
		assert.deepEqual(v.secondary.map((a) => a.kind), ["walk", "add-files"]);
	});

	it("a running setup shows progress, a failed one a retry", () => {
		assert.equal(courseView({ ...base, setup: "running" }, ctx).primary.kind, "progress");
		assert.equal(courseView({ ...base, setup: "failed" }, ctx).primary.kind, "retry-setup");
	});
});

describe("the re-exam date ask follows the exams left", () => {
	const facts: CourseFacts = { link: "linked", sfPlan: "parts-with-progress", sitting: "all-past", history: "failed-before", material: "some", knowledge: "shown", appPlan: "built", time: "plenty", setup: "idle", walk: "idle" };
	const asks = (c: CourseContext) => [courseView(facts, c).primary, ...courseView(facts, c).secondary].some((a) => a.label === "Add the re-exam date in StudyFlow");
	it("exam passed, assignment left: no re-exam ask", () => {
		assert.equal(asks({ slug: "p", title: "P", passed: ["Written exam"], unpassed: ["Assignment: String Hash Tables"], unpassedExams: [], partsTotal: 2 }), false);
	});
	it("exam unpassed, every sitting past: the ask stays", () => {
		assert.equal(asks({ slug: "p", title: "P", passed: [], unpassed: ["Written exam"], unpassedExams: ["Written exam"], partsTotal: 1 }), true);
	});
});

describe("the course page leads with the course's real next thing (12 Nov)", () => {
	// A course that is set up (a plan built); one that is not leads with setting it up, the task beside it (last test).
	const facts: CourseFacts = { link: "linked", sfPlan: "parts-with-progress", sitting: "first-upcoming", history: "first-time", material: "some", knowledge: "unknown", appPlan: "built", time: "plenty", setup: "idle", walk: "idle" };
	const c: CourseContext = { slug: "cg", title: "Computer Graphics", unpassed: ["Written exam"], unpassedExams: ["Written exam"], partsTotal: 2 };
	it("not set up: setting it up leads, the task planned today right beside it", () => {
		const v = courseView({ ...facts, appPlan: "none" }, { ...c, next: { label: "Continue: OpenGL 4.5 pipeline and GLFW", detail: "Project · planned 08:00" } });
		assert.equal(v.primary.label, "Set up this course");
		assert.equal(v.secondary[0]?.kind, "task");
	});
	it("a task planned today leads, exam prep stays beside it", () => {
		const v = courseView(facts, { ...c, next: { label: "Continue: OpenGL 4.5 pipeline and GLFW", detail: "Project · planned 08:00" } });
		assert.equal(v.primary.kind, "task");
		assert.equal(v.primary.label, "Continue: OpenGL 4.5 pipeline and GLFW");
		assert.ok(v.secondary.some((a) => a.kind === "study"));
	});
	it("a deadline leads when it is the pick", () => {
		const v = courseView(facts, { ...c, next: { label: "Work on Assignment 2 – Scientific papers", detail: "due tomorrow" } });
		assert.equal(v.primary.kind, "task");
		assert.match(v.primary.label, /Assignment 2/);
	});
	it("exam passed, one assignment left: that part leads, not exam prep", () => {
		const v = courseView({ ...facts, sitting: "all-past" }, { slug: "pp", title: "Performance Programming", passed: ["Written exam"], unpassed: ["Assignment: String Hash Tables"], unpassedExams: [], partsTotal: 2 });
		assert.equal(v.primary.kind, "part");
		assert.match(v.primary.label, /String Hash Tables/);
	});
	it("nothing planned and the exam is next: exam prep still leads", () => {
		assert.equal(courseView(facts, c).primary.kind, "study");
	});
	it("a course made here shows its planning as the primary while it runs", () => {
		const v = courseView({ ...facts, link: "created-here", sfPlan: "none", sitting: "none", setup: "running" }, { slug: "t", title: "T", own: true });
		assert.equal(v.primary.kind, "progress");
		assert.match(v.primary.label, /lesson plan/i);
	});

	describe("work due soon leads whatever the setup state (12 Nov)", () => {
		const NOW = Date.UTC(2026, 10, 12, 20, 30);
		const H = 3_600_000;
		const hand = (inH: number, workHours?: number) => ({ label: "Work on Assignment 2 – Scientific papers", detail: "due tomorrow", dueAtMs: NOW + inH * H, ...(workHours ? { workHours } : {}) });
		const notSet: CourseFacts = { ...facts, appPlan: "none" };
		it("not set up + a task due tomorrow: the task is primary, setup stays beside it", () => {
			const v = courseView(notSet, { ...c, now: NOW, next: hand(20) });
			assert.equal(v.primary.kind, "task");
			assert.match(v.primary.label, /Assignment 2/);
			assert.ok(v.secondary.some((a) => a.kind === "setup"));
		});
		it("not set up + nothing due soon: setup is primary", () => {
			assert.equal(courseView(notSet, { ...c, now: NOW }).primary.kind, "setup");
			assert.equal(courseView(notSet, { ...c, now: NOW, next: hand(24 * 9) }).primary.kind, "setup");
			assert.equal(courseView(notSet, { ...c, now: NOW, next: { label: "Continue: x", detail: "planned 08:00" } }).primary.kind, "setup");
		});
		it("a task with much work left counts as soon earlier: estimate plus a day", () => {
			assert.equal(courseView(notSet, { ...c, now: NOW, next: hand(72, 60) }).primary.kind, "task");
			assert.equal(dueSoon(NOW + 72 * H, NOW, 2), false);
			assert.equal(dueSoon(NOW - H, NOW), true);
		});
		it("not set up + an exam in a day: studying for it leads, setup beside", () => {
			const v = courseView(notSet, { ...c, now: NOW, dateAt: NOW + 30 * H, dateText: "Fri 13 Nov" });
			assert.equal(v.primary.kind, "study");
			assert.ok(v.secondary.some((a) => a.kind === "setup"));
			assert.equal(courseView(notSet, { ...c, now: NOW, dateAt: NOW + 20 * 24 * H, dateText: "2 Dec" }).primary.kind, "setup");
		});
		it("waiting on Create the plan (MB live, 21:58): a task due tomorrow still leads, and studying never disappears", () => {
			const waiting: CourseFacts = { ...notSet, setup: "awaiting-probe" };
			const v = courseView(waiting, { ...c, now: NOW, next: hand(20) });
			assert.equal(v.primary.kind, "task");
			assert.ok(v.secondary.some((a) => a.kind === "progress"), "Create the plan stays beside the due work");
			const calm = courseView(waiting, { ...c, now: NOW, next: hand(24 * 9) });
			assert.equal(calm.primary.kind, "progress");
			assert.ok(calm.secondary.some((a) => a.kind === "task") && calm.secondary.some((a) => a.kind === "study"), "the next task and studying stay reachable");
		});
		it("a running setup still shows progress even with work due", () => {
			assert.equal(courseView({ ...notSet, setup: "running" }, { ...c, now: NOW, next: hand(5) }).primary.kind, "progress");
		});
	});
});

it("every setup state names the right next step", () => {
	const base: CourseFacts = { link: "linked", sfPlan: "parts-with-progress", sitting: "resit-upcoming", history: "failed-before", material: "some", knowledge: "unknown", appPlan: "none", time: "plenty", setup: "idle", walk: "idle" };
	const c = { slug: "mb", title: "Mobile Robotics" };
	const lead = (setup: CourseFacts["setup"], ctx = c) => courseView({ ...base, setup }, ctx).primary;
	assert.equal(lead("running").label, "Setting up: see how far it is");
	assert.equal(lead("running", { ...c, own: true } as typeof c).label, "Writing your lesson plan");
	assert.equal(lead("awaiting-probe").label, "Continue setting up: create the plan");
	assert.equal(lead("failed").kind, "retry-setup");
	const confirm = courseView({ ...base, setup: "awaiting-confirm" }, { ...c, lastChat: { title: "Mobile Robotics check stopped before" } });
	assert.equal(confirm.primary.kind, "setup");
	assert.equal(confirm.primary.label, "Look at your plan");
	assert.ok(!/set up this course|create the plan/i.test(confirm.primary.label));
	assert.ok(!confirm.secondary.some((a) => a.kind === "setup"));
	// applied: the plan is built, the lesson leads
	assert.notEqual(courseView({ ...base, appPlan: "built", knowledge: "claimed", setup: "idle" }, c).primary.label, "Look at your plan");
});

it("the files receipt says the plan is ready when it waits for the yes", async () => {
	const { materialReceipt } = await import("../src/core/material-receipt.ts");
	const f = { id: "a", at: "2026-11-13T00:00:00Z", door: "upload", stage: "done" as const, docs: [], same: [], refused: [], course: { passed: false, plan: false } };
	assert.match(materialReceipt(f).next.text, /Create the plan/);
	const w = materialReceipt({ ...f, course: { passed: false, plan: false, confirm: true } }).next;
	assert.equal(w.kind, "confirm-plan");
	assert.match(w.text, /plan is ready/);
	assert.doesNotMatch(w.text, /Create the plan/);
});
