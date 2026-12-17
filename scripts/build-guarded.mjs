#!/usr/bin/env node
/**
 * The "build moment": `next build` that cannot push the machine over. The PC shares RAM with a critical process, so
 * Windows commit charge (TotalVirtualMemorySize - FreeVirtualMemory, over TotalVirtualMemorySize) is polled every
 * 2 s and the whole build tree is killed at once if it passes the abort limit (77% by default).
 *   node scripts/build-guarded.mjs
 * Exit 3 = not started: commit already above LH_BUILD_START_MAX (default 70). Abort limit: LH_BUILD_COMMIT_LIMIT (default 77, max 95; or absolute GB via LH_BUILD_COMMIT_LIMIT_GB / LH_BUILD_START_MAX_GB).
 * To build without stopping the servers for the whole build, use scripts/build-swap.mjs instead.
 * The build runs with --max-old-space-size=1536 and LH_BUILD_LOW_MEM=1 (next.config.ts then sets experimental.cpus=1,
 * staticGenerationMaxConcurrency=1, workerThreads=false). Afterwards next-env.d.ts and AGENTS.md are restored by git.
 */
import { execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseLimits } from "./lib/swap-core.mjs";

// Default 77% (27 GB of 34.9 GB, the training run owner, 6 Nov). Override: LH_BUILD_COMMIT_LIMIT or _GB.
export const COMMIT_LIMIT_PCT = parseLimits(process.env).abort;
export const POLL_MS = 2000;

/** The guard: pure of the OS. `child` is a spawned process, `readCommitPct` returns the commit % now, `readTreeRssMb` the tree's RSS. */
export function guard({ child, readCommitPct, readTreeRssMb = () => 0, killTree, limit = COMMIT_LIMIT_PCT, pollMs = POLL_MS, setTimer = setInterval, clearTimer = clearInterval }) {
	return new Promise((resolve) => {
		const r = { peakCommitPct: 0, peakRssMb: 0, aborted: false, code: null };
		let done = false;
		const finish = (code) => { if (done) return; done = true; clearTimer(timer); r.code = code; resolve(r); };
		const tick = () => {
			if (done) return;
			const pct = readCommitPct();
			r.peakCommitPct = Math.max(r.peakCommitPct, pct);
			r.peakRssMb = Math.max(r.peakRssMb, readTreeRssMb());
			if (pct > limit && !r.aborted) { r.aborted = true; r.abortedAtPct = pct; killTree(child.pid); }
		};
		const timer = setTimer(tick, pollMs);
		tick();
		child.on("exit", (code) => finish(r.aborted ? 1 : (code ?? 1)));
	});
}

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
export const readCommitTotalGb = () => Number(ps("(Get-CimInstance Win32_OperatingSystem).TotalVirtualMemorySize")) / 1048576;
export const readCommitPct = () => {
	const [total, free] = ps("$o=Get-CimInstance Win32_OperatingSystem; \"$($o.TotalVirtualMemorySize) $($o.FreeVirtualMemory)\"").split(/\s+/).map(Number);
	return ((total - free) / total) * 100;
};
export const killTree = (pid) => { try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ } };
export const treeRssMb = (pid) => {
	try {
		const out = ps(`$ids=@(${pid}); $all=Get-CimInstance Win32_Process; do{$n=$all|?{$ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId}|%{$_.ProcessId}; $ids+=$n}while($n); [math]::Round((Get-Process -Id $ids -ErrorAction SilentlyContinue|Measure-Object WorkingSet64 -Sum).Sum/1MB)`);
		return Number(out) || 0;
	} catch { return 0; }
};

/** The env a guarded build runs with (also used by build-swap.mjs, which adds NEXT_DIST_DIR). */
export function buildEnv(extra = {}) {
	return { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=${process.env.LH_BUILD_HEAP_MB || 2048}`.trim(), LH_BUILD_LOW_MEM: "1", LH_NO_STANDALONE: "1", ...extra };
}
// Webpack is the default (10 Nov: build-tree peak 3.1 GB vs ~7 GB for Turbopack). LH_BUILD_TURBOPACK=1 opts back into Turbopack.
export const buildArgs = () => (process.env.LH_BUILD_TURBOPACK === "1" ? ["next", "build"] : ["next", "build", "--webpack"]);

async function main() {
	const { abort, startMax } = parseLimits(process.env, readCommitTotalGb()), now = readCommitPct();
	if (now > startMax) { console.error(`build-guarded: NOT STARTED. Commit charge is ${now.toFixed(1)}% (start gate ${startMax}%, LH_BUILD_START_MAX). Retry later.`); process.exit(3); }
	const LIMIT = abort;
	const env = buildEnv();
	// Measured: Turbopack's Rust workers ignore the Node heap cap (3.9 GB 5 Nov, ~7 GB by 10 Nov; aborted at the commit guard).
	// Webpack (the default since 10 Nov) peaked at 3.1 GB build-tree RSS / +9.5 points of commit (64.7% -> 74.2%) with the
	// in-build TypeScript check on (27 s). The 5 Nov node:crypto failure was a real client-bundle leak (src/core barrel
	// re-exporting coverage.ts), fixed and pinned by tests/client-bundle-purity.test.ts.
	const args = buildArgs();
	const child = spawn("npx", args, { env, stdio: "inherit", shell: true });
	const r = await guard({ child, readCommitPct, readTreeRssMb: () => treeRssMb(child.pid), killTree, limit: LIMIT });
	console.log(`\nbuild-guarded: peak commit ${r.peakCommitPct.toFixed(1)}%, peak build-tree RSS ${r.peakRssMb} MB`);
	for (const f of ["next-env.d.ts", "AGENTS.md"]) { try { execFileSync("git", ["restore", f], { stdio: "ignore" }); } catch { /* unchanged or untracked */ } }
	if (r.aborted) { console.error(`build-guarded: ABORTED. Commit charge reached ${r.abortedAtPct.toFixed(1)}% (limit ${LIMIT.toFixed(1)}%); the build tree was killed. Nothing was built.`); process.exit(1); }
	if (r.code !== 0) console.error(`build-guarded: next build failed with exit code ${r.code}.`);
	process.exit(r.code ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
