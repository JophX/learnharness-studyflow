/** The trust ladder and the unit-name resolution: the real CG names from the 12 Nov live probe. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ladder-"));
process.env.LH_DATA_DIR = DATA;
const { PATHS } = await import("../config.ts");
const { nearestUnit } = await import("../src/core/know-check.ts");
const { labelLadder, codePriors, modelPriors, ladderBlock } = await import("../src/core/trust-ladder.ts");
const { knowCheckStep } = await import("../src/store/know-check.ts");
const { ladderSend } = await import("../src/agent/tools/probe.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const CG = [
	{ id: "graphics-pipeline", name: "The graphics pipeline stages", description: "Explain the roles of vertex processor, clipper/primitive assembler, rasterizer and fragment processor" },
	{ id: "scene-elements", name: "Elements of a 3D scene and rasterization", description: "Name the scene parts (objects, camera, lights, materials), explain rasterization" },
	{ id: "transform-matrices", name: "Construct translation, scaling and rotation matrices", description: "Write the 4x4 matrices for translate, scale, rotate" },
	{ id: "pinhole-camera", name: "Project a point with the pinhole camera model", description: "Use similar triangles" },
	{ id: "obj-format", name: "Read the Wavefront OBJ format", description: "Interpret v, vt, vn and f lines" },
];

describe("nearestUnit", () => {
	it("rendering pipeline is the graphics pipeline", () => {
		assert.deepEqual(nearestUnit(CG, "rendering pipeline"), { kind: "match", id: "graphics-pipeline", score: 0.5 });
	});
	it("homogeneous coordinates has no clear unit and is kept as an extra", () => {
		const r = nearestUnit(CG, "homogeneous coordinates", "transform-matrices");
		assert.equal(r.kind, "extra");
	});
	it("3D objects as point sets resolves to scene-elements or is kept, never dropped", () => {
		const r = nearestUnit(CG, "3D objects as point sets");
		assert.ok(r.kind === "match" ? r.id === "scene-elements" : r.kind === "extra");
	});
	it("two equally near units do not pick one", () => {
		assert.equal(nearestUnit([{ id: "a", name: "linear maps" }, { id: "b", name: "linear systems" }], "linear things").kind, "extra");
	});
});

describe("probe credits are never dropped", () => {
	it("a matched name credits the unit; an unmatched one is an extra attached to the asked unit", () => {
		const dir = path.join(PATHS.data, "exams", "cgx");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "skill-map.json"), JSON.stringify({ version: 1, folder: "cgx", draft: false, updatedAt: "now", skills: CG.map((u) => ({ ...u, prerequisites: [], sources: [] })) }));
		const step = knowCheckStep("cgx", [], { credits: [
			{ unit: "rendering pipeline", level: "explain", ok: false, note: "said they do not know" },
			{ unit: "homogeneous coordinates", level: "recall", ok: false, note: "no idea" },
		] });
		assert.deepEqual(step.unknown, []);
		assert.equal(step.assessment.credits!.find((c) => c.unit === "graphics-pipeline")?.ok, false);
		assert.equal(step.extras.length, 1);
		assert.equal(step.extras[0]!.name, "homogeneous coordinates");
		assert.equal(step.assessment.extras!.length, 1);
	});
});

describe("trust ladder", () => {
	const units = CG.map((u) => ({ id: u.id, name: u.name }));
	const items = labelLadder([
		{ level: 1, text: "Transform matrices", from: "Matrix Computations: mastered", keys: ["transform-matrices"] },
		{ level: 2, text: "Passed assignments", from: "StudyFlow", course: "Matrix Computations" },
		{ level: 3, text: "I know linear algebra", from: "they said" },
	], units);
	it("numbers items and connects ids in code; a claim never seeds a prior", () => {
		assert.deepEqual(items.map((i) => i.id), ["L1-1", "L2-1", "L3-1"]);
		assert.equal(codePriors(items)["transform-matrices"]?.level, 1);
		const m = modelPriors(items, [{ unit: "pinhole-camera", item: "L2-1" }, { unit: "obj-format", item: "L3-1" }, { unit: "x", item: "L9-9" }], (u) => units.find((x) => x.id === u)?.id);
		assert.equal(m.priors["pinhole-camera"]?.level, 2);
		assert.equal(m.priors["obj-format"], undefined);
		assert.equal(m.refused.length, 2);
		assert.match(ladderBlock(items, units), /Level 3: CLAIMS/);
	});
	it("a solid unit is never asked and the ladder is stored on the assessment", () => {
		const step = knowCheckStep("cgx", [], { ladder: items });
		assert.equal(step.priors["transform-matrices"]?.level, 1);
		if (!step.question.stop) assert.notEqual(step.question.unit, "transform-matrices");
		assert.equal(step.assessment.ladder!["transform-matrices"]!.level, 1);
	});
	it("ladderSend reads fresh each call and resends only when changed", async () => {
		let block = "A";
		const msgs: unknown[] = [];
		const ctx = { ladder: async () => ({ items: [], block }), messages: () => msgs as never };
		const first = await ladderSend(ctx, "cg");
		assert.equal(first.ladder, "A");
		msgs.push({ role: "toolResult", toolName: "probe_next", content: [{ type: "text", text: JSON.stringify({ ladderDigest: first.ladderDigest }) }] });
		assert.equal((await ladderSend(ctx, "cg")).ladder, undefined);
		block = "B";
		assert.equal((await ladderSend(ctx, "cg")).ladder, "B");
	});
});
