#!/usr/bin/env node
/**
 * A small sandbox server: a copy of the study data (no models, usage or audio) and the already-built production server
 * (`next start`, the same one build-swap serves on :3000) on :3001, reading and writing ONLY the copy.
 *
 *   node scripts/sandbox-server.mjs [--fresh] [--dir <path>] [--port 3001] [--prompts <dir>]   copy (once), start
 *   node scripts/sandbox-server.mjs --stop [--dir <path>]                                       kill the server's whole process tree
 *   node scripts/sandbox-server.mjs --status
 *
 * --fresh    delete the sandbox and copy again from data/ (stops its server first).
 * --prompts  a tree laid out like src/agent/prompts (shared/, teacher/, companion/, prober/, practice/, purposes/, system-prompt.md).
 *            Each valid file is copied into <sandbox>/data/prompts/ and its switch is turned on in the sandbox's settings.json
 *            (agent.prompts["<segment path>"] = true: a segment is live only when its switch is on AND its file exists).
 *            setup/<name>.md files work too (course-setup prompts read through src/agent/setup-prompts.ts); other files are listed and skipped.
 *
 * Sandbox dir: %LOCALAPPDATA%\lh-sandbox (override with --dir or LH_SANDBOX_DIR). Holds data/ (LH_DATA_DIR), state.json, server.log.
 * Never builds, never touches :3000, never writes to the real data/. Port 3000 is refused. StudyFlow cannot be reached from the
 * sandbox: the copied studyflow/settings.json has no execUrl, and the outbox and sync queues are not copied.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { killTree } from "./build-guarded.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const REAL_DATA = path.join(REPO, "data");

/** What is copied from data/: records and course material the app reads (library 33 MB, mind 11 MB: without them the course folders look empty and lessons lose their sources). Not copied: voice (models, GBs), usage, backups, logs. */
export const COPY_DIRS = ["chats", "learner", "runbooks", "summaries", "courses", "graph", "review", "study", "labs", "studyflow", "library", "mind"];
export const COPY_FILES = ["settings.json"];
/** StudyFlow's pending queues and sent log: never copied, so nothing waits to be sent anywhere. */
const SKIP_STUDYFLOW = new Set(["outbox.json", "outbox-done.json", "sync-queue.json", "sent.jsonl"]);

const FRAGMENT_RE = /^\d+-[\w.-]+\.md$/;
/** Same rules as src/core/prompt-segments.ts isValidSegmentPath (the mirror layout of config.PROMPTS_OVERRIDE_DIR). */
export function isSegmentPath(p) {
	if (p === "system-prompt.md") return true;
	if (/^purposes\/[a-z][a-z-]*\.md$/.test(p)) return true;
	if (/^setup\/[a-z][\w-]*\.md$/.test(p)) return true;
	const m = /^(prober|teacher|practice|companion|shared)\/([\w.-]+\.md)$/.exec(p);
	return Boolean(m && FRAGMENT_RE.test(m[2]));
}

const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const inside = (child, parent) => { const r = path.relative(path.resolve(parent), path.resolve(child)); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };

/** Refuses a sandbox that is, or lies in or around, the real data. */
export function assertSandboxSafe(dir, realData = REAL_DATA) {
	if (inside(dir, realData) || inside(realData, dir)) throw new Error(`The sandbox dir ${dir} overlaps the real data dir ${realData}; pick another.`);
}

/** Copy the small records into <dir>/data. Returns what was copied. Links are never followed. */
export function copyData({ from = REAL_DATA, dir }) {
	assertSandboxSafe(dir, from);
	const to = path.join(dir, "data");
	fs.mkdirSync(to, { recursive: true });
	const done = [];
	for (const d of COPY_DIRS) {
		const src = path.join(from, d);
		if (!fs.existsSync(src)) continue;
		fs.cpSync(src, path.join(to, d), { recursive: true, filter: (s) => !isLink(s) && !(d === "studyflow" && path.dirname(s) === src && SKIP_STUDYFLOW.has(path.basename(s))) });
		done.push(d);
	}
	for (const f of COPY_FILES) {
		const src = path.join(from, f);
		if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(to, f)); done.push(f); }
	}
	// StudyFlow must not be reachable from here: the copy keeps no execUrl (the real one writes to the real StudyFlow).
	const sfSettings = path.join(to, "studyflow", "settings.json");
	if (fs.existsSync(sfSettings)) { const s = readJson(sfSettings, {}); delete s.execUrl; delete s.adminKey; writeJson(sfSettings, s); }
	return done;
}

/** Copy a prompt tree into the sandbox's override dir and turn each segment's switch on. Returns { applied, skipped }. */
export function applyPrompts({ promptsDir, dataDir }) {
	const applied = [], skipped = [];
	const walk = (d, prefix) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const rel = prefix ? `${prefix}/${e.name}` : e.name;
			if (isLink(path.join(d, e.name))) continue;
			if (e.isDirectory()) walk(path.join(d, e.name), rel);
			else if (e.isFile() && e.name.endsWith(".md")) {
				if (!isSegmentPath(rel)) { skipped.push(rel); continue; }
				const dst = path.join(dataDir, "prompts", ...rel.split("/"));
				fs.mkdirSync(path.dirname(dst), { recursive: true });
				fs.copyFileSync(path.join(d, e.name), dst);
				applied.push(rel);
			}
		}
	};
	walk(promptsDir, "");
	const file = path.join(dataDir, "settings.json");
	const s = readJson(file, { version: 1 });
	s.agent = { ...(s.agent ?? {}), prompts: { ...(s.agent?.prompts ?? {}), ...Object.fromEntries(applied.map((p) => [p, true])) } };
	writeJson(file, s);
	return { applied, skipped };
}

// ───────────────────────────── process control ─────────────────────────────

const listenerPids = (port) => {
	try {
		const out = execFileSync("powershell", ["-NoProfile", "-Command", `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`], { encoding: "utf8" });
		return out.split(/\s+/).filter(Boolean).map(Number).filter((n) => n > 0);
	} catch { return []; }
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function stop(dir) {
	const stateFile = path.join(dir, "state.json");
	const st = readJson(stateFile, null);
	if (!st?.pid) { console.log("sandbox-server: nothing recorded as running."); return true; }
	killTree(st.pid);
	for (let i = 0; i < 20 && (alive(st.pid) || listenerPids(st.port).includes(st.pid)); i++) await sleep(300);
	const left = listenerPids(st.port);
	if (alive(st.pid) || left.includes(st.pid)) { console.error(`sandbox-server: pid ${st.pid} is still up; state kept.`); return false; }
	fs.rmSync(stateFile, { force: true });
	console.log(`sandbox-server: stopped pid ${st.pid} and its tree (port ${st.port}${left.length ? `, but pids ${left.join(",")} still listen there and are not ours; left alone` : " is free"}).`);
	return true;
}

async function start({ dir, port, fresh, prompts, claims }) {
	if (port === 3000) throw new Error("Port 3000 is the real server; the sandbox never uses it.");
	if (!fs.existsSync(path.join(REPO, ".next", "BUILD_ID"))) throw new Error("No production build in .next (BUILD_ID missing). This script never builds.");
	const stateFile = path.join(dir, "state.json");
	const prev = readJson(stateFile, null);
	if (prev?.pid && alive(prev.pid)) {
		if (!fresh && !prompts && prev.port === port) { console.log(`sandbox-server: already running on :${prev.port} (pid ${prev.pid}).`); return; }
		if (!(await stop(dir))) throw new Error("Could not stop the running sandbox server.");
	}
	if (listenerPids(port).length) throw new Error(`Port ${port} is already in use by something that is not this sandbox (pids ${listenerPids(port).join(",")}). Not touching it.`);
	const dataDir = path.join(dir, "data");
	if (fresh && fs.existsSync(dir)) { assertSandboxSafe(dir); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
	if (!fs.existsSync(dataDir)) { const done = copyData({ dir }); console.log(`sandbox-server: copied ${done.join(", ")} into ${dataDir}`); }
	else console.log(`sandbox-server: reusing ${dataDir} (--fresh to recopy)`);
	if (prompts) {
		const r = applyPrompts({ promptsDir: prompts, dataDir });
		console.log(`sandbox-server: prompt overrides on (${r.applied.length}): ${r.applied.join(", ") || "none"}`);
		if (r.skipped.length) console.log(`sandbox-server: NOT overridable, skipped (${r.skipped.length}): ${r.skipped.join(", ")}`);
	}
	const env = { ...process.env, LH_DATA_DIR: dataDir, LH_VOICE_DIR: process.env.LH_VOICE_DIR ?? path.join(REAL_DATA, "voice"), PORT: String(port),
		// At most two background claude processes (the second only under the commit limit below; one otherwise) (~470 MB each): the test copy must not fan out next to RL training. The live app is unlimited.
		LH_MAX_BG_LLM_PROCS: process.env.LH_MAX_BG_LLM_PROCS ?? "2",
		// ...but the second only while Windows commit charge is under this percent; above it the cap is 1 for new grants.
		LH_BG_LLM_COMMIT_SECOND: process.env.LH_BG_LLM_COMMIT_SECOND ?? "72" };
	// --claims: the claims check on for this test copy, with an 8 s wait; every check's latency and outcome goes to <data>/debug/claims-latency.jsonl. Off otherwise.
	if (claims) { env.LH_CLAIMS_CHECK = "1"; env.LH_CLAIMS_TIMEOUT_MS = "8000"; console.log(`sandbox-server: claims check on (8000 ms); latency log ${path.join(dataDir, "debug", "claims-latency.jsonl")}`); }
	delete env.CLAUDECODE; delete env.ANTHROPIC_API_KEY;
	const log = path.join(dir, "server.log");
	const out = fs.openSync(log, "a");
	const child = spawn(process.execPath, [path.join(REPO, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: REPO, env, detached: true, windowsHide: true, stdio: ["ignore", out, out] });
	child.unref();
	writeJson(stateFile, { pid: child.pid, port, dataDir, startedAt: new Date().toISOString() });
	for (let i = 0; i < 60; i++) {
		try { if ((await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })).status === 200) { console.log(`sandbox-server: up on http://127.0.0.1:${port}  pid ${child.pid}  data ${dataDir}  log ${log}`); return; } } catch { /* not up yet */ }
		if (!alive(child.pid)) break;
		await sleep(1000);
	}
	await stop(dir);
	throw new Error(`The server did not come up; see ${log}`);
}

export function parseArgs(argv) {
	const a = { fresh: false, stop: false, status: false, port: 3001, dir: process.env.LH_SANDBOX_DIR, prompts: undefined, claims: false };
	for (let i = 0; i < argv.length; i++) {
		const v = argv[i];
		if (v === "--fresh") a.fresh = true;
		else if (v === "--stop") a.stop = true;
		else if (v === "--status") a.status = true;
		else if (v === "--port") a.port = Number(argv[++i]);
		else if (v === "--dir") a.dir = argv[++i];
		else if (v === "--claims") a.claims = true;
		else if (v === "--prompts") a.prompts = argv[++i];
		else throw new Error(`Unknown argument ${v}`);
	}
	if (!Number.isInteger(a.port) || a.port < 1) throw new Error("--port needs a number");
	a.dir = path.resolve(a.dir ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), "lh-sandbox"));
	if (a.prompts) { a.prompts = path.resolve(a.prompts); if (!fs.existsSync(a.prompts)) throw new Error(`--prompts dir not found: ${a.prompts}`); }
	return a;
}

async function main() {
	const a = parseArgs(process.argv.slice(2));
	assertSandboxSafe(a.dir);
	if (a.stop) { process.exitCode = (await stop(a.dir)) ? 0 : 1; return; }
	if (a.status) { const st = readJson(path.join(a.dir, "state.json"), null); console.log(st?.pid && alive(st.pid) ? `running: pid ${st.pid} port ${st.port} data ${st.dataDir}` : "not running"); return; }
	await start(a);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main().catch((e) => { console.error(`sandbox-server: ${e.message}`); process.exitCode = 1; });
}
