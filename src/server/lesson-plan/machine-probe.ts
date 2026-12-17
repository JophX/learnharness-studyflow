/**
 * The one-time, read-only machine probe (docs/LESSON_ARCHITECTURE.md 5.7): which tools the learner's PC has, so a runbook
 * never sends them to a command they cannot run. Only `where <tool>` and `<tool> --version` run, through an allow-list,
 * with no shell; nothing is installed, nothing of the learner's is written, and the result lands in
 * data/learner/machine.json only. The probe runs once; later calls read the file.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";

export interface MachineProfile {
	probedAt: string;
	os: string;
	cpus: number;
	/** Tool -> its path and the first line of `--version`, or null when `where` finds nothing. */
	tools: Record<string, { path: string; version?: string } | null>;
	wsl: boolean | null;
}

/** The only programs the probe may start. Each is asked `where` first and `--version` only when found. */
export const PROBE_TOOLS = ["g++", "clang++", "cl", "make", "cmake", "git", "python", "node", "ros2"] as const;
/** `cl` prints its banner on stderr and has no --version; it is only located. */
const NO_VERSION_FLAG = new Set(["cl"]);

export type Run = (file: string, args: string[]) => Promise<{ ok: boolean; out: string }>;

const realRun: Run = (file, args) => new Promise((resolve) => {
	execFile(file, args, { cwd: os.tmpdir(), windowsHide: true, timeout: 8000, encoding: "buffer", maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
		const text = (b: Buffer) => (b.length > 1 && b[1] === 0 ? b.toString("utf16le") : b.toString("utf8"));
		resolve({ ok: !err, out: `${text(stdout)}${text(stderr)}`.replace(/\0/g, "").trim() });
	});
});

const file = () => path.join(PATHS.data, "learner", "machine.json");

export function readMachine(): MachineProfile | null {
	try { return JSON.parse(fs.readFileSync(file(), "utf8")) as MachineProfile; } catch { return null; }
}

/** The read-only probe. `run` is the test seam. */
export async function probeMachine(run: Run = realRun): Promise<MachineProfile> {
	const locator = process.platform === "win32" ? "where" : "which";
	const tools: MachineProfile["tools"] = {};
	for (const tool of PROBE_TOOLS) {
		const found = await run(locator, [tool]);
		const first = found.ok ? found.out.split(/\r?\n/)[0]?.trim() : "";
		if (!first) { tools[tool] = null; continue; }
		if (NO_VERSION_FLAG.has(tool)) { tools[tool] = { path: first }; continue; }
		const v = await run(first, ["--version"]);
		const line = v.ok ? v.out.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 120) : undefined;
		tools[tool] = { path: first, ...(line ? { version: line } : {}) };
	}
	const wsl = process.platform === "win32" ? (await run("wsl", ["--status"])).ok : null;
	return { probedAt: new Date().toISOString(), os: `${os.type()} ${os.release()} ${os.arch()}`, cpus: os.cpus().length, tools, wsl };
}

/** The saved profile, probing once when there is none. A failed probe saves nothing, so the next call tries again. */
export async function ensureMachine(run: Run = realRun): Promise<MachineProfile> {
	const saved = readMachine();
	if (saved) return saved;
	const profile = await probeMachine(run);
	fs.mkdirSync(path.dirname(file()), { recursive: true });
	fs.writeFileSync(file(), JSON.stringify(profile, null, 1) + "\n");
	return profile;
}

/** True when the profile meets a `where.needs` such as "make", "g++", "ros2" or "a C++ compiler". */
export function machineHas(profile: MachineProfile | null, need: string): boolean {
	if (!profile) return false;
	const n = need.toLowerCase();
	const has = (t: string) => profile.tools[t] != null;
	if (/\bros\b|ros ?2/.test(n)) return has("ros2") || profile.wsl === true;
	if (/compiler|c\+\+|g\+\+|clang|gcc/.test(n)) return has("g++") || has("clang++") || has("cl");
	const hit = PROBE_TOOLS.find((t) => n.split(/[^a-z0-9+]+/).includes(t));
	return hit ? has(hit) : false;
}

/** What goes into the runbook's input key: the set of tools present, not paths or versions. */
export const machineDigest = (profile: MachineProfile | null): string =>
	createHash("sha256").update(JSON.stringify(profile ? [profile.os.split(" ")[0], ...PROBE_TOOLS.filter((t) => profile.tools[t]), profile.wsl ? "wsl" : ""] : "unprobed")).digest("hex").slice(0, 16);
