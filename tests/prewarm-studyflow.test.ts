/** The boot prewarm calls the same two StudyFlow reads the routes make, never throws, and logs what fails. */
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { prewarmStudyflow } from "../src/server/prewarm.ts";

describe("prewarm StudyFlow", () => {
	it("calls today (not forced) and the now read, once each", async () => {
		const calls: string[] = [];
		await prewarmStudyflow({
			today: async (force) => { calls.push(`today:${force}`); return {}; },
			now: async () => { calls.push("now"); return null; },
		});
		assert.deepEqual(calls.sort(), ["now", "today:false"]);
	});

	it("a failing read is logged and does not stop the other or reject", async () => {
		const err = mock.method(console, "error", () => {});
		let nowRan = false;
		try {
			await prewarmStudyflow({
				today: async () => { throw new Error("offline"); },
				now: async () => { nowRan = true; return null; },
			});
			assert.equal(nowRan, true);
			assert.equal(err.mock.callCount(), 1);
		} finally {
			err.mock.restore();
		}
	});
});
