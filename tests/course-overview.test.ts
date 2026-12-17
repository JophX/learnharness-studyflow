/**
 * The course page's overview (13 Nov redesign): the plan as one line per module, what is left to pass as one data-driven list
 * (StudyFlow's parts and dated work merged), and the runway from the plan's start to the exam.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { partName, passRows, planOverview, runwayModel, setupSteps, splitTitle, PIN_GAP } from "../src/core/course-overview.ts";
import type { CoursePlan, Module, Skill } from "../src/core/contracts/course-plan.ts";

const skill = (id: string, examWeight = 0, plannedMin = 10): Skill => ({ id, statement: `can ${id}`, concepts: [], requires: [], plannedMin, examWeight, depth: "working" });
const mod = (id: string, title: string, targetDate: string, skills: Skill[]): Module => ({ id, title, why: "", requires: [], skills, brief: { wayIn: "", analogies: [], experiences: [], misconceptions: [], tieTogether: "", examItems: [] }, supports: [], targetDate });
const plan = {
	modules: [
		mod("m1", "Where the robot is: pose and frames", "2026-11-16", [skill("m1.k1"), skill("m1.k2"), skill("m1.k3", 0, 20)]),
		mod("m2", "Sensors to a grid", "2026-11-25", [skill("m2.k1", 0.4, 30), skill("m2.k2", 0.3, 30)]),
		mod("m3", "Planning a route: grids and landmarks", "2026-12-10", [skill("m3.k1", 0.05), skill("m3.k2", 0.05)]),
	],
	mocks: [{ date: "2027-01-04" }, { date: "2027-01-08" }] as unknown as CoursePlan["mocks"],
	fit: { by: "check" as const, at: "2026-11-13T01:45:00.000Z", held: ["m1.k1", "m1.k2"] },
	revisions: [],
};

describe("the plan, one line per module", () => {
	it("splits names, marks what is held and what weighs on the exam, and starts where the check says", () => {
		const o = planOverview({ plan, stage: "confirm", known: new Set(plan.fit.held), lessonStatus: () => undefined, canKeep: true });
		assert.deepEqual(o.modules.map((m) => [m.name, m.sub ?? "", m.known.map(Number).join(""), m.big]), [
			["Where the robot is", "pose and frames", "110", false],
			["Sensors to a grid", "", "00", true],
			["Planning a route", "grids and landmarks", "00", false],
		]);
		assert.equal(o.current, "m1");
		assert.deepEqual(o.mocks, ["2027-01-04", "2027-01-08"]);
		assert.equal(o.minutes, 120);
		assert.deepEqual(o.knownIn, ["Where the robot is"]);
		assert.equal(o.fit, "check");
		assert.equal(o.canKeep, true);
	});
	it("a live plan is on its first module not done; a waiting plan shows no progress", () => {
		const status = (id: string) => (id === "m1" ? "done" : id === "m2" ? "doing" : undefined);
		const live = planOverview({ plan, stage: "live", known: new Set(), lessonStatus: status });
		assert.deepEqual(live.modules.map((m) => m.status), ["done", "doing", "todo"]);
		assert.equal(live.current, "m2");
		const waiting = planOverview({ plan, stage: "confirm", known: new Set(), lessonStatus: status });
		assert.ok(waiting.modules.every((m) => m.status === "todo"));
	});
	it("a title with no colon is all name", () => {
		assert.deepEqual(splitTitle("From a sonar echo to an occupancy grid"), { name: "From a sonar echo to an occupancy grid" });
	});
	it("before a plan: the setup's stages as three steps", () => {
		assert.deepEqual(setupSteps({ roles: { status: "done" }, exams: { status: "done" }, skills: { status: "done" }, tags: { status: "skipped" }, blueprint: { status: "done" }, probe: { status: "running" } }), { read: "done", check: "running", write: "todo" });
		assert.deepEqual(setupSteps(undefined), { read: "todo", check: "todo", write: "todo" });
	});
});

describe("what is left to pass: one list, from the data", () => {
	const at = (d: string) => new Date(`${d}T12:00:00`).getTime();
	const input = {
		passed: [] as string[],
		unpassed: ["Assignment 2- Scientific papers (10p)", "Assignment 1- Basic ROS (10 p)", "Assignment 3- Autonomous Exploration and Navigation 30p)", "First exam"],
		exams: ["First exam"],
		work: [
			{ title: "Assignment 2- Scientific papers (10p)", dueAtMs: at("2026-11-13") },
			{ title: "Redovisning", dueAtMs: at("2026-11-27"), remainingHours: 5 },
			{ title: "Assignment 1- Basic ROS (10 p)", dueAtMs: at("2026-11-27") },
			{ title: "Digital tentamen Inspera", dueAtMs: at("2027-01-11"), kind: "exam" },
		],
		examAtMs: at("2027-01-11"),
		now: at("2026-11-13"),
		leading: "Work on Assignment 2 – Scientific papers",
	};
	it("parts take their task's date, the exam the sitting, other dated work is a deadline of its own; only the leading work is marked", () => {
		const rows = passRows(input);
		assert.deepEqual(rows.map((r) => [r.title, r.sub ?? "", r.kind, r.hot]), [
			["Assignment 2", "Scientific papers, 10 p", "part", true],
			["Assignment 1", "Basic ROS, 10 p", "part", false],
			["Presentation", "About 5 h of work", "deadline", false],
			["First exam", "", "part", false],
			["Assignment 3", "Autonomous Exploration and Navigation, 30 p", "part", false],
		]);
		assert.equal(rows.filter((r) => r.hot).length, 1);
	});
	it("a passed part is listed first, as passed; nothing is marked when the page leads with something else", () => {
		const rows = passRows({ ...input, passed: ["Assignment 2- Scientific papers (10p)"], unpassed: input.unpassed.slice(1), leading: undefined });
		assert.deepEqual([rows[0]!.title, rows[0]!.passed], ["Assignment 2", true]);
		assert.ok(rows.every((r) => !r.hot));
	});
	it("a part name reads plainly", () => {
		assert.deepEqual(partName("Assignment 3- Autonomous Exploration and Navigation 30p)"), { title: "Assignment 3", sub: "Autonomous Exploration and Navigation, 30 p" });
		assert.deepEqual(partName("Written exam"), { title: "Written exam" });
	});
});

describe("the runway", () => {
	const at = (d: string) => new Date(`${d}T12:00:00`).getTime();
	const short = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
	const o = planOverview({ plan, stage: "confirm", known: new Set(), lessonStatus: () => undefined });
	it("modules are segments up to their dates, revision runs to the exam, today is the plan's start", () => {
		const r = runwayModel({ today: "2026-11-13", exam: "2027-01-11", plan: o, deadlines: [], short })!;
		assert.deepEqual(r.segments.map((s) => [s.key, s.state, s.label ?? ""]), [["m1", "cur", "1"], ["m2", "todo", "2"], ["m3", "todo", "3"], ["revise", "revise", "Revise"]]);
		assert.equal(r.segments[r.segments.length - 1]!.to, 1);
		assert.equal(r.today, 0);
	});
	it("deadlines too close share one pin; the mock exams are one pin", () => {
		const r = runwayModel({ today: "2026-11-13", exam: "2027-01-11", plan: o, deadlines: [{ title: "Assignment 2", at: at("2026-11-13") }, { title: "Assignment 1", at: at("2026-11-27") }, { title: "Presentation", at: at("2026-11-27") }], hotAt: at("2026-11-13"), short })!;
		assert.deepEqual(r.pins.map((p) => [p.title, p.sub, p.hot]), [["Assignment 2", "13 Nov", true], ["Assignment 1", "27 Nov, and Presentation", false], ["Mock exams", "4 Jan and 8 Jan", false]]);
		for (let i = 1; i < r.pins.length; i++) assert.ok(r.pins[i]!.at - r.pins[i - 1]!.at >= PIN_GAP);
	});
	it("no plan yet: one dotted span; no span at all: nothing to draw", () => {
		assert.deepEqual(runwayModel({ today: "2026-11-13", exam: "2027-01-11", deadlines: [], short })!.segments.map((s) => s.state), ["ghost"]);
		assert.equal(runwayModel({ today: "2027-01-11", exam: "2027-01-11", deadlines: [], short }), null);
	});
});
