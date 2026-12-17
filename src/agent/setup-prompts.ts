/**
 * Loader for the course-setup prompts (src/agent/prompts/setup/*.md).
 * Anchored on PATHS.root like prompt-segments.ts: import.meta.dirname is
 * undefined in the Turbopack server bundle (live bug 6 Nov), so never derive
 * a source path from the module location. A missing file fails loudly.
 */
import fs from "node:fs";
import path from "node:path";
/** Prompt files may be checked out with CRLF (core.autocrlf on Windows); the composed prompt, its budgets and its regex checks all assume LF. */
const readText = (file: string): string => fs.readFileSync(file, "utf-8").replace(/\r\n/g, "\n");
import { PATHS } from "../../config.ts";
import { readPromptOverride } from "./prompt-segments.ts";

export const SETUP_PROMPTS_DIR = path.join(PATHS.root, "src", "agent", "prompts", "setup");

/** Where the switches come from (settings agent.prompts). The agent layer never imports the store, so the server registers a reader at boot. */
let switchSource: () => Record<string, boolean> = () => ({});
export function setSetupSwitchSource(fn: () => Record<string, boolean>): void {
	switchSource = fn;
}

/** The prompt text: the user's override (PROMPTS_OVERRIDE_DIR/setup/<name>) when its settings switch is on and the file exists, else the source file. */
export function setupPrompt(name: string, switches?: Record<string, boolean>): string {
	const seg = `setup/${name}`;
	let on = false;
	try { on = (switches ?? switchSource())[seg] === true; } catch { /* settings unreadable: source */ }
	if (on) {
		const o = readPromptOverride(seg);
		if (o !== null && o.trim()) return o.trim();
	}
	const file = path.join(SETUP_PROMPTS_DIR, name);
	try {
		return readText(file).trim();
	} catch (e) {
		throw new Error(`Setup prompt file missing or unreadable: ${file} (${e instanceof Error ? e.message : String(e)})`);
	}
}
