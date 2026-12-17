/** The sandbox the harness works against: its state file, and the Haiku engine from ITS settings (its ledger, never the real data). */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { PiEngine } from "../../src/agent/models.ts";
import type { SandboxState } from "./driver.ts";

export const sandboxRoot = () => path.resolve(process.env.LH_SANDBOX_ROOT || path.join(os.tmpdir(), "lh-sandbox"));

export function readSandbox(): SandboxState | null {
	try { return JSON.parse(fs.readFileSync(path.join(sandboxRoot(), "state.json"), "utf8")) as SandboxState; } catch { return null; }
}

/** Must run before anything under src/ is imported: PATHS.data is fixed at import. Refuses the real data folder. */
export function useSandboxData(state: SandboxState): void {
	const real = path.resolve(import.meta.dirname, "..", "..", "data");
	if (path.resolve(state.dataDir) === real) throw new Error("the sandbox points at the real data folder; refusing");
	process.env.LH_DATA_DIR = state.dataDir;
}

/** The sandbox's cheap-extractor engine (Haiku, effort low by the sandbox's settings); undefined when none is set up. */
export async function sandboxEngine(): Promise<PiEngine | undefined> {
	return (await import("../../src/server/chat-handler.ts")).resolveEngine("extractor");
}
