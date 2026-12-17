import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { topDownCharts } from "../src/core/chart-direction.ts";

describe("topDownCharts", () => {
	const chart = "```mermaid\nflowchart LR\n  A --> B\n```";
	it("turns an LR chart and the direction words of the same message", () => {
		const out = topDownCharts(`Read it left to right. The sensor is on the left.\n\n${chart}\n\nLeft-to-right again.`);
		assert.match(out, /flowchart TD/);
		assert.match(out, /Read it top to bottom\. The sensor is above\./);
		assert.match(out, /Top to bottom again\./);
	});
	it("leaves code inside the fence and messages without an LR chart alone", () => {
		assert.equal(topDownCharts("It goes left to right.\n```mermaid\ngraph TD\nA-->B\n```"), "It goes left to right.\n```mermaid\ngraph TD\nA-->B\n```");
		assert.equal(topDownCharts("plain on the left"), "plain on the left");
		assert.match(topDownCharts("```mermaid\ngraph RL\nA[on the left]-->B\n```"), /graph TD[\s\S]*on the left/);
	});
});
