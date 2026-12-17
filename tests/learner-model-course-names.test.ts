/**
 * What a course recorded under other names reaches its current units (live, 12 Nov, the Mobile Robotics check):
 *  1. an idea link the material step stored (recordIdeaLinks, part-of) carries the linked unit's level, familiar at most;
 *  2. a lesson's older concept name of the same course ("topics") reaches the unit it means (unitMeant), in part; a name no unit
 *     means stays its own concept, and a kind of a part ("ROS topics") is its own concept (gap 12);
 *  3. a knowledge-graph node from a chat of the course marks the unit it means met, with its source, never more.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-model-names-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { observe } = await import("../src/store/observe.ts");
const { learnerModel, recordIdeaLinks } = await import("../src/server/learner-model.ts");
const { codePriors } = await import("../src/core/trust-ladder.ts");
const { unitMeant } = await import("../src/store/know-check.ts");
const { graphStore } = await import("../src/store/graph.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

function course(slug: string, title: string, units: { id: string; name: string; description?: string }[]): void {
	fs.mkdirSync(path.join(PATHS.data, "courses"), { recursive: true });
	fs.writeFileSync(path.join(PATHS.data, "courses", `${slug}.json`), JSON.stringify({ title, name: title, studyflowCode: slug.toUpperCase(), studyflowCourse: slug.toUpperCase() }));
	const dir = path.join(PATHS.data, "exams", slug);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder: slug, draft: false, updatedAt: "now", skills: units.map((u) => ({ description: "", ...u, prerequisites: [], sources: [] })) }));
}
const MB_UNITS = [
	{ id: "coord-transform", name: "Convert between robot and world coordinate systems" },
	{ id: "ros-concepts", name: "Explain ROS2 nodes, topics, services, actions and parameters" },
	{ id: "sonar-model", name: "Describe the sonar sensor model and occupancy grid" },
	{ id: "nav-stack-localization", name: "Describe a mapping and localization pipeline (SLAM, AMCL, costmap)" },
	{ id: "rrt", name: "Explain and run the RRT algorithm" },
];
course("mb", "Mobile Robotics", MB_UNITS);
course("cg", "Computer Graphics", [{ id: "transform-matrices", name: "Construct translation, scaling and rotation matrices" }, { id: "shaders", name: "Write vertex and fragment shaders" }]);

function chat(id: string, folder: string): void {
	fs.mkdirSync(PATHS.chats, { recursive: true });
	fs.writeFileSync(path.join(PATHS.chats, `${id}.json`), JSON.stringify({ id, title: id, folder, createdAt: "2026-11-09T10:00:00Z", updatedAt: "2026-11-09T10:00:00Z", messages: [] }));
}
const answer = (folder: string, unit: string, item: string, correct = true) =>
	observe({ item, source: "quiz", kind: "free", correct, targets: [{ folder, unit, role: "primary", weight: 1 }] });
/** A lesson's judged answer on a concept, given in a chat of `course`. */
const lessonAnswer = (course: string, concept: string, item: string, correct = true) =>
	observe({ item, source: "teacher", kind: "free", correct, folder: course, ref: `chat_${course}_lesson`, targets: [{ folder: "@concept", unit: concept, role: "primary", weight: 1 }] });

describe("a stored idea link carries the linked unit's level onto the unit (gap 1)", () => {
	it("a part-of link to a familiar CG unit makes the MB unit familiar, shown in Computer Graphics, and the ladder says so", () => {
		answer("cg", "transform-matrices", "cg-q1");
		assert.equal(learnerModel().unit("cg", "transform-matrices").level, "familiar");
		assert.equal(learnerModel().unit("mb", "coord-transform").level, "unknown", "no link yet: nothing reaches it");
		recordIdeaLinks([{ unitName: "Convert between robot and world coordinate systems", idea: "Construct translation, scaling and rotation matrices", relation: "part", how: "part of it (Computer Graphics (CG))" }]);
		const k = learnerModel().unit("mb", "coord-transform");
		assert.equal(k.level, "familiar");
		assert.match(k.why, /Computer Graphics/);
		assert.match(k.why, /through "Construct translation, scaling and rotation matrices"/);
		const l = learnerModel().ladder("mb");
		const item = l.items.find((i) => i.text.startsWith("Construct translation"));
		assert.ok(item, "the CG unit is a ladder item");
		assert.deepEqual(item.inPart, ["coord-transform"]);
		assert.match(l.block, /=> this course, in part \(familiar at most\): Convert between robot and world coordinate systems/);
		assert.match(l.block, /- Convert between robot and world coordinate systems: FAMILIAR, 1 of 1 judged answer right in Computer Graphics/);
	});
	it("never solid: the CG unit solid still gives the linked MB unit familiar, and the check's prior is familiar", () => {
		answer("cg", "transform-matrices", "cg-q2");
		answer("cg", "transform-matrices", "cg-q3");
		assert.equal(learnerModel().unit("cg", "transform-matrices").level, "solid");
		assert.equal(learnerModel().unit("mb", "coord-transform").level, "familiar");
		const items = learnerModel().ladder("mb").items;
		assert.equal(items.find((i) => i.text.startsWith("Construct translation"))?.level, 1);
		assert.equal(codePriors(items)["coord-transform"]?.level, 2);
		// The other way round: the CG unit is reached in part by what MB showed, never made solid by it.
		assert.ok(learnerModel().unit("cg", "shaders").level === "unknown");
	});
});

describe("a suggested same-as link is a guess, never proof", () => {
	it("suggested: the linked solid unit makes it familiar at most; confirmed: it reaches in full", async () => {
		const { addLink } = await import("../src/store/concepts.ts");
		answer("cg", "shaders", "sh1"); answer("cg", "shaders", "sh2"); answer("cg", "shaders", "sh3");
		assert.equal(learnerModel().unit("cg", "shaders").level, "solid");
		addLink("Explain and run the RRT algorithm", "Write vertex and fragment shaders", "a model's guess", "same-as", "claude", "suggested");
		const k = learnerModel().unit("mb", "rrt");
		assert.equal(k.level, "familiar");
		assert.match(k.why, /through "Write vertex and fragment shaders"/);
		assert.equal(codePriors(learnerModel().ladder("mb").items)["rrt"]?.level, 2);
		addLink("Explain and run the RRT algorithm", "Write vertex and fragment shaders", "they confirmed it", "same-as", "you");
		assert.equal(learnerModel().unit("mb", "rrt").level, "solid");
	});
});

describe("a course's older names reach its current units by meaning (gap 2)", () => {
	it("'topics' answered in an MB lesson reaches the ROS2 unit in part; the ladder item is marked for it", () => {
		chat("chat_mb_lesson", "mb");
		assert.equal(learnerModel().unit("mb", "ros-concepts").level, "unknown");
		lessonAnswer("mb", "topics", "t1");
		const k = learnerModel().unit("mb", "ros-concepts");
		assert.equal(k.level, "familiar");
		assert.match(k.why, /through "topics"/);
		const item = learnerModel().ladder("mb").items.find((i) => i.text === "topics");
		assert.deepEqual(item?.inPart, ["ros-concepts"]);
		assert.equal(codePriors(learnerModel().ladder("mb").items)["ros-concepts"]?.level, 2);
	});
	it("only the course's own records: 'topics' answered in a CG lesson does not reach MB's unit", () => {
		chat("chat_cg_lesson", "cg");
		lessonAnswer("cg", "parameters", "p1");
		const item = learnerModel().ladder("mb").items.find((i) => i.text === "parameters");
		assert.ok(item, "listed as a thing from elsewhere");
		assert.deepEqual([item.unitIds, item.inPart ?? []], [[], []]);
	});
	it("a name no unit means stays its own concept, kept, never dropped; a kind of a part ('ROS topics') is its own concept", () => {
		lessonAnswer("mb", "paper triage", "pt1");
		lessonAnswer("mb", "ros topics", "rt1");
		const l = learnerModel().ladder("mb");
		const triage = l.items.find((i) => i.text === "paper triage");
		assert.ok(triage, "kept as an item of its own");
		assert.deepEqual([triage.unitIds, triage.inPart ?? []], [[], []]);
		const rosTopics = l.items.find((i) => i.text === "ros topics");
		assert.ok(rosTopics);
		assert.deepEqual([rosTopics.unitIds, rosTopics.inPart ?? []], [[], []]);
		assert.equal(learnerModel().about(["paper triage"])[0]!.level, "familiar");
	});
	it("unitMeant: the whole name is the unit; a part of it is the unit in part; a guess on one shared word or a kind is none", () => {
		assert.deepEqual(unitMeant(MB_UNITS, "Explain and run the RRT algorithm"), { id: "rrt", whole: true });
		assert.deepEqual(unitMeant(MB_UNITS, "topics"), { id: "ros-concepts", whole: false });
		assert.deepEqual(unitMeant(MB_UNITS, "Simultaneous localization and mapping"), { id: "nav-stack-localization", whole: false });
		assert.equal(unitMeant(MB_UNITS, "grid"), undefined, "'occupancy grid' is a kind of grid, its own concept");
		assert.equal(unitMeant(MB_UNITS, "ROS topics"), undefined);
		assert.equal(unitMeant(MB_UNITS, "paper triage"), undefined);
		assert.equal(unitMeant(MB_UNITS, "A* optimality"), undefined, "one shared word is a guess");
	});
});

describe("a graph node of a course's chat marks the unit it means met (gap 3)", () => {
	it("'Occupancy grid' taught in an MB chat: the sonar unit is met, with the source; never familiar", () => {
		const node = (id: string, name: string, statement: string, chatId: string) => graphStore.appendNode({ id, name, statement, aliases: [], createdAt: "2026-11-12T17:08:56.281Z", provenance: [{ chatId, messageId: "m1" }] } as never);
		node("n_occ", "Occupancy grid", "An occupancy grid marks each cell occupied, free or unknown.", "chat_mb_lesson");
		node("n_slam", "Simultaneous localization and mapping", "Build a map while working out where you are on it.", "chat_mb_lesson");
		node("n_cg_grid", "Occupancy grid", "A CG chat's node of the same name.", "chat_cg_lesson");
		const sonar = learnerModel().unit("mb", "sonar-model");
		assert.equal(sonar.level, "unknown");
		assert.match(sonar.why, /met before \(a session in Mobile Robotics \(MB\): the tutor said "Occupancy grid"/);
		assert.match(learnerModel().unit("mb", "nav-stack-localization").why, /"Simultaneous localization and mapping"/);
		const l = learnerModel().ladder("mb");
		assert.match(l.block, /- Occupancy grid: An occupancy grid marks each cell[^\n]*=> this course: Describe the sonar sensor model and occupancy grid/);
		assert.equal(codePriors(l.items)["sonar-model"], undefined, "met is never a prior");
		// The CG chat's node is read only against CG's units.
		assert.ok(!learnerModel().unit("mb", "sonar-model").why.includes("Computer Graphics"));
	});
});
