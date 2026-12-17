#!/usr/bin/env node
/**
 * The study launcher (start-learning.cmd runs this).
 *
 *   1. If the app already answers on the port, just open it.
 *   2. Production when possible: reuse .next when it is newer than the code;
 *      rebuild when the code changed AND the machine has memory to spare
 *      (a build needs a few GB; this PC often runs training jobs).
 *   3. Otherwise dev mode (slower first page, no build).
 *   4. Open Edge on Today once the server answers. Closing the window stops it.
 *
 * Flags: --port N (default 3000; StudyFlow's "Study in the harness" link
 * expects 3000), --dev (skip production), --build (force a rebuild),
 * --no-open.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { warmUp } from "./lib/swap-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const port = Number(args[args.indexOf("--port") + 1]) || 3000;
const url = `http://localhost:${port}/today`;
/** Head-room a production build needs, measured 2026-11-05 (killed at +2.2 GB after 13 s, still compiling). */
const BUILD_NEEDS_GB = 4;
const COMMIT_LIMIT = 0.85;

// The app talks to the Claude CLI login, never to an API key or a parent Claude session.
delete process.env.CLAUDECODE;
delete process.env.ANTHROPIC_API_KEY;

const say = (s) => console.log(`[study] ${s}`);
const next = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");

async function answers(timeoutMs = 1500) {
	try {
		const res = await fetch(`http://127.0.0.1:${port}/api/studyflow`, { signal: AbortSignal.timeout(timeoutMs) });
		return res.ok && (res.headers.get("content-type") ?? "").includes("json");
	} catch {
		return false;
	}
}

/** Newest modification time under the paths that make up the built app. */
function newestSource() {
	let newest = 0;
	const walk = (p) => {
		let st;
		try { st = fs.statSync(p); } catch { return; }
		if (st.isDirectory()) {
			if (/node_modules|\.next|[\\/]data$/.test(p)) return;
			for (const e of fs.readdirSync(p)) walk(path.join(p, e));
		} else if (st.mtimeMs > newest) newest = st.mtimeMs;
	};
	for (const p of ["app", "components", "lib", "src", "public", "proxy.ts", "next.config.ts", "package-lock.json", "tsconfig.json"]) walk(path.join(ROOT, p));
	return newest;
}

function buildIsCurrent() {
	try {
		return fs.statSync(path.join(ROOT, ".next", "BUILD_ID")).mtimeMs > newestSource();
	} catch {
		return false;
	}
}

/** Free commit head-room in GB below the 85% line (Windows commit charge; free RAM elsewhere). */
function headroomGb() {
	try {
		if (process.platform === "win32") {
			const out = execFileSync("powershell", ["-NoProfile", "-Command", "$o=Get-CimInstance Win32_OperatingSystem; \"$($o.TotalVirtualMemorySize) $($o.FreeVirtualMemory)\""], { encoding: "utf8" });
			const [total, free] = out.trim().split(/\s+/).map(Number);
			return (total * COMMIT_LIMIT - (total - free)) / 1048576;
		}
		return os.freemem() / 2 ** 30 - 1;
	} catch {
		return 0;
	}
}

let child = null;
function stopChild() {
	if (!child || child.exitCode !== null) return;
	if (process.platform === "win32") { try { execFileSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" }); } catch {} }
	else child.kill("SIGTERM");
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(sig, () => { stopChild(); process.exit(0); });
process.on("exit", stopChild);

function run(argv, opts = {}) {
	return spawn(process.execPath, [next, ...argv], { cwd: ROOT, stdio: "inherit", env: process.env, ...opts });
}

function openBrowser() {
	if (flag("--no-open")) return;
	say(`Opening ${url}`);
	if (process.platform === "win32") {
		// Edge has the natural English and Swedish voices for read-aloud; fall back to the default browser.
		const edge = spawn("cmd", ["/c", "start", "", "msedge", url], { stdio: "ignore", detached: true });
		edge.on("exit", (code) => { if (code) spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref(); });
		edge.unref();
	} else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
}

async function waitAndOpen() {
	const until = Date.now() + 300_000;
	while (Date.now() < until) {
		if (await answers(5000)) {
			// Warm the pages first so the first visit is not the cold load (GET only, failures ignored).
			await warmUp({ port, log: (m) => say(m) });
			openBrowser();
			return;
		}
		await new Promise((r) => setTimeout(r, 1500));
	}
	say(`The app did not answer on port ${port} within 5 minutes. See the messages above.`);
}

if (await answers()) {
	say(`Already running on port ${port}.`);
	openBrowser();
	process.exit(0);
}

let mode = flag("--dev") ? "dev" : "start";
if (mode === "start" && (flag("--build") || !buildIsCurrent())) {
	const room = headroomGb();
	if (room < BUILD_NEEDS_GB && !flag("--build")) {
		say(`The code changed since the last build, but only ${room.toFixed(1)} GB of memory is free (a build needs about ${BUILD_NEEDS_GB}). Starting in dev mode instead; the first pages take a few seconds each.`);
		mode = "dev";
	} else {
		say("Building the app (the code changed since the last build). This takes a few minutes, once.");
		const code = await new Promise((resolve) => { child = run(["build"]); child.on("exit", resolve); });
		child = null;
		if (code !== 0) { say(`The build failed (exit ${code}). Starting in dev mode instead.`); mode = "dev"; }
	}
}

if (mode === "dev") {
	// A dev cache left by a forced stop can trap an open tab in a reload loop; Next 16 keeps dev output in .next/dev.
	fs.rmSync(path.join(ROOT, ".next", "dev"), { recursive: true, force: true });
	child = run(["dev", "-p", String(port), "-H", "127.0.0.1"]);
} else {
	child = run(["start", "-p", String(port), "-H", "127.0.0.1"]);
}
child.on("exit", (code) => { say(`The app stopped (exit ${code}).`); process.exit(code ?? 0); });
void waitAndOpen();
