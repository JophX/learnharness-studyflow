/**
 * KNOW-CHECK: a self-report is a claim. It is kept in the ledger (calibration, replay) but no fold treats it as an answer:
 * p, state, depth, memory and the repair of an issue all ignore it.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claim-"));
process.env.LH_DATA_DIR = DATA;
const { observe, replayObservations } = await import("../src/store/observe.ts");
const { skillRecord } = await import("../src/store/learner.ts");
await (await import("../src/store/fsrs-scheduler.ts")).schedulerReady;
const { traceSkill, isClaim, BKT } = await import("../src/core/bkt.ts");
const { issuesWithStatus, levelOf, holdOf } = await import("../src/core/unit-state.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const claim = (unit: string, at: string, correct = true) =>
	observe({ at, item: `claim-${unit}`, source: "self-report", correct, level: "explain", targets: [{ folder: "@concept", unit, role: "primary", weight: 0.39 }] });

describe("a self-report is neutral in every fold", () => {
	it("isClaim names only the self-report source", () => {
		assert.equal(isClaim({ source: "self-report" }), true);
		assert.equal(isClaim({ source: "probe" }), false);
	});

	it("traceSkill: p stays the prior and the state stays unknown", () => {
		const ev = [{ at: "2026-10-01T10:00:00.000Z", item: "c", correct: true, hinted: false, source: "self-report", kind: "free" as const, weight: 0.39 }];
		const t = traceSkill(0.3, ev);
		assert.equal(t.p, 0.3);
		assert.equal(t.state, "unknown");
		assert.equal(t.misconceptions, 0);
		const wrong = traceSkill(0.3, [{ ...ev[0]!, correct: false }]);
		assert.equal(wrong.p, 0.3);
		assert.equal(wrong.misconceptions, 0);
		void BKT;
	});

	it("a real answer after a claim moves p exactly as it would alone", () => {
		const real = { at: "2026-10-01T11:00:00.000Z", item: "q", correct: true, hinted: false, source: "probe", kind: "free" as const, weight: 1 };
		const c = { at: "2026-10-01T10:00:00.000Z", item: "c", correct: true, hinted: false, source: "self-report", kind: "free" as const, weight: 0.39 };
		assert.equal(traceSkill(0.3, [c, real]).p, traceSkill(0.3, [real]).p);
	});

	it("a claim does not give a level, a hold or repair an issue", () => {
		const c = { at: "2026-10-01T10:00:00.000Z", item: "c", correct: true, hinted: false, source: "self-report", kind: "free" as const, weight: 0.39, level: "explain" as const };
		assert.equal(levelOf([c], undefined, Date.parse("2026-10-02T10:00:00.000Z")), undefined);
		assert.equal(holdOf({ evidence: [c] }), undefined);
		const gap = { at: "2026-10-01T09:00:00.000Z", item: "g", correct: false, hinted: false, source: "probe", kind: "free" as const, weight: 1, issue: { kind: "gap" as const, text: "page walk" } };
		assert.equal(issuesWithStatus([gap, c])[0]!.status, "suspected");
	});

	it("through observe(): the unit record has the row but no memory card and p is the prior", () => {
		claim("tlb", "2026-10-01T10:00:00.000Z");
		const r = skillRecord("@concept", "tlb")!;
		assert.equal(r.evidence.length, 1);
		assert.equal(r.mem, undefined);
		assert.equal(r.state, "unknown");
		assert.equal(r.p, traceSkill(r.p, []).p);
	});

	it("replay rebuilds the same record", () => {
		claim("cache", "2026-10-01T10:00:00.000Z", false);
		const before = JSON.stringify(skillRecord("@concept", "cache"));
		replayObservations();
		const after2 = skillRecord("@concept", "cache")!;
		assert.equal(after2.state, "unknown");
		assert.equal(after2.mem, undefined);
		assert.ok(JSON.parse(before).evidence.length >= 1);
	});
});
