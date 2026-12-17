import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupHits } from "../src/core/search-group.ts";

const h = (doc: string, page: number, snippet: string, score: number, section = "s") => ({ doc, folder: "mb", section, page, snippet, score });
describe("groupHits", () => {
	it("keeps the best snippet per page and folds identical passages across files", () => {
		const out = groupHits([h("a", 30, "Robotics intro", 1, "x"), h("a", 30, "Robotics intro better", 3, "y"), h("b", 30, "Robotics intro better", 2), h("c", 5, "Other", 1)]);
		assert.deepEqual(out.map((o) => [o.doc, o.also]), [["a", 1], ["c", 0]]);
	});
});
