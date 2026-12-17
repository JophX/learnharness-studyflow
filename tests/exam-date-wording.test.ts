import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortDate } from "../src/core/study-dates.ts";

describe("exam date wording (F-A-12)", () => {
	it("says the date in the plan's style", () => {
		assert.equal(shortDate("2026-12-11"), "11 Dec");
		assert.equal(shortDate("2027-01-05T08:00:00Z"), "5 Jan");
	});
});
