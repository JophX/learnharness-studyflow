#!/usr/bin/env node
/**
 * Opportunistic build that never costs the training run or the servers.
 *   $env:LH_SWAP_SCRATCH='<scratchpad dir>'; node scripts/build-swap.mjs [--dry-run]
 * 1. Start gate: if Windows commit charge is already above LH_BUILD_START_MAX (default 70) exit 3 at once; retry later.
 * 2. `next build` runs into the staging dir .next-staging (NEXT_DIST_DIR) under the commit guard (abort above
 *    LH_BUILD_COMMIT_LIMIT, default 77). The servers keep running on .next the whole time.
 * 3. Only on success: stop each server by its listening port (taskkill /T /F), rename .next -> .next-old,
 *    .next-staging -> .next, start the servers again (detached, `npx next start`), require HTTP 200 on each, warm each (GET-only, once per page route, time logged per URL), delete .next-old.
 *    If the swap or the health check fails, .next-old is renamed back, the servers are restarted on it and warmed the same way.
 * --from <dir>: no build. <dir> is a ready dist folder built elsewhere (must contain BUILD_ID); it is copied to .next-staging
 *    (servers still up; your folder is left alone), then steps 3 as above. No start gate (the swap needs no memory).
 * On abort or build failure .next and the servers are untouched and .next-staging is deleted.
 * Env: LH_SWAP_SCRATCH (required unless --dry-run; server logs go to <it>\server<port>.log),
 *      LH_SWAP_SERVERS (default "3000;3001:LH_DATA_DIR=<scratch>\walk-data"; ';' between servers, ":K=V,K=V" extra env),
 *      LH_BUILD_COMMIT_LIMIT, LH_BUILD_START_MAX (percent; or LH_BUILD_COMMIT_LIMIT_GB / LH_BUILD_START_MAX_GB, absolute GB, e.g. 27), LH_BUILD_HEAP_MB, LH_BUILD_TURBOPACK=1 (webpack is the default).
 * Exit: 0 built+swapped+healthy | 1 build failed | 2 guard aborted (commit limit) | 3 not started (start gate)
 *       | 4 swap failed, old build restored | 5 new build unhealthy, old build restored | 6 rollback failed: look at .next / .next-old by hand.
 * --from refuses (exit 2, nothing touched) when its BUILD_ID is the live .next/BUILD_ID: that is the old build, not a new one.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildArgs, buildEnv, guard, killTree, readCommitPct, readCommitTotalGb, treeRssMb } from "./build-guarded.mjs";
import { copyTree, removeTree } from "./lib/tree.mjs";
import { EXIT, WARM_PATHS, liveBuildClash, parseLimits, parseServers, runSwap, serverStartCommand, warmUp } from "./lib/swap-core.mjs";

const root = path.resolve(import.meta.dirname, "..");
const DIST = ".next", STAGING = ".next-staging", OLD = ".next-old";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abs = (p) => path.resolve(root, p);

/** --from accepts a folder holding BUILD_ID or one holding .next/BUILD_ID (remote-build.mjs layout). */
const resolveDist = (d) => (!existsSync(path.join(abs(d), "BUILD_ID")) && existsSync(path.join(abs(d), ".next", "BUILD_ID")) ? path.join(d, ".next") : d);

const listenerPids = (port) => {
	try {
		const out = execFileSync("powershell", ["-NoProfile", "-Command", `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`], { encoding: "utf8" });
		return out.split(/\s+/).filter(Boolean).map(Number).filter((n) => n > 0);
	} catch { return []; }
};

const realFs = {
	exists: (p) => existsSync(abs(p)),
	rmrf: (p) => removeTree(abs(p)), // unlinks junctions, never follows them
	async rename(a, b) {
		for (let i = 0; ; i++) {
			try { return renameSync(abs(a), abs(b)); } catch (e) {
				if (i >= 10 || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(e.code)) throw e;
				await sleep(500);
			}
		}
	},
};

const realProc = {
	async stopServer({ port }) {
		for (const pid of listenerPids(port)) killTree(pid);
		for (let i = 0; i < 30 && listenerPids(port).length; i++) await sleep(500);
		if (listenerPids(port).length) throw new Error(`port ${port} still listening after kill`);
	},
	startServer({ port, env, log }) {
		const e = { ...process.env, ...env };
		delete e.CLAUDECODE; delete e.ANTHROPIC_API_KEY;
		const { file, args } = serverStartCommand({ port, log });
		execFileSync(file, args, { cwd: root, env: e, windowsHide: true, stdio: "ignore" });
	},
	async healthy({ port }) {
		for (let i = 0; i < 60; i++) {
			try { if ((await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })).status === 200) return true; } catch { /* not up yet */ }
			await sleep(1000);
		}
		return false;
	},
	/** GET-only warm-up so the first browser visit is not the cold compile. Never throws; output goes to the swap log. */
	async warm({ port }, log) { await warmUp({ port, log }); },
};

/** Dry run: the same swap code over fake layers, so the printed order is the real order. */
const dryLayers = () => ({
	fs: { exists: () => true, rmrf: () => {}, rename: async () => {} },
	proc: {
		stopServer: async (s) => console.log(`    (would taskkill /T /F the listener pids now on port ${s.port}: [${listenerPids(s.port).join(",")}])`),
		startServer: (s) => console.log(`    (would run: cmd /c npx next start -p ${s.port} > ${s.log}${Object.keys(s.env).length ? `  with ${JSON.stringify(s.env)}` : ""})`),
		healthy: async (s) => { console.log(`    (would GET http://127.0.0.1:${s.port}/ until 200, max 60 s)`); return true; },
		warm: async (s) => console.log(`    (would GET ${WARM_PATHS.length + 1} pages once each on port ${s.port}, in order, logging the time per URL)`),
	},
});

async function main() {
	const dry = process.argv.includes("--dry-run");
	const fi = process.argv.indexOf("--from"); let from = fi > 0 ? process.argv[fi + 1] : null;
	if (fi > 0 && !from) { console.error("build-swap: --from needs a directory"); process.exit(EXIT.BUILD_FAILED); }
	const { abort, startMax } = parseLimits(process.env, readCommitTotalGb());
	const servers = parseServers(dry ? { LH_SWAP_SCRATCH: "<scratch>", ...process.env } : process.env);
	if (from) {
		from = resolveDist(from);
		if (!existsSync(path.join(abs(from), "BUILD_ID"))) { console.error(`build-swap: ${from} has no BUILD_ID; not a finished build. Nothing touched.`); process.exit(EXIT.BUILD_FAILED); }
		const liveIdFile = path.join(abs(DIST), "BUILD_ID");
		const clash = liveBuildClash(readFileSync(path.join(abs(from), "BUILD_ID"), "utf8"), existsSync(liveIdFile) ? readFileSync(liveIdFile, "utf8") : null);
		if (clash) { console.error(`build-swap: REFUSED. ${from} is the build already live in ${DIST} (BUILD_ID ${clash}), so swapping it in would change nothing. Nothing touched. Pass the freshly built folder.`); process.exit(EXIT.ABORTED); }
		console.log(`build-swap: --from ${abs(from)}${dry ? " [dry run]" : ""}`);
		if (dry) console.log(`1. copy ${abs(from)} -> ${STAGING} (servers still up), then:`);
		else { realFs.rmrf(STAGING); copyTree(abs(from), abs(STAGING)); }
		const lay = dry ? dryLayers() : { fs: realFs, proc: realProc };
		const res = await runSwap({ ...lay, servers, dist: DIST, staging: STAGING, old: OLD, log: (s) => console.log("  - " + s) });
		if (!dry && res.code !== EXIT.OK && res.code !== EXIT.ROLLBACK_FAILED) realFs.rmrf(STAGING);
		console.log(`build-swap: exit ${res.code}`);
		process.exit(res.code);
	}
	const now = readCommitPct();
	console.log(`build-swap: commit ${now.toFixed(1)}% (start gate ${startMax}%, abort limit ${abort}%)${dry ? " [dry run]" : ""}`);
	if (now > startMax) { console.error(`build-swap: NOT STARTED. Commit charge ${now.toFixed(1)}% is above the start gate ${startMax}%. Retry later.`); process.exit(EXIT.START_GATE); }
	if (dry) {
		console.log(`1. rm ${STAGING}; run: npx ${buildArgs().join(" ")}  (env NEXT_DIST_DIR=${STAGING}, LH_BUILD_LOW_MEM=1, guard aborts above ${abort}%)`);
		console.log("2. on success (BUILD_ID present in staging), swap steps:");
		const { fs, proc } = dryLayers();
		const r = await runSwap({ fs, proc, servers, dist: DIST, staging: STAGING, old: OLD, log: (s) => console.log("  - " + s) });
		console.log(`3. on abort/failure: rm ${STAGING}, leave ${DIST} and servers untouched (exit 2 / 1). Dry swap exit code would be ${r.code}.`);
		return;
	}
	realFs.rmrf(STAGING);
	const child = spawn("npx", buildArgs(), { env: buildEnv({ NEXT_DIST_DIR: STAGING }), stdio: "inherit", shell: true, cwd: root });
	const r = await guard({ child, readCommitPct, readTreeRssMb: () => treeRssMb(child.pid), killTree, limit: abort });
	console.log(`\nbuild-swap: peak commit ${r.peakCommitPct.toFixed(1)}%, peak build-tree RSS ${r.peakRssMb} MB`);
	for (const f of ["next-env.d.ts", "AGENTS.md", "tsconfig.json"]) { try { execFileSync("git", ["restore", f], { stdio: "ignore", cwd: root }); } catch { /* unchanged or untracked */ } }
	if (r.aborted) { realFs.rmrf(STAGING); console.error(`build-swap: ABORTED at ${r.abortedAtPct.toFixed(1)}% commit (limit ${abort}%). ${DIST} and the servers are untouched.`); process.exit(EXIT.ABORTED); }
	if (r.code !== 0) { realFs.rmrf(STAGING); console.error(`build-swap: next build failed (exit ${r.code}). ${DIST} and the servers are untouched.`); process.exit(EXIT.BUILD_FAILED); }
	// `next start` never reads standalone/ (the Electron bundle, ~4 GB with data/voice/venv traced in). The 10 Nov
	// local build left it in .next and filled C: (sandbox copies then failed with ENOSPC); remote-build already skips it.
	realFs.rmrf(path.join(STAGING, "standalone"));
	const res = await runSwap({ fs: realFs, proc: realProc, servers, dist: DIST, staging: STAGING, old: OLD, log: (s) => console.log("build-swap: " + s) });
	if (res.code !== EXIT.OK && res.code !== EXIT.ROLLBACK_FAILED) realFs.rmrf(STAGING);
	console.log(`build-swap: exit ${res.code}`);
	process.exit(res.code);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
