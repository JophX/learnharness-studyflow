/** The step card (docs/LESSON_ARCHITECTURE.md 4.1): at most 1,800 tokens, no dates or logistics, opening card vs step card, one step's move with the hard part it serves. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import type { Runbook } from "../src/core/contracts/runbook.ts";
import { estimateTokens } from "../src/core/context-pack.ts";
import { matchesLogistics } from "../src/core/lesson-logistics.ts";
import { CARD_MAX_TOKENS, initialRunbookState, stepCard } from "../src/server/runbook-context.ts";

const rb = (): Runbook => JSON.parse(fs.readFileSync("tests/fixtures/runbook-cg-pipeline.json", "utf8"));

describe("stepCard for a mock exam", () => {
	it("an exam plan's card has no opening, first move or 'once their experience has landed', and keeps the steps and items", async () => {
		const r = rb();
		const card = stepCard(r, initialRunbookState(r), { opening: false, exam: true });
		assert.doesNotMatch(card, /OPENING|first move|no quiz|experience has landed/i);
		assert.match(card, /^Now: /m);
		assert.match(card, /^ASK \(tag nodeId "[^"]+"\): /m);
		const { runbookContextFor } = await import("../src/server/runbook-context.ts");
		const ctx = runbookContextFor({ folder: "x", lesson: "y", messages: [], exam: true, runbook: { ...initialRunbookState(r), key: "none/none" } } as never);
		assert.ok(ctx === undefined || !/OPENING \(/.test(ctx));
	});
});

describe("stepCard", () => {
	it("opening card carries the goal, where the lesson spends its time, the hook, and no step detail", () => {
		const r = rb();
		const card = stepCard(r, initialRunbookState(r), { opening: true });
		assert.match(card, /OPENING/);
		assert.match(card, /Nine floats/);
		assert.match(card, /^GOAL: can trace one triangle/m);
		assert.match(card, /^HARD \(where this lesson spends its time\): h1: The vertex stage runs once per vertex.* · h2: /m);
		assert.doesNotMatch(card, /GOOD:|POOR:|ASK/);
		assert.equal(matchesLogistics(card.split("\n").filter((l) => l.startsWith("SAY")).join("\n")), false);
	});
	it("step card holds one step: the hard part it serves, whose it is, its move, a good and a poor result, its questions", () => {
		const r = rb();
		const card = stepCard(r, { ...initialRunbookState(r), at: "s2" });
		assert.match(card, /^Now: s2 "Rasterization" \(15 min\)\. For h2: Three points become a filled set of pixels/m);
		assert.match(card, /^Owner: theirs$/m);
		assert.match(card, /^Plan left: 2 steps, about 30 min\.$/m);
		assert.match(card, /^DO \(predict, 10 min\): Halve the scale.* Predict first: How many pixels/m);
		assert.match(card, /^GOOD: About a quarter/m);
		assert.match(card, /^POOR: Half the count/m);
		assert.match(card, /nodeId "s2"/);
		assert.doesNotMatch(card, /^SAY:/m, "a step with nothing that must be told has no SAY line");
		assert.doesNotMatch(card, /VERIFY|IF lost|Check target/);
		assert.doesNotMatch(card, /Now: s1|Now: s3/);
	});
	it("the material's facts ride on the card with where they are; the last step closes on the tie-together", () => {
		const r = rb();
		assert.match(stepCard(r, initialRunbookState(r)), /^FACTS \(the material's, with where\): The workshop's vertex shader writes gl_Position.* \(workshops\/ws1\/shaders\/vshader\.glsl\)/m);
		assert.match(stepCard(r, { ...initialRunbookState(r), at: "s3" }), /^Next: none, this is the last step: close with where this leaves them and the next step as theirs to choose \(You followed one triangle/m);
	});
	it("an item without a level is asked without one (plans from prompt version 8 grade no levels)", () => {
		const r = rb();
		const ask = stepCard(r, initialRunbookState(r)).split("\n").find((l) => l.startsWith("ASK")) ?? "";
		assert.match(ask, /: trace "Trace vertex 1 through the vertex stage with an identity matrix\." = 0\.5, -0\.5, 0, 1/);
		assert.doesNotMatch(ask, /\bL[1-4] /);
	});
	it("stays within the token cap even for a bloated step, and holds no dates", () => {
		const r = rb();
		const s = r.steps[0]!;
		s.say = [Array(80).fill("alpha").join(" ")];
		s.faq = Array(3).fill({ q: "q ".repeat(80), a: "a ".repeat(200) });
		s.check.items = Array.from({ length: 24 }, (_, i) => ({ level: (["L1", "L2", "L3", "L4"] as const)[i % 4]!, form: "trace" as const, q: "question ".repeat(60), expected: "answer ".repeat(60) }));
		s.check.target = "L4";
		const card = stepCard(r, initialRunbookState(r));
		assert.ok(estimateTokens(card) <= CARD_MAX_TOKENS, `${estimateTokens(card)} tokens`);
		assert.doesNotMatch(card, /\b20\d\d-\d\d-\d\d\b/);
	});
	it("an item's options and its figure ride on the ASK line, so a picked or drawn check is asked as planned (10 Nov)", () => {
		const r = rb();
		r.steps[0]!.check.items[0] = { level: "L1", form: "pick", q: "Which grid shows the covered centres?", expected: "B: rows of 5, 3 and 1", options: [{ label: "A", misconception: "corners are the pixels" }, { label: "B", misconception: "correct" }], figure: "two 8x8 grids side by side, A and B" };
		const ask = stepCard(r, initialRunbookState(r)).split("\n").find((l) => l.startsWith("ASK")) ?? "";
		assert.match(ask, /L1 pick "Which grid shows the covered centres\?" options: A \/ B \[draw: two 8x8 grids side by side, A and B\] = B/);
	});
	it("order, point and picture items show their shape on the ASK line (P9)", () => {
		const r = rb();
		const base = { level: "L1" as const, expected: "see options" };
		r.steps[0]!.check.items[0] = { ...base, form: "order", q: "Put the pipeline in order.", options: [{ label: "Vertex shader", misconception: "" }, { label: "Raster", misconception: "" }, { label: "Fragment shader", misconception: "" }] };
		r.steps[0]!.check.items[1] = { ...base, form: "point", q: "Which box rasterises?", figure: "three boxes in a row", options: [{ label: "left", misconception: "x", where: "the first box" }, { label: "middle", misconception: "correct", where: "the second box" }] };
		r.steps[0]!.check.items[2] = { ...base, form: "pick", q: "Which graph has a cycle?", options: [{ label: "chain", misconception: "x", picture: "three nodes in a line" }, { label: "triangle", misconception: "correct", picture: "three nodes in a ring" }] };
		const ask = stepCard(r, initialRunbookState(r)).split(String.fromCharCode(10)).find((l) => l.startsWith("ASK")) ?? "";
		assert.match(ask, /order \(true order, ask as form order\): Vertex shader > Raster > Fragment shader/);
		assert.match(ask, /options: left@the first box \/ middle@the second box \[draw: three boxes in a row\]/);
		assert.match(ask, /options: chain=\[three nodes in a line\] \/ triangle=\[three nodes in a ring\]/);
	});
	it("leaves done steps out of Next", () => {
		const r = rb();
		const card = stepCard(r, { ...initialRunbookState(r), done: ["s2"] });
		assert.doesNotMatch(card.split("\n").find((l) => l.startsWith("Next")) ?? "", /s2/);
	});
});
