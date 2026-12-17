import { spawn } from "node:child_process";
import { getClaudeBinary } from "./binary.ts";
import { inspectClaudeInstallation, readClaudeVersion, type ReadClaudeVersion } from "./installation.ts";
import type { RunClaude } from "./stream.ts";
import { gatedSpawn, llmProcLimit, markHolding, mustGateNow } from "../llm-proc-gate.ts";

export class ClaudeLaunchError extends Error {}

/** Injectable seams keep all verification offline; production uses the installed CLI. */
export function createClaudeLauncher({
	findBinary = getClaudeBinary,
	readVersion = readClaudeVersion,
	spawnProcess = spawn,
	retryDelayMs = 1_000,
}: {
	retryDelayMs?: number;
	findBinary?: () => string | null;
	readVersion?: ReadClaudeVersion;
	spawnProcess?: typeof spawn;
} = {}): RunClaude {
	/** Binaries whose version already passed: a slow PC must not fail every later turn on a repeat check. */
	const passed = new Set<string>();
	return async (args, options) => {
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		const binary = findBinary();
		if (!binary) return null;
		if (!passed.has(binary)) {
		// One retry: under memory pressure `claude --version` can time out once and work the next time.
		let status = await inspectClaudeInstallation(() => binary, readVersion);
		if (status.state === "version-unchecked") {
			await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
			if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
			status = await inspectClaudeInstallation(() => binary, readVersion);
		}
		if (status.state === "update-required") {
			throw new ClaudeLaunchError(`Claude Code ${status.version} requires an update. LearnHarness requires at least ${status.minimumVersion}; update Claude Code outside LearnHarness.`);
		}
		if (status.state !== "meets-minimum") {
			throw new ClaudeLaunchError("Claude Code did not answer in time (the PC may be short of memory). Your message is kept: send it again in a moment. If it keeps happening, check that `claude --version` works outside LearnHarness.");
		}
		passed.add(binary);
		}
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		const start = () => spawnProcess(binary, args, { windowsHide: true, cwd: options.cwd, env: options.env, stdio: "pipe" });
		// A background run's process holds a permit of the cap for its whole life (off unless LH_MAX_BG_LLM_PROCS is set). The foreground stream never does.
		if (!mustGateNow() || llmProcLimit() <= 0) return start();
		const child = await gatedSpawn(options.signal, start);
		markHolding();
		return child;
	};
}
