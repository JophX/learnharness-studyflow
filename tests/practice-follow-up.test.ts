import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { endsOnOpenQuestion } from "../components/practice-follow-up.ts";

const a = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

describe("one follow-up after a shown answer", () => {
	it("a similar question awaiting its answer hides the next-problem button", () => {
		assert.equal(endsOnOpenQuestion([a("Here it is: set 0.\n\nOne more like it: address 4160. Which set?")]), true);
	});
	it("once answered (a learner message follows) or when the reply is a statement, the button may show", () => {
		assert.equal(endsOnOpenQuestion([a("Which set?"), { role: "user", content: [{ type: "text", text: "set 1" }] }]), false);
		assert.equal(endsOnOpenQuestion([a("Right: set 1.")]), false);
		assert.equal(endsOnOpenQuestion([]), false);
	});
});
