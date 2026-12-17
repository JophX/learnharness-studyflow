/**
 * "I know this" is a claim, never a recall: the review endpoint refuses a grade for a concept with no card, a claim writes
 * only a self-report row, and the brief names what is claimed but not yet shown.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claimleak-"));
process.env.LH_DATA_DIR = DATA;
const { handleReviewPost } = await import("../src/server/review-request.ts");
const { skillRecord } = await import("../src/store/learner.ts");
const { reviewOf } = await import("../src/store/review.ts");
const { claimedNotShown, selfReliability } = await import("../src/store/self-report.ts");
const { sessionBrief } = await import("../src/core/session-brief.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("the review endpoint cannot turn a claim into evidence", () => {
	it("a claim writes a self-report row and starts no card", async () => {
		const r = await handleReviewPost({ name: "eigenvalue", claim: true });
		assert.equal(r.status, 200);
		const rec = skillRecord("@concept", "eigenvalue");
		assert.ok(rec);
		assert.ok(rec!.evidence.length > 0 && rec!.evidence.every((e) => e.source === "self-report"));
		assert.equal(reviewOf("eigenvalue"), undefined);
		assert.equal(rec!.state, "unknown");
	});
	it("a grade for a concept with no card is refused", async () => {
		const r = await handleReviewPost({ name: "eigenvalue", grade: 3 });
		assert.equal(r.status, 409);
		assert.equal(reviewOf("eigenvalue"), undefined);
		assert.ok(skillRecord("@concept", "eigenvalue")!.evidence.every((e) => e.source === "self-report"));
	});
	it("the reliability stays at the published prior with no real answer after the claim", () => {
		assert.equal(selfReliability(), 0.39);
	});
});

describe("claimed, not yet shown reaches the brief", () => {
	it("names the claimed concept, and the brief line has the agreed text", () => {
		const names = claimedNotShown({ concepts: ["eigenvalue"] });
		assert.deepEqual(names, ["eigenvalue"]);
		assert.match(sessionBrief({ claimed: names }), /Claimed, not yet shown: eigenvalue\./);
		assert.equal(sessionBrief({ claimed: [] }), "");
	});
});
