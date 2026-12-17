#!/usr/bin/env node
/**
 * Kill leftover processes that workers and the app's cheap-model runs leave behind (user, 6 Nov: "spawning haiku
 * workers alot of them and not even cleaning them taking up memory and usage").
 *
 * Prints EVERY live headless `claude -p` run with its age, memory and parent, then kills the ones that must not
 * be there:
 *   orphan   its parent process no longer exists
 *   old      older than 30 minutes (src/server/turn-liveness.ts MAX_TURN_MS: no turn or one-shot run lasts that long)
 *   stalled  its parent is a node script in a Temp folder (a worker's run.mts), it is older than 5 minutes and it
 *            used no CPU over a short sample: the script is done or stuck, and the child keeps it alive
 * It also kills node processes running this repo's tsx/test scripts whose parent is gone.
 * An orphan-only rule printed "0 orphans" while 17 claude children of live, finished scripts sat there.
 *
 * Never touched: interactive Claude sessions (no `-p`) and the study app server (`next start`). Run by the project's
 * SubagentStop hook after every worker, and by hand: `node scripts/sweep-orphans.mjs`. `--dry` lists without killing.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const MAX_AGE_MS = 30 * 60_000;
export const STALL_AGE_MS = 5 * 60_000;

const PROCESS_QUERY =
	"Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,CommandLine," +
	"@{n='Created';e={if($_.CreationDate){[int64]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0}}}," +
	"@{n='Cpu';e={[int64]$_.UserModeTime+[int64]$_.KernelModeTime}} | ConvertTo-Json -Compress";

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8", timeout: 30000 });
const snapshot = () => {
	const parsed = JSON.parse(ps(PROCESS_QUERY) || "[]");
	return Array.isArray(parsed) ? parsed : [parsed];
};

/** A headless run: `claude -p` / `--print`. An interactive session has neither. */
export const isHeadlessClaude = (r) => r.Name === "claude.exe" && /(^|\s)(-p|--print)(\s|$)/.test(r.CommandLine ?? "");

const isRepoNode = (r) => {
	const cmd = r.CommandLine ?? "";
	return r.Name === "node.exe" && /learnharness/i.test(cmd) && /tsx|test-safe|scripts[\\/]/i.test(cmd) && !/next.*start/.test(cmd);
};

/** A node script run from a Temp folder (a worker's scratch script), as opposed to the app server or a repo script. */
const isTempNodeScript = (r) => r?.Name === "node.exe" && /[\\/]Temp[\\/]/i.test(r.CommandLine ?? "") && !/next.*start/.test(r.CommandLine ?? "");

/**
 * Decide what to kill. `cpuLater` maps pid to total CPU time (100 ns units) from a later sample; a Temp-script child
 * whose CPU did not move in between is stalled. Pure, so it can be tested on fixed snapshots.
 */
export function classify(rows, now, cpuLater = new Map()) {
	const byPid = new Map(rows.map((r) => [r.ProcessId, r]));
	const claudes = rows.filter(isHeadlessClaude);
	const verdicts = claudes.map((r) => {
		const parent = byPid.get(r.ParentProcessId);
		const age = r.Created ? now - r.Created : 0;
		let reason = null;
		if (!parent) reason = "orphan";
		else if (age > MAX_AGE_MS) reason = "old";
		else if (isTempNodeScript(parent) && age > STALL_AGE_MS && cpuLater.has(r.ProcessId) && cpuLater.get(r.ProcessId) === r.Cpu) reason = "stalled";
		return { row: r, parent, age, reason };
	});
	const nodes = rows.filter((r) => isRepoNode(r) && !byPid.has(r.ParentProcessId)).map((r) => ({ row: r, parent: undefined, age: r.Created ? now - r.Created : 0, reason: "orphan" }));
	return { all: verdicts, kill: [...verdicts.filter((v) => v.reason), ...nodes] };
}

/** Claude children that could be stalled and are worth a CPU sample. */
export const stallCandidates = (rows, now) => {
	const byPid = new Map(rows.map((r) => [r.ProcessId, r]));
	return rows.filter((r) => isHeadlessClaude(r) && r.Created && now - r.Created > STALL_AGE_MS && isTempNodeScript(byPid.get(r.ParentProcessId)));
};

const mb = (r) => Math.round((r.WorkingSetSize ?? 0) / 1048576);
const mins = (ms) => `${Math.round(ms / 60_000)} min`;
const parentText = (v) => (v.parent ? `${v.parent.Name} ${v.parent.ProcessId} ${(v.parent.CommandLine ?? "").slice(-90)}` : `gone (${v.row.ParentProcessId})`);

function main() {
	const dry = process.argv.includes("--dry");
	const now = Date.now();
	const rows = snapshot();
	const candidates = stallCandidates(rows, now);
	const cpuLater = new Map();
	if (candidates.length) {
		const wait = Date.now() + 3000;
		while (Date.now() < wait) { /* a short busy wait: the sample must be taken a moment later */ }
		for (const r of snapshot()) cpuLater.set(r.ProcessId, r.Cpu);
	}
	const { all, kill } = classify(rows, now, cpuLater);

	console.log(`headless claude -p processes alive: ${all.length}`);
	for (const v of all) console.log(`  claude ${v.row.ProcessId} age ${mins(v.age)} ${mb(v.row)} MB parent ${parentText(v)}${v.reason ? ` => ${v.reason}` : " => keep"}`);

	let freedMb = 0;
	for (const v of kill) {
		freedMb += mb(v.row);
		console.log(`${dry ? "would kill" : "killed"} ${v.row.Name} ${v.row.ProcessId} (${mb(v.row)} MB, ${v.reason}): ${(v.row.CommandLine ?? "").slice(0, 120)}`);
		if (!dry) {
			try { execFileSync("taskkill", ["/PID", String(v.row.ProcessId), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone: nothing to free */ }
		}
	}
	console.log(`sweep-orphans: ${all.length} claude -p alive, ${kill.length} to kill, ${freedMb} MB${dry ? " (dry run)" : " freed"}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
