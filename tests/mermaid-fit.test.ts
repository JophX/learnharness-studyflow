/** A diagram's text is never smaller than the session's own: the one rule for how a chart sits in the chat column (10 Nov). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHART_BASE_FONT_PX, chartFit, isLeftToRight, toTopDown } from "../components/mermaid-fit.ts";

// The user's own chat: a 7-box left-to-right flowchart, ~1500 px wide when drawn at the chart's base font, in a ~600 px column.
const SEVEN_BOXES = `flowchart LR
  A[Path tracking & sensors] --> B[ROS] --> C[Hybrid architectures] --> D[Path planning: maps, grids, Voronoi]
  D --> E[A* and RRT / RRT*] --> F[Localization & map making: occupancy grids, Bayes] --> G[Ethics & levels of autonomy]`;

describe("chartFit: never shrinks the text to fit the column", () => {
	it("a chart that fits is shown at the width where its text equals the session's", () => {
		assert.deepEqual(chartFit(400, 600, 16, { chart: "graph TD\nA-->B" }), { mode: "fit", width: 400 });
		// a larger session font scales the chart up with it; a smaller one scales it down with it, text parity either way
		assert.deepEqual(chartFit(400, 900, 18, { chart: "graph TD\nA-->B" }), { mode: "fit", width: 450 });
		assert.deepEqual(chartFit(400, 600, 14, { chart: "graph TD\nA-->B" }), { mode: "fit", width: 350 });
		assert.equal(CHART_BASE_FONT_PX, 16);
	});
	it("a wide left-to-right flowchart is drawn again top-down, not squeezed", () => {
		assert.deepEqual(chartFit(1500, 600, 16, { chart: SEVEN_BOXES }), { mode: "top-down" });
	});
	it("after the top-down turn, what is still wider scrolls at its readable width; what fits is centred", () => {
		assert.deepEqual(chartFit(900, 600, 16, { chart: SEVEN_BOXES, alreadyTopDown: true }), { mode: "scroll", width: 900 });
		assert.deepEqual(chartFit(420, 600, 16, { chart: SEVEN_BOXES, alreadyTopDown: true }), { mode: "fit", width: 420 });
	});
	it("a wide chart that cannot be turned (not a left-to-right flowchart) scrolls at once", () => {
		assert.deepEqual(chartFit(1200, 600, 16, { chart: "sequenceDiagram\nA->>B: hi" }), { mode: "scroll", width: 1200 });
		assert.deepEqual(chartFit(1200, 600, 16, { chart: "graph TD\nA-->B" }), { mode: "scroll", width: 1200 });
	});
	it("whatever the column, the shown width is never below the readable width", () => {
		for (const col of [200, 400, 600, 1200]) {
			const r = chartFit(1500, col, 16, { chart: "graph TD\nA-->B" });
			assert.ok((r.mode === "scroll" || r.mode === "fit") && r.width === 1500);
		}
	});
});

describe("toTopDown", () => {
	it("turns LR and RL flowcharts and graphs top-down, keeping everything else", () => {
		assert.ok(isLeftToRight(SEVEN_BOXES));
		const out = toTopDown(SEVEN_BOXES);
		assert.match(out, /^flowchart TD\n/);
		assert.equal(out.slice("flowchart TD".length), SEVEN_BOXES.slice("flowchart LR".length));
		assert.equal(toTopDown("graph RL\nA-->B"), "graph TD\nA-->B");
	});
	it("sees through frontmatter and comments", () => {
		const fm = "---\ntitle: Roadmap\n---\n%% a comment\nflowchart LR\nA-->B";
		assert.ok(isLeftToRight(fm));
		assert.equal(toTopDown(fm), "---\ntitle: Roadmap\n---\n%% a comment\nflowchart TD\nA-->B");
	});
	it("leaves charts that are not left-to-right flowcharts unchanged", () => {
		for (const c of ["graph TD\nA-->B", "flowchart TB\nA-->B", "sequenceDiagram\nA->>B: LR", "pie\n\"LR\": 3"]) {
			assert.equal(isLeftToRight(c), false);
			assert.equal(toTopDown(c), c);
		}
	});
});
