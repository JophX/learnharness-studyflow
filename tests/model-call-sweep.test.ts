import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { killAllProcesses, startedProcessCount, trackProcess, untrackProcess, type LiveProcess } from "../src/agent/claude-code/live-processes.ts";
import { sweepModelCalls } from "../src/server/model-call-sweep.ts";
import { errorLogPath } from "../src/server/crash-log.ts";

const fake = (sessionId: string, kills: string[]): LiveProcess => ({ owner: Symbol(sessionId), sessionId, toolCallIds: [], kill() { kills.push(sessionId); } });

test("the sweep kills only processes older than the limit and logs them", () => {
	const dir = mkdtempSync(join(tmpdir(), "sweep-"));
	const kills: string[] = [];
	const old = fake("old", kills), young = fake("young", kills);
	const base = startedProcessCount();
	trackProcess(old);
	trackProcess(young);
	assert.equal(startedProcessCount(), base + 2);
	const t0 = Date.now();
	assert.equal(sweepModelCalls(dir, 600_000, t0 + 30_000), 0);
	assert.deepEqual(kills, []);
	assert.equal(sweepModelCalls(dir, 600_000, t0 + 601_000), 2);
	assert.deepEqual(kills.sort(), ["old", "young"]);
	assert.match(readFileSync(errorLogPath(dir), "utf8"), /model-call-sweep[\s\S]*session old/);
	untrackProcess(old); untrackProcess(young);
	assert.equal(startedProcessCount(), base);
	rmSync(dir, { recursive: true, force: true });
});

test("shutdown kills every tracked process", () => {
	const kills: string[] = [];
	const a = fake("a", kills), b = fake("b", kills);
	trackProcess(a); trackProcess(b);
	assert.ok(killAllProcesses() >= 2);
	assert.ok(kills.includes("a") && kills.includes("b"));
	untrackProcess(a); untrackProcess(b);
});
