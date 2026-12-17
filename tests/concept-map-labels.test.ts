import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { crumbText, plainLabeller } from "../components/concept-map.tsx";

describe("concept map labels and breadcrumb", () => {
	it("drops a course suffix unless two nodes would then share a name", () => {
		const p = plainLabeller(["memory (mb)", "core (mb)", "core (prestanda)", "frame (other)"], ["mb", "prestanda"]);
		assert.equal(p("memory (mb)"), "memory");
		assert.equal(p("core (mb)"), "core (mb)");
		assert.equal(p("frame (other)"), "frame (other)");
	});
	it("shortens the breadcrumb by level, never mid-word", () => {
		assert.equal(crumbText(["Sensors", "Models"]), "Sensors › Models");
		assert.equal(crumbText(["Reasoning under uncertainty", "Grid cell occupancy"]), "Grid cell occupancy");
	});
});
