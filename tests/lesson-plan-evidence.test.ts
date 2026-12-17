/** The evidence pack (docs/LESSON_ARCHITECTURE.md 3.3, 10.4): course files read-only, a one-time machine probe, dates only in deadlines.md. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { PATHS } from "../config.ts";
import { buildEvidence } from "../src/server/lesson-plan/evidence.ts";
import { findCourseRoots, scanCourseFiles } from "../src/server/lesson-plan/course-files.ts";
import { ensureMachine, machineHas, probeMachine, type Run } from "../src/server/lesson-plan/machine-probe.ts";
import { writeStoredZip } from "./helpers/make-zip.ts";

const MAKEFILE = "CXX=g++\n.PHONY: checkpoint_run clean\ncheckpoint_run: tools/glcheckpoint\n\t./tools/glcheckpoint\nclean:\n\trm -f tools/glcheckpoint\n";
const VSHADER = "// once per vertex, vPosition will hold the position of that vertex\nvoid main() {}\n";
const NOTES = "See https://learnopengl.com/Getting-started/Hello-Triangle\nmake checkpoint_run\n";

function fixture() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ev-"));
	const dir = path.join(root, "Workshop 1");
	fs.mkdirSync(path.join(dir, "shaders"), { recursive: true });
	fs.writeFileSync(path.join(dir, "Makefile"), MAKEFILE);
	fs.writeFileSync(path.join(dir, "shaders", "vshader.glsl"), VSHADER);
	fs.writeFileSync(path.join(dir, "notes.txt"), NOTES);
	const zipFile = path.join(root, "ws1.zip");
	const mk = Buffer.from(MAKEFILE), vs = Buffer.from(VSHADER);
	writeStoredZip(zipFile, [
		{ name: "workshops/Makefile", size: mk.length, fill: () => mk },
		{ name: "workshops/ws1/shaders/vshader.glsl", size: vs.length, fill: () => vs },
		{ name: "workshops/third_party/glad/glad.c", size: 10 },
	]);
	return { root, dir, zipFile };
}
const listing = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String).sort();

const fakeRun = (calls: string[] = []): Run => async (file, args) => {
	calls.push(`${file} ${args.join(" ")}`);
	const tool = /^(where|which)$/.test(file) ? args[0]! : path.basename(file).replace(/\.\w+$/, "");
	const have = ["make", "g++", "git"];
	if (/^(where|which)$/.test(file)) return have.includes(tool) ? { ok: true, out: `C:\\tools\\${tool}.exe` } : { ok: false, out: "" };
	if (file === "wsl") return { ok: false, out: "" };
	return { ok: true, out: `${tool} 1.2.3` };
};

describe("course files, read only", () => {
	it("lists a folder and a zip, reads text, skips third_party, and writes nothing to them", () => {
		const f = fixture();
		const before = listing(f.root);
		const scan = scanCourseFiles([f.dir, f.zipFile], "vertex shader");
		assert.ok(scan.entries.some((e) => e.display.endsWith("shaders" + path.sep + "vshader.glsl") || e.display.endsWith("shaders/vshader.glsl")));
		assert.ok(scan.entries.some((e) => e.display === `${f.zipFile}!/workshops/Makefile` && e.inner === "workshops/Makefile"));
		assert.ok(scan.texts.some((t) => t.text.includes("once per vertex")));
		assert.ok(!scan.entries.some((e) => /third_party/.test(e.display)), "third_party is skipped");
		assert.deepEqual(listing(f.root), before, "nothing was written, extracted or created next to the course files");
	});
	it("finds a course's folder by a document name it has in the library, and drops a zip whose folder is also found", () => {
		const f = fixture();
		const found = findCourseRoots(["vshader.glsl"], [f.root]);
		assert.ok(found.includes(f.dir));
		assert.ok(found.includes(f.zipFile));
		fs.mkdirSync(path.join(f.root, "ws1"));
		fs.writeFileSync(path.join(f.root, "ws1", "vshader.glsl"), VSHADER);
		assert.ok(!findCourseRoots(["vshader.glsl"], [f.root]).includes(f.zipFile), "the zip is the same material as its folder");
	});
});

describe("the machine probe", () => {
	it("runs only where and --version, once, and saves the result", async () => {
		const calls: string[] = [];
		const m = await ensureMachine(fakeRun(calls));
		assert.ok(m.tools.make && m.tools["g++"] && m.tools.ros2 === null);
		assert.ok(calls.every((c) => /^(where|which) \S+$|--version$|^wsl --status$/.test(c)), calls.join("\n"));
		assert.ok(fs.existsSync(path.join(PATHS.data, "learner", "machine.json")));
		const n = calls.length;
		await ensureMachine(fakeRun(calls));
		assert.equal(calls.length, n, "the second call reads machine.json and probes nothing");
		assert.equal(machineHas(m, "make"), true);
		assert.equal(machineHas(m, "a C++ compiler"), true);
		assert.equal(machineHas(m, "ros2"), false);
	});
	it("a missing tool is null, never a throw", async () => {
		const m = await probeMachine(async () => ({ ok: false, out: "" }));
		assert.ok(Object.values(m.tools).every((t) => t === null));
	});
});

describe("buildEvidence", () => {
	it("gives V9 the real paths, make targets and URLs, and keeps dates in deadlines.md alone", async () => {
		const f = fixture();
		const before = listing(f.root);
		const pack = await buildEvidence({ course: "cg", lesson: "t-gl", title: "OpenGL pipeline and GLFW", topic: "OpenGL pipeline and GLFW", searchRoots: [], extraRoots: [f.dir, f.zipFile], probe: fakeRun() });
		assert.ok(pack.evidence.paths.some((p) => p.endsWith("vshader.glsl")));
		assert.ok(pack.evidence.paths.includes("workshops/ws1/shaders/vshader.glsl"), "the path inside the zip is allowed too");
		assert.ok(pack.evidence.paths.includes("Workshop 1/shaders/vshader.glsl"), "a folder file can be cited with forward slashes from its root folder");
		assert.ok(pack.evidence.commands.includes("make checkpoint_run"));
		assert.ok(pack.evidence.commands.includes("make --version"));
		assert.ok(!pack.evidence.commands.includes("ros2 topic list"), "no ROS commands on a machine without ROS");
		assert.ok(pack.evidence.urls.includes("https://learnopengl.com/Getting-started/Hello-Triangle"));
		for (const name of ["lesson.json", "learner.md", "history.md", "deadlines.md", "material.md", "local-files.md", "machine.json"]) assert.ok(fs.existsSync(path.join(pack.dir, name)), name);
		const dated = /\b20\d\d-\d\d-\d\d\b/;
		for (const name of ["lesson.json", "learner.md", "history.md", "material.md", "local-files.md"]) assert.ok(!dated.test(fs.readFileSync(path.join(pack.dir, name), "utf8")), `${name} holds no date`);
		assert.match(pack.digest, /Evidence folder/);
		assert.equal(pack.blockMinutes, 45);
		assert.deepEqual(listing(f.root), before, "the course folder is untouched");
	});
	it("the input key moves with the material and the minutes bucket, not with the clock", async () => {
		const f = fixture();
		const req = { course: "cg", lesson: "t-gl", title: "x", topic: "gl pipeline", searchRoots: [], extraRoots: [f.dir], probe: fakeRun() };
		const a = await buildEvidence(req);
		const b = await buildEvidence(req);
		assert.equal(a.key, b.key);
		fs.writeFileSync(path.join(f.dir, "extra.txt"), "new file");
		assert.notEqual((await buildEvidence(req)).key, a.key, "a new course file changes the key");
		assert.notEqual((await buildEvidence({ ...req, blockMinutes: 90 })).key, a.key);
		assert.equal((await buildEvidence({ ...req, blockMinutes: 44 })).key, (await buildEvidence({ ...req, blockMinutes: 46 })).key, "same 45 bucket");
	});
});

describe("the planner reads what the State block reads about the learner", () => {
	it("learner.md carries how they work (from closed steps) once there are enough of them", async () => {
		const { appendStepRecord } = await import("../src/store/step-records.ts");
		for (let i = 0; i < 4; i++) appendStepRecord({ at: "2026-11-10T10:00:00Z", chat: "pl1", node: `s${i}`, title: "t", concepts: [], uses: [], kind: "decide", help: i === 3 ? "shown" : "alone", stalls: 0, minutes: 7 }, `pl1-${i}`);
		const pack = await buildEvidence({ course: "pl-course", lesson: "t-x", title: "X", topic: "x", probe: fakeRun(), searchRoots: [] });
		const learner = fs.readFileSync(path.join(pack.dir, "learner.md"), "utf8");
		assert.match(learner, /# How they work \(from their closed steps\)\n- Of their last 4 steps, 75% were done alone/);
	});
});

describe("the lab library in the evidence (12 Nov audit, finding 4)", () => {
	it("labs.md lists the lab that fits the lesson, not the ones about other topics, and the pack lets a plan reuse it by id", async () => {
		const { putLab } = await import("../src/store/lab-library.ts");
		const mk = (id: string, title: string, concepts: string[], form: string) => ({ id, title, concepts, form, discovery: "d", wrongPicture: "w", fallback: "f", model: { state: "{}", step: "", params: [] }, truth: [] }) as never;
		putLab(mk("gl-triangle-journey", "Six floats to pixels", ["OpenGL context", "rasterization"], "A pipeline view with toggles that cut one link."), "<html></html>", { id: "gl-triangle-journey", fingerprint: "a", truthPassed: true, builtAt: "2026-11-10T00:00:00Z", truth: [] });
		putLab(mk("paper-scout", "Paper scout board", ["eligibility gates"], "A card with a year slider."), "<html></html>", { id: "paper-scout", fingerprint: "b", truthPassed: true, builtAt: "2026-11-10T00:00:00Z", truth: [] });
		const req = { course: "cg", lesson: "t-gl", title: "OpenGL 4.5 pipeline and GLFW", topic: "OpenGL 4.5 pipeline and GLFW", searchRoots: [], extraRoots: [], probe: fakeRun() };
		const pack = await buildEvidence(req);
		const labs = fs.readFileSync(path.join(pack.dir, "labs.md"), "utf8");
		assert.match(labs, /Six floats to pixels \(id gl-triangle-journey/);
		assert.ok(!/paper-scout/.test(labs), "a lab about other topics is not offered");
		assert.match(labs, /1 other lab/);
		assert.ok(pack.labLibrary.has("gl-triangle-journey") && !pack.labLibrary.has("paper-scout"));
		assert.match(pack.digest, /Six floats to pixels/);
		const other = await buildEvidence({ ...req, lesson: "t-x", title: "Cooking pasta", topic: "Cooking pasta" });
		assert.match(fs.readFileSync(path.join(other.dir, "labs.md"), "utf8"), /No lab in the library fits/);
		assert.notEqual(other.key, pack.key);
	});
});

describe("lessons adapt to the course check while the plan stays (12 Nov)", () => {
	it("learner.md carries the check's prior for a skill with no lesson evidence, the shaky skills and what the check found missing; a plan made without the check says so", async () => {
		const { ensureFolder, savePlan } = await import("../src/store/folders.ts");
		const { saveAssessment } = await import("../src/store/learner.ts");
		const { fitPlan } = await import("../src/core/plan-fit.ts");
		const slug = ensureFolder("Fit Course");
		const sk = (id: string, map: string) => ({ id, statement: `can ${id}`, concepts: [map], requires: [], plannedMin: 20, examWeight: 0.2, depth: "working" as const, map: [map] });
		const plan = {
			version: 2 as const, course: slug, kind: "course" as const, title: "Fit Course", goal: { statement: "pass" },
			modules: [{ id: "m1", title: "Camera", why: "w", requires: [], skills: [sk("m1.k1", "view"), sk("m1.k2", "proj")], brief: { wayIn: "w", analogies: [], experiences: [], misconceptions: [], tieTogether: "t", examItems: [] }, supports: [] }],
			examSpine: [], mocks: [], gradeLadder: [], depthBranches: [], lectures: [], assumptions: [], risks: [], revisions: [],
		};
		savePlan(slug, { ...plan, fit: { by: "none", at: "t" } });
		const blind = fs.readFileSync(path.join((await buildEvidence({ course: slug, lesson: "m1", title: "Camera", topic: "camera", probe: fakeRun(), searchRoots: [] })).dir, "learner.md"), "utf8");
		assert.match(blind, /# The plan is not fitted to them yet/);
		saveAssessment({ folder: slug, at: "t", belief: { view: 0.9, proj: 0.3 }, asked: [], answers: [], selfReport: {}, calibration: {}, baseline: 0.5, done: true });
		const fitted = fitPlan(plan, { at: "t", baseline: 0.5, units: [{ id: "view", name: "view matrix", held: true, shaky: false, missed: [] }, { id: "proj", name: "projection", held: false, shaky: true, missed: ["mixed up near and far"] }] }, (s) => s.map ?? []).plan;
		savePlan(slug, fitted);
		// What the check showed is its judged answers in the ledger (probe credits on the skill-map id); the assessment's belief mixes in claims and is not read as held.
		const { observe } = await import("../src/store/observe.ts");
		for (const item of ["kc:1", "kc:2"]) observe({ item, source: "probe", kind: "free", correct: true, level: "explain", targets: [{ folder: slug, unit: "view", role: "primary", weight: 1 }] });
		const learner = fs.readFileSync(path.join((await buildEvidence({ course: slug, lesson: "m1", title: "Camera", topic: "camera", probe: fakeRun(), searchRoots: [] })).dir, "learner.md"), "utf8");
		assert.match(learner, /m1\.k1: solid, p=0\.9\d: 2 of 2 judged answers right/);
		assert.match(learner, /m1\.k2: unknown: nothing on record/, "a belief of 0.3 with no judged answer is no evidence");
		assert.match(learner, /# From the course check/);
		assert.match(learner, /shaky in the check: m1\.k2/);
		assert.match(learner, /From the check: projection: mixed up near and far/);
	});
});
