/**
 * The claims check's fast path (11 Nov 2026). Measured on this PC, a judge call through the normal subagent route took
 * 4.2-6.0 s (the Claude CLI's start-up ~2.5 s, MCP bridge and temp files, then the call), so every verdict missed the
 * 3 s wait. The CLI starts a lot faster than it answers, and the draft is only known when the tutor's message ends, so
 * this keeps ONE idle CLI process ready: pi/ui-stream.ts calls warm() when an assistant message STARTS (the tutor is
 * still writing it), the CLI starts up meanwhile, and at the message's end the judge only writes the prompt and waits for
 * the answer (~1.2-1.8 s). A process answers exactly one prompt (no context carries over between messages) and is then
 * ended; an unused one ends itself after IDLE_MS. No retry: a failed process is a failed verdict (draft delivered as is).
 * Claude CLI engines only; any other engine keeps the subagent route (server/claims-check.ts).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { externalCliEnv } from "../core/auth-env.ts";
import { getClaudeBinary } from "../agent/claude-code/binary.ts";
import { toEffort } from "../agent/claude-code/stream.ts";
import type { PiEngine } from "../agent/models.ts";
import { acquireLlmProc, llmProcLimit } from "../agent/llm-proc-gate.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";

export const IDLE_MS = 45_000;

/** What spawns the CLI; injectable for tests. */
export type SpawnClaude = (args: string[]) => ChildProcessWithoutNullStreams | null;

const defaultSpawn: SpawnClaude = (args) => {
	const binary = getClaudeBinary();
	if (!binary) return null;
	return spawn(binary, args, { windowsHide: true, cwd: tmpdir(), env: externalCliEnv(), stdio: "pipe" });
};

const live = new Set<ChildProcessWithoutNullStreams>();
process.once("exit", () => { for (const c of live) { try { c.kill(); } catch { /* gone */ } } });

function end(child: ChildProcessWithoutNullStreams): void {
	live.delete(child);
	if (process.platform === "win32" && typeof child.pid === "number") {
		try { spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {}).unref(); } catch { /* kill() below */ }
	}
	try { child.kill(); } catch { /* gone */ }
}

export function claudeArgs(model: string, effort: string, system: string): string[] {
	return [
		"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--model", model, "--effort", effort, "--system-prompt", system,
		"--tools", "", "--no-session-persistence", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
		"--setting-sources", "user", "--disable-slash-commands",
		"--settings", JSON.stringify({ disableAllHooks: true, outputStyle: "default", env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }),
	];
}

interface Warm { child: ChildProcessWithoutNullStreams; idle: ReturnType<typeof setTimeout>; dead: boolean }

export interface WarmJudge {
	/** Start the idle CLI now (no-op while one is ready). Never throws. */
	warm(): void;
	/** One prompt in, the answer out; rejects on any failure or when `signal` aborts. Uses the warm process, else starts one. */
	judge(system: string, prompt: string, signal: AbortSignal): Promise<string>;
	/** Ends the idle process, if any. */
	close(): void;
}

/** A warm judge for a Claude CLI engine; undefined for any other engine (or no CLI found: the caller falls back). */
export function createWarmJudge(engine: PiEngine, system: string, spawnClaude: SpawnClaude = defaultSpawn): WarmJudge | undefined {
	if (engine.model.provider !== CLAUDE_CODE_PROVIDER) return undefined;
	const args = claudeArgs(engine.model.id, toEffort(engine.level === "off" ? undefined : engine.level), system);
	let ready: Warm | undefined;

	const start = (): Warm | undefined => {
		const child = spawnClaude(args);
		if (!child) return undefined;
		live.add(child);
		const w: Warm = { child, dead: false, idle: setTimeout(() => { w.dead = true; end(child); if (ready === w) ready = undefined; }, IDLE_MS) };
		w.idle.unref?.();
		child.on("error", () => { w.dead = true; });
		child.on("exit", () => { w.dead = true; live.delete(child); clearTimeout(w.idle); });
		child.stdin.on("error", () => { w.dead = true; });
		child.stderr.on("data", () => {});
		return w;
	};

	return {
		// Under the background process cap (LH_MAX_BG_LLM_PROCS) no idle process is kept: it would hold a permit while doing nothing.
		warm() { if (llmProcLimit() > 0) return; try { if (!ready || ready.dead) ready = start(); } catch { ready = undefined; } },
		close() { if (ready) { clearTimeout(ready.idle); end(ready.child); ready = undefined; } },
		async judge(_system, prompt, signal) {
			// Capped: this judge's process holds one permit for its life (released on its end, once).
			if (llmProcLimit() > 0) {
				const release = await acquireLlmProc(signal, undefined, true);
				try { return await run(prompt, signal, release); } finally { release(); }
			}
			return run(prompt, signal);
		},
	};

	function run(prompt: string, signal: AbortSignal, release?: () => void): Promise<string> {
		{
			return new Promise<string>((resolve, reject) => {
				if (signal.aborted) { reject(new Error("aborted")); return; }
				let w = ready && !ready.dead ? ready : undefined;
				ready = undefined;
				try { w ??= start(); if (release && w) { w.child.once("exit", release); w.child.once("error", release); } } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); return; }
				if (!w) { reject(new Error("claude CLI not found")); return; }
				const { child } = w;
				clearTimeout(w.idle);
				let done = false;
				let buf = "";
				const finish = (f: () => void) => { if (done) return; done = true; signal.removeEventListener("abort", onAbort); end(child); f(); };
				const onAbort = () => finish(() => reject(new Error("aborted")));
				signal.addEventListener("abort", onAbort, { once: true });
				child.on("exit", () => finish(() => reject(new Error("claude CLI ended without an answer"))));
				child.on("error", (e) => finish(() => reject(e)));
				child.stdout.on("data", (d: Buffer) => {
					buf += d.toString("utf8");
					let i: number;
					while ((i = buf.indexOf("\n")) >= 0) {
						const line = buf.slice(0, i);
						buf = buf.slice(i + 1);
						let o: { type?: string; is_error?: boolean; result?: unknown } | undefined;
						try { o = JSON.parse(line); } catch { continue; }
						if (o?.type !== "result") continue;
						if (o.is_error || typeof o.result !== "string") finish(() => reject(new Error(`claude CLI error: ${String(o?.result ?? "no result").slice(0, 200)}`)));
						else { const text = o.result; finish(() => resolve(text)); }
					}
				});
				try { child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: prompt }] } })}\n`); } catch (e) { finish(() => reject(e instanceof Error ? e : new Error(String(e)))); }
			});
		}
	}
}
