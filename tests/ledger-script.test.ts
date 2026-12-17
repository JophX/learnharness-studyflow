/** scripts/ui-test/ledger.mjs: continuations are not calls, and a length stop followed by ANY later call in the session is flagged (9 Nov, SM-01). */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ledger-"));
const dataDir = path.join(ROOT, "data");
fs.mkdirSync(path.join(dataDir, "usage"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "state.json"), JSON.stringify({ dataDir }));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const row = (at: string, extra: Record<string, unknown>) => JSON.stringify({ at, feature: "lesson-plan", session: "s1", model: "haiku", effort: "low", outputTokens: 10, ...extra });
fs.writeFileSync(path.join(dataDir, "usage", "model-calls.jsonl"), [
	row("2026-11-09T19:27:01.000Z", { outputTokens: 669 }),
	row("2026-11-09T19:27:01.100Z", { outputTokens: 0, continuation: true, stop: "toolUse" }),
	row("2026-11-09T19:27:01.200Z", { outputTokens: 0, continuation: true, stop: "toolUse" }),
	row("2026-11-09T19:27:40.000Z", { outputTokens: 8000, stop: "length" }),
	row("2026-11-09T19:28:06.000Z", { outputTokens: 5001 }),
	row("2026-11-09T19:28:16.000Z", { outputTokens: 3242 }),
].join("\n") + "\n");
const run = (...a: string[]) => spawnSync(process.execPath, ["scripts/ui-test/ledger.mjs", ...a], { env: { ...process.env, LH_SANDBOX_ROOT: ROOT }, encoding: "utf8" });

it("counts billed calls only, keeps continuations apart, and flags a length stop followed by a call 26 s later", () => {
	const r = run("--since", "2026-11-09T19:26:00Z");
	const j = JSON.parse(r.stdout);
	assert.equal(j.perFeature["lesson-plan"].calls, 4);
	assert.equal(j.perFeature["lesson-plan"].continuations, 2);
	assert.equal(j.totals.calls, 4);
	assert.ok(j.flags.some((f: string) => /length stop, then another lesson-plan call 26 s later/.test(f)), JSON.stringify(j.flags));
	assert.equal(r.status, 1);
});
it("rejects a --since that is not a date instead of reading everything", () => {
	assert.equal(run("--since", "yesterday-ish").status, 2);
});
