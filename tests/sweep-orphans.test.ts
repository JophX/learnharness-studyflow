/**
 * scripts/sweep-orphans.mjs decisions on fixed process snapshots: the orphan-only rule once reported "0 orphans"
 * while 17 headless claude children of live, finished worker scripts held ~4 GB.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { classify, MAX_AGE_MS, STALL_AGE_MS, stallCandidates } from "../scripts/sweep-orphans.mjs";

const NOW = 1_000_000_000_000;
type Row = { ProcessId: number; ParentProcessId: number; Name: string; WorkingSetSize: number; CommandLine: string; Created: number; Cpu: number };
const row = (over: Partial<Row>): Row => ({ ProcessId: 1, ParentProcessId: 0, Name: "node.exe", WorkingSetSize: 0, CommandLine: "", Created: NOW, Cpu: 0, ...over });
const claude = (pid: number, parent: number, ageMs: number, cmd = "claude.exe -p --model haiku --input-format stream-json"): Row =>
	row({ ProcessId: pid, ParentProcessId: parent, Name: "claude.exe", CommandLine: cmd, Created: NOW - ageMs, Cpu: 500 });
const tempScript = row({ ProcessId: 10, CommandLine: "node C:\\Users\\you\\AppData\\Local\\Temp\\claude\\x\\scratchpad\\run.mts gloss" });
const server = row({ ProcessId: 20, CommandLine: "node node_modules/next/dist/bin/next start -p 3000 C:\\Users\\you\\learnharness" });
const verdicts = (rows: Row[], cpuLater = new Map<number, number>()) => classify(rows, NOW, cpuLater).all.map((v: { row: Row; reason: string | null }) => [v.row.ProcessId, v.reason]);

test("a young claude -p child of a live parent is kept", () => {
	assert.deepEqual(verdicts([tempScript, claude(11, 10, 60_000)]), [[11, null]]);
});

test("a claude -p whose parent is gone is an orphan", () => {
	assert.deepEqual(verdicts([claude(11, 999, 60_000)]), [[11, "orphan"]]);
});

test("a claude -p older than 30 minutes dies even under a live parent, including the app server", () => {
	assert.deepEqual(verdicts([server, claude(21, 20, MAX_AGE_MS + 1)]), [[21, "old"]]);
	assert.deepEqual(verdicts([server, claude(21, 20, MAX_AGE_MS - 60_000)]), [[21, null]]);
});

test("a child of a Temp node script is stalled when it is over 5 minutes old and its CPU did not move", () => {
	const rows = [tempScript, claude(11, 10, STALL_AGE_MS + 1_000)];
	assert.equal(stallCandidates(rows, NOW).length, 1);
	assert.deepEqual(verdicts(rows, new Map([[11, 500]])), [[11, "stalled"]]);
	assert.deepEqual(verdicts(rows, new Map([[11, 900]])), [[11, null]], "still computing: kept");
	assert.deepEqual(verdicts(rows), [[11, null]], "no sample, no verdict");
});

test("the 5 minute stall rule never applies to the app server's children", () => {
	const rows = [server, claude(21, 20, STALL_AGE_MS + 1_000)];
	assert.equal(stallCandidates(rows, NOW).length, 0);
	assert.deepEqual(verdicts(rows, new Map([[21, 500]])), [[21, null]]);
});

test("interactive claude sessions (no -p) and the server itself are never killed", () => {
	const interactive = claude(30, 999, MAX_AGE_MS * 4, "claude.exe --model opus");
	const { all, kill } = classify([interactive, server], NOW);
	assert.equal(all.length, 0);
	assert.equal(kill.length, 0);
});
