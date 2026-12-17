/** B07: the study app's payloads against StudyFlow's own validation (its probe world). Skips when StudyFlow is not on disk. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

const ROOT = process.env.STUDYFLOW_DIR ?? "C:/Users/you/OneDrive/Desktop/AppsScript_Project";
const present = fs.existsSync(path.join(ROOT, "scratch", "overhaul", "_student_world.js"));
const FIX = path.join(import.meta.dirname, "fixtures", "sf-contract");
const { buildHarnessSync } = await import("../src/core/sync-payload.ts");

function check(file: string): { status: number | null; out: { ok: boolean; results: { action: string; ok: boolean; status?: string; problems?: string[] }[] } } {
	const r = spawnSync(process.execPath, ["scripts/sf-contract-check.mjs", file], { encoding: "utf8", env: { ...process.env, STUDYFLOW_DIR: ROOT } });
	let out = { ok: false, results: [] as never[] };
	try { out = JSON.parse(r.stdout); } catch { /* reported by the assertion */ }
	return { status: r.status, out };
}

describe("StudyFlow's own validation accepts what the study app generates", { skip: present ? false : "StudyFlow is not on this disk" }, () => {
	const fixtures = fs.existsSync(FIX) ? fs.readdirSync(FIX).filter((f) => f.endsWith(".json")) : [];
	it("there are fixtures for the fake semester", () => assert.ok(fixtures.length >= 3, `found ${fixtures.length}`));
	for (const f of fixtures) {
		it(`fixture ${f} passes the dry run and changes nothing`, () => {
			const { status, out } = check(path.join(FIX, f));
			assert.equal(status, 0, JSON.stringify(out));
			assert.ok(out.results.length >= 1 && out.results.every((r) => r.ok), JSON.stringify(out));
		});
	}
	it("a payload built now by buildHarnessSync passes", () => {
		const payload = buildHarnessSync({
			course: "MATRIS", syncId: "hx-live", folder: "matris", engagedMin: 30, blockId: "SESS:abc", now: "2026-10-10T09:00:00Z", sendHours: true,
			skills: [{ id: "m4.k1", module: "m4", plannedMin: 20, mastered: true, examWeight: 0.5, p: 0.96 }, { id: "m4.k2", module: "m4", plannedMin: 20, mastered: false, examWeight: 0.5, p: 0.3 }],
			sessions: [{ at: "2026-10-10T08:00:00Z", engagedMin: 30 }],
		});
		const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lh-sfc-")), "p.json");
		fs.writeFileSync(file, JSON.stringify({ setup: { courseId: "MATRIS", requirements: [{ name: "Module 4", kind: "assignment", hours: 4, ref: payload.items![0]!.ref }] }, harness_sync: payload }));
		const { status, out } = check(file);
		assert.equal(status, 0, JSON.stringify(out));
	});
	it("a payload StudyFlow would refuse fails the check", () => {
		const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lh-sfc-")), "bad.json");
		fs.writeFileSync(file, JSON.stringify({ harness_sync: { course: "MATRIS", syncId: "bad", items: [{ ref: "hx:nowhere:m9", fraction: 0.5, state: "in_progress" }] } }));
		const { status, out } = check(file);
		assert.equal(status, 1, JSON.stringify(out));
		assert.ok(out.results.some((r) => !r.ok));
	});
});
