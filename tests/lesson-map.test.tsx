import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupSteps } from "../src/core/lesson-map.ts";

const nodes = ["gpu", "data", "vproc", "assemble", "raster", "fproc", "goal"].map((id) => ({ id, title: `T ${id}` }));
const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i]!.id, to: n.id }));

describe("lesson map", () => {
	it("uses the teacher's steps and keeps stray nodes", () => {
		const s = groupSteps(nodes, edges, "vproc", [
			{ title: "A", nodes: ["gpu", "data"], minutes: 25, gives: "You can a." },
			{ title: "B", nodes: ["vproc", "assemble"], minutes: 25, gives: "You can b." },
			{ title: "C", nodes: ["raster", "nope"], minutes: 30 },
		], ["t data"]);
		assert.deepEqual(s.map((x) => x.state), ["done", "current", "upcoming"]);
		assert.equal(s[0]!.shaky, "T data");
		assert.equal(s[2]!.minutes, 30);
	});
	it("groups old plans into 3-5 steps without minutes", () => {
		const s = groupSteps(nodes, edges, null);
		assert.ok(s.length >= 3 && s.length <= 5);
		assert.ok(s.every((x) => x.minutes === undefined && x.gives === undefined));
		assert.equal(s[0]!.state, "current");
	});
});
