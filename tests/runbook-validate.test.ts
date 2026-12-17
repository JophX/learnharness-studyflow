/** G16 (docs/LESSON_ARCHITECTURE.md 8.3): validateRunbook on a good fixture and broken variants. It checks what code can know for
 *  certain (parts present and fitting together, objective limits) and never counts forms, kinds or questions per level (10 Nov review, B4). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import { labSpecShapeProblems } from "../src/core/runbook-shape.ts";
import { validateRunbook } from "../src/core/runbook-validate.ts";

const good = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));
const problems = (mut: (rb: Runbook) => void, opts = {}) => { const rb = good(); mut(rb); return validateRunbook(rb, opts).join("\n"); };

describe("validateRunbook", () => {
	it("passes the good fixture", () => assert.deepEqual(validateRunbook(good()), []));
	it("hard parts: one to three, unique, and every step and lab names one it serves", () => {
		assert.match(problems((r) => { r.hard = []; }), /one to three hard parts.*names 0/);
		assert.match(problems((r) => { r.hard = [...r.hard, { id: "h3", what: "w", why: "y" }, { id: "h4", what: "w", why: "y" }]; }), /names 4/);
		assert.match(problems((r) => { r.hard[1]!.id = "h1"; }), /share an id/);
		assert.match(problems((r) => { r.steps[0]!.for = ""; }), /Step s1 "Vertices in" names no hard part/);
		assert.match(problems((r) => { r.steps[0]!.for = "h9"; }), /names "h9" in "for", which is not one of the hard parts \(h1, h2\)/);
		assert.match(problems((r) => { r.labs[0]!.for = ""; }), /The lab "gl-pipeline" names no hard part/);
	});
	it("no minimum counts: one step, no questions and no say lines pass", () => {
		assert.deepEqual(validateRunbook({ ...good(), steps: [{ ...good().steps[2]!, check: { items: [] }, say: [], minutes: 45 }], endCheck: [] }), []);
	});
	it("too many steps for one session, duplicate ids, unknown skill", () => {
		assert.match(problems((r) => { r.steps = [...r.steps, ...r.steps.map((s, i) => ({ ...s, id: `x${i}`, core: false })), { ...r.steps[0]!, id: "x9", core: false }]; }), /7 steps for a 45-minute block \(at most 6\)/);
		assert.match(problems((r) => { r.steps[1]!.id = "s1"; }), /share the id/);
		assert.match(problems((r) => { r.steps[0]!.skills = ["nope"]; }, { skillIds: new Set(["gl-pipeline"]) }), /not in the course plan/);
	});
	it("each step is a move with a good and a poor result", () => {
		assert.match(problems((r) => { r.steps[1]!.good = ""; }), /Step s2 "Rasterization" needs "good".*"poor"/);
		assert.match(problems((r) => { r.steps[1]!.poor = " "; }), /needs "good"/);
	});
	it("a long say, and more than one question in a message", () => {
		assert.match(problems((r) => { r.steps[0]!.say = [Array(120).fill("word").join(" ")]; }), /120 words; the limit is 90/);
		assert.match(problems((r) => { r.steps[0]!.say = ["Which stage runs first?", "And which runs last?"]; }), /asks 2 questions; a message holds one/);
	});
	it("logistics", () => {
		assert.match(problems((r) => { r.opening.say = ["Nine floats: 1 2 3. 19 days to the exam."]; }), /logistics/);
	});
	it("items need worked answers, and production form unless choice is allowed", () => {
		assert.match(problems((r) => { r.steps[0]!.check.items[0]!.form = "choice"; }), /production questions/);
		assert.match(problems((r) => { r.steps[0]!.check.items[0]!.expected = ""; }), /no worked answer/);
	});
	it("with choice allowed: a pick item whose options all name their model passes; a bare option does not (10 Nov: varied check forms)", () => {
		const pick = (misconception: string) => (r: Runbook) => { r.steps[0]!.check.items[0] = { ...r.steps[0]!.check.items[0]!, form: "pick", options: [{ label: "A", misconception: "corners are the pixels" }, { label: "B", misconception }], figure: "two grids, A and B" }; };
		assert.doesNotMatch(problems(pick("correct"), { choiceAllowed: true }), /options|production/);
		assert.match(problems(pick(" "), { choiceAllowed: true }), /every option names the wrong model/);
		assert.match(problems(pick("correct")), /production questions/, "without choice allowed an item with options is refused as before");
	});
	it("interactive forms (P9): order needs 3-7 steps and no misconceptions; point needs a figure and a where on each option; pictures are all or none", () => {
		const item = (r: Runbook, patch: object) => { r.steps[0]!.check.items[0] = { ...r.steps[0]!.check.items[0]!, ...patch } as never; };
		const opt = (label: string, extra: object = {}) => ({ label, misconception: "", ...extra });
		const ok = { choiceAllowed: true };
		assert.doesNotMatch(problems((r) => item(r, { form: "order", options: [opt("a"), opt("b"), opt("c")] }), ok), /order item|options|production/);
		assert.match(problems((r) => item(r, { form: "order", options: [opt("a"), opt("b")] }), ok), /order item.*3 to 7/);
		assert.match(problems((r) => item(r, { form: "order", options: Array.from({ length: 8 }, (_, k) => opt(`s${k}`)) }), ok), /order item.*3 to 7/);
		const pt = (figure: string | undefined, where2: string | undefined) => (r: Runbook) => item(r, { form: "point", figure, options: [{ label: "A", misconception: "x", where: "left box" }, { label: "B", misconception: "correct", ...(where2 ? { where: where2 } : {}) }] });
		assert.doesNotMatch(problems(pt("three boxes", "right box"), ok), /point item/);
		assert.match(problems(pt(undefined, "right box"), ok), /point item.*figure/);
		assert.match(problems(pt("three boxes", undefined), ok), /point item.*where/);
		const pics = (second: string | undefined) => (r: Runbook) => item(r, { form: "pick", options: [{ label: "A", misconception: "x", picture: "a ring" }, { label: "B", misconception: "correct", ...(second ? { picture: second } : {}) }] });
		assert.doesNotMatch(problems(pics("a line"), ok), /picture/);
		assert.match(problems(pics(undefined), ok), /only some options have a picture/);
	});
	it("labs need a spec with two truth cases, and a show names a lab in the runbook", () => {
		assert.match(problems((r) => { r.labs[0]!.spec!.truth = r.labs[0]!.spec!.truth.slice(0, 1); }), /truth case/);
		assert.match(problems((r) => { r.steps[0]!.show!.lab!.id = "other"; }), /not in the runbook/);
	});
	it("lab nudges are optional and at most 3", () => {
		const spec = (nudges?: unknown) => ({ ...good().labs[0]!.spec!, nudges });
		assert.deepEqual(labSpecShapeProblems(spec(undefined), "x"), []);
		assert.deepEqual(labSpecShapeProblems(spec(["a", "b", "c"]), "x"), []);
		assert.match(labSpecShapeProblems(spec(["a", "b", "c", "d"]), "x").join(), /nudges.*at most 3/);
		assert.match(labSpecShapeProblems(spec("do this"), "x").join(), /nudges/);
		assert.equal(problems((r) => { delete (r.labs[0]!.spec as any).nudges; }), "");
	});
	it("pointers, in activities and in facts, must be in the evidence pack", () => {
		const ev = { paths: ["workshops/ws1/shaders/vshader.glsl"], urls: [], commands: [], docs: [] };
		assert.deepEqual(validateRunbook(good(), { evidence: ev }), []);
		assert.match(problems((r) => { r.steps[0]!.activity.where!.path = "invented/file.cpp"; }, { evidence: ev }), /not in the evidence pack/);
		assert.match(problems((r) => { r.facts[0]!.path = "invented/notes.md"; }, { evidence: ev }), /A fact points at the path "invented\/notes.md"/);
	});
	it("core minutes", () => {
		assert.match(problems((r) => { r.minutes.core = 80; }), /block is 45/);
		assert.match(problems((r) => { r.minutes.core = 30; }), /must agree within 5/);
	});
});

describe("wording problems are told apart from structure", () => {
	it("a long say is a soft problem, a missing good result is not", () => {
		const soft = new Set<string>();
		const rb = good();
		rb.steps[0]!.say = [Array(120).fill("word").join(" ")];
		const ps = validateRunbook(rb, { softOut: soft });
		assert.ok(ps.length > 0 && ps.every((p) => soft.has(p)));
		const hard = new Set<string>();
		const rb2 = good();
		rb2.steps[0]!.say = [Array(120).fill("word").join(" ")];
		rb2.steps[1]!.good = "";
		const ps2 = validateRunbook(rb2, { softOut: hard });
		assert.ok(ps2.some((p) => !hard.has(p)));
	});
});
