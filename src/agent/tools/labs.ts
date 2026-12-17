import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { PATHS } from "../../../config.ts";

/**
 * Labs: small Python scripts the learner runs from the lesson. Same rule as
 * demos: nothing reaches them untested. The script is run once when it is
 * written, and the learner runs it again with the card's Run button. Files
 * live in data/labs/<chatId>/, every process is hidden and time-limited.
 */
const LABS = path.join(PATHS.data, "labs");
const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 8_000;
const NAME = /^[a-z0-9_-]{1,60}$/;
const ID = /^[A-Za-z0-9_-]+$/;

/** A lab teaches; it must not reach out of its own folder. Not a sandbox: a guard against mistakes. */
const FORBIDDEN: [RegExp, string][] = [
	[/\b(subprocess|socket|requests|urllib|http\.client|ftplib|smtplib|shutil|ctypes|multiprocessing)\b/, "running programs, networking or moving files"],
	[/\bos\.(system|popen|remove|unlink|rmdir|removedirs|rename|replace|exec\w*|spawn\w*|startfile|kill)\b/, "running programs or deleting files"],
	[/\b(pip|conda)\s+install\b/, "installing anything"],
	[/\b(credentials|\.modal\.toml|auth\.json|\.env)\b/i, "reading credentials"],
	[/\b(imitate|modal_train|bot\.rl|gate_engine|GeneralsOnline)\b/, "touching training or the game"],
	[/\.(fit|train)\(\s*\)|\boptimizer\.step\(/, "a training loop on a real model is not a lab"],
];

export function labProblem(code: string): string | null {
	if (/[^\x00-\x7F]/.test(code)) return "The script must be ASCII only: write formulas in plain words or escapes.";
	for (const [re, why] of FORBIDDEN) if (re.test(code)) return `Refused: labs may not do this (${why}).`;
	return null;
}

function pythonProgram(): string {
	return process.env.LH_PYTHON || "python";
}

let libs: string | null = null;
/** Which of the usual libraries the lab's Python has, for whoever designs a lab. */
export function pythonLibs(): string {
	if (libs !== null) return libs;
	const script = "import importlib.util as u;print(','.join(m for m in ['numpy','scipy','matplotlib','pandas','sympy','torch'] if u.find_spec(m)))";
	const r = spawnSync(pythonProgram(), ["-I", "-c", script], { windowsHide: true, timeout: 15_000, encoding: "utf8" });
	libs = r.status === 0 ? r.stdout.trim() || "only the standard library" : "unavailable (Python did not start)";
	return libs;
}

export function labFile(chatId: string, name: string): string | null {
	if (!ID.test(chatId) || !NAME.test(name)) return null;
	return path.join(LABS, chatId, `${name}.py`);
}

export interface LabRun {
	ok: boolean;
	output: string;
	images: { name: string; dataUrl: string }[];
}

export function runLab(file: string): Promise<LabRun> {
	return new Promise((resolve) => {
		const dir = path.dirname(file);
		const started = Date.now();
		const child = spawn(pythonProgram(), [path.basename(file)], {
			cwd: dir,
			windowsHide: true,
			timeout: TIMEOUT_MS,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, MPLBACKEND: "Agg", PYTHONIOENCODING: "utf-8" },
		});
		let output = "";
		const collect = (b: Buffer) => { if (output.length < MAX_OUTPUT) output += b.toString("utf8"); };
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const finish = (ok: boolean, note = "") => {
			const images = fs.readdirSync(dir)
				.filter((f) => f.endsWith(".png") && fs.statSync(path.join(dir, f)).mtimeMs >= started - 1000)
				.slice(0, 6)
				.map((f) => ({ name: f, dataUrl: `data:image/png;base64,${fs.readFileSync(path.join(dir, f)).toString("base64")}` }));
			const shown = output.split(dir + path.sep).join("").slice(0, MAX_OUTPUT);
			resolve({ ok, output: (shown + note).trim(), images });
		};
		child.on("error", (err) => finish(false, `\nPython did not start: ${err.message}`));
		child.on("close", (code, signal) => finish(code === 0, signal ? `\nStopped after ${TIMEOUT_MS / 1000} seconds.` : ""));
	});
}

const labInput = Type.Object({
	name: Type.String({ description: "Short file name without extension: lowercase letters, digits, - or _." }),
	code: Type.String({ description: "The complete Python script, ASCII only. It prints its results and saves any figure with plt.savefig('name.png'), never plt.show(). It must finish in a few seconds." }),
});

export function labTools(ctx: { chatId: string }): Record<string, AgentTool<any>> {
	return {
		lab_write: {
			name: "lab_write",
			label: "lab_write",
			description: `Write a Python script the learner runs from a card in the lesson with a Run button. It is run once now to prove it works, and you get its output. Its Python has: ${pythonLibs()}. Nothing can be installed. If it fails, fix it and call this again.`,
			parameters: labInput,
			execute: serverExecute("lab_write", labInput, async ({ name, code }): Promise<string> => {
				const file = labFile(ctx.chatId, name);
				if (!file) return "Refused: the name must be lowercase letters, digits, - or _.";
				const problem = labProblem(code);
				if (problem) return problem;
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, code);
				const run = await runLab(file);
				if (!run.ok) return `FAILED, so it was not given to the learner. Fix it and call lab_write again.\n${run.output}`;
				return `VERIFIED. The learner now sees a card with a Run button and can send you the result. They have not seen this output, so do not reveal it before they predict and run it:\n${run.output}${run.images.length ? `\nFigures saved: ${run.images.map((i) => i.name).join(", ")}` : ""}`;
			}),
		},
	};
}
