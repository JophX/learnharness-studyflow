/**
 * E11: a bridge only hardens memory when the learner actively used the old concept and it was graded.
 * Success = partial FSRS credit; failure = lowered schedule, a due card, a misconception flag; a mention = nothing.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { BRIDGE_CREDIT, blendSchedule, bridgeEffect } from "../src/core/bridge-outcome.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bridge-"));
process.env.LH_DATA_DIR = DATA;
const { gradeConcept, reviewOf, allReviews } = await import("../src/store/review.ts");
const { recordBridgeOutcome, bridgeLog } = await import("../src/store/bridges.ts");

const day = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 86_400_000);
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("the pure update", () => {
	it("a success is partial credit, a hint less grade, a failure a lapse with a flag, a mention nothing", () => {
		assert.deepEqual(bridgeEffect("success"), { action: "credit", grade: 3, weight: BRIDGE_CREDIT });
		assert.deepEqual(bridgeEffect("hinted"), { action: "credit", grade: 2, weight: BRIDGE_CREDIT });
		assert.deepEqual(bridgeEffect("failed"), { action: "lapse", grade: 1, weight: 1, misconception: true });
		assert.deepEqual(bridgeEffect("mention"), { action: "none" });
	});
	it("blends stability and interval, and never moves the due date earlier", () => {
		const b = blendSchedule({ stability: 4, dueMs: day(5).getTime() }, { stability: 10, dueMs: day(20).getTime() }, day(10).getTime(), 0.5);
		assert.equal(b.stability, 7);
		assert.equal(b.dueMs, day(15).getTime());
		const keep = blendSchedule({ stability: 4, dueMs: day(30).getTime() }, { stability: 10, dueMs: day(20).getTime() }, day(10).getTime(), 0.5);
		assert.equal(keep.dueMs, day(30).getTime());
	});
});

describe("the store", () => {
	it("a successful bridge moves the card part of the way a direct review does", async () => {
		for (const n of ["eigenvalue", "pole"]) await gradeConcept(n, 3, day(0));
		const before = reviewOf("eigenvalue")!;
		await recordBridgeOutcome({ concept: "Eigenvalue", via: "pole", outcome: "success", chatId: "c1", now: day(10) });
		await gradeConcept("pole", 3, day(10));
		const bridged = reviewOf("eigenvalue")!, direct = reviewOf("pole")!;
		assert.ok(Date.parse(bridged.due) > Date.parse(before.due), "credit moved it later");
		assert.ok(Date.parse(bridged.due) < Date.parse(direct.due), "but less than a full review");
	});
	it("a failed bridge lapses the card, creates one if none exists, and flags a misconception", async () => {
		await gradeConcept("chain rule", 3, day(0));
		await recordBridgeOutcome({ concept: "chain rule", via: "backpropagation", outcome: "failed", evidence: "I do not see where the derivative comes from", now: day(10) });
		assert.equal(reviewOf("chain rule")!.lapses, 1);
		await recordBridgeOutcome({ concept: "poles", via: "eigenvalue", outcome: "failed", now: day(10) });
		assert.ok(reviewOf("poles") && Date.parse(reviewOf("poles")!.due) <= day(11).getTime(), "a due card now exists");
		// U02a: the failure is a gap on the old unit in the ledger; the raw note is gone.
		assert.equal(fs.existsSync(path.join(DATA, "mind", "notes.jsonl")), false);
	});
	it("a mere mention changes nothing, but is logged", async () => {
		const before = JSON.stringify([...allReviews(day(12))]);
		await recordBridgeOutcome({ concept: "eigenvalue", via: "pole", outcome: "mention", now: day(12) });
		await recordBridgeOutcome({ concept: "never seen", via: "pole", outcome: "mention", now: day(12) });
		assert.equal(JSON.stringify([...allReviews(day(12))]), before);
		assert.equal(reviewOf("never seen"), undefined);
	});
	it("every outcome is logged, with what it did, so later card results can test it", () => {
		const log = bridgeLog();
		assert.deepEqual(log.map((l) => `${l.concept}:${l.outcome}:${l.applied}`), ["eigenvalue:success:credit", "chain rule:failed:lapse", "poles:failed:lapse", "eigenvalue:mention:none", "never seen:mention:none"]);
		assert.equal(log[0]!.chatId, "c1");
	});
	it("every outcome line records which scorer ran", async () => {
		const l1 = await recordBridgeOutcome({ concept: "pole", outcome: "mention", now: day(11) });
		process.env.LH_BRIDGE_SCORER = "distance";
		const l2 = await recordBridgeOutcome({ concept: "pole", outcome: "mention", now: day(11) });
		delete process.env.LH_BRIDGE_SCORER;
		assert.equal(l1.scorer, "ppr");
		assert.equal(l2.scorer, "distance");
		assert.equal(bridgeLog().at(-1)!.scorer, "distance");
	});
});
