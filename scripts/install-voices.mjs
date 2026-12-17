#!/usr/bin/env node
/**
 * Installs the free local voices (install-voices.cmd runs this). Safe to run again: each step
 * is skipped when its result is already there.
 *
 *   1. A Python venv in data/voice/venv with piper-tts and faster-whisper (pinned, from PyPI).
 *   2. Piper voices for read aloud (from rhasspy/piper-voices on Hugging Face).
 *   3. A Whisper model for dictation (Systran's CTranslate2 conversion on Hugging Face).
 *   4. KBLab's Swedish Whisper (kb-whisper-small) for Swedish dictation.
 *
 * About 1.6 GB on disk with the defaults. Flags:
 *   --whisper small|base|tiny   (default small: much better Swedish than base; base is faster)
 *   --voices a,b                (Piper voice names; default en_US-lessac-medium,sv_SE-lisa-medium)
 *   --dir <path>                (default data/voice, or LH_VOICE_DIR)
 *   --no-swedish-whisper        (skip step 4; Swedish is then heard by the general model)
 * Nothing here reads or needs a key.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const DIR = path.resolve(opt("--dir", process.env.LH_VOICE_DIR ?? path.join(ROOT, "data", "voice")));
const WHISPER = opt("--whisper", "small");
const VOICES = opt("--voices", "en_US-lessac-medium,sv_SE-lisa-medium").split(",").map((s) => s.trim()).filter(Boolean);
const PINS = ["piper-tts==1.8.0", "faster-whisper==1.2.1"];
const win = process.platform === "win32";
const PY = path.join(DIR, "venv", win ? "Scripts" : "bin", win ? "python.exe" : "python");

const say = (s) => console.log(`[voices] ${s}`);
const run = (cmd, argv) => {
	const r = spawnSync(cmd, argv, { stdio: "inherit", windowsHide: true });
	if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${argv.slice(0, 3).join(" ")} failed (exit ${r.status})`);
};

function systemPython() {
	for (const [cmd, pre] of win ? [["py", ["-3"]], ["python", []]] : [["python3", []], ["python", []]]) {
		try {
			const v = execFileSync(cmd, [...pre, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"], { encoding: "utf8" }).trim();
			const [maj, min] = v.split(".").map(Number);
			if (maj === 3 && min >= 9 && min <= 13) return [cmd, pre, v];
		} catch {}
	}
	throw new Error("Python 3.9 to 3.13 is needed (python.org). None was found.");
}

function diskFreeGb(p) {
	try { const s = fs.statfsSync(p); return (s.bavail * s.bsize) / 2 ** 30; } catch { return Infinity; }
}

fs.mkdirSync(DIR, { recursive: true });
if (diskFreeGb(DIR) < 2) throw new Error(`Less than 2 GB free on the disk of ${DIR}.`);

// 1. venv and packages
if (!fs.existsSync(PY)) {
	const [cmd, pre, v] = systemPython();
	say(`Creating a Python ${v} environment in ${path.join(DIR, "venv")}`);
	run(cmd, [...pre, "-m", "venv", path.join(DIR, "venv")]);
}
const have = spawnSync(PY, ["-c", "import piper, faster_whisper"], { windowsHide: true }).status === 0;
if (!have) {
	say(`Installing ${PINS.join(", ")} (about 350 MB)`);
	run(PY, ["-m", "pip", "install", "--disable-pip-version-check", "-q", ...PINS]);
}

// 2. Piper voices
const piperDir = path.join(DIR, "models", "piper");
fs.mkdirSync(piperDir, { recursive: true });
const missing = VOICES.filter((v) => !fs.existsSync(path.join(piperDir, `${v}.onnx`)) || !fs.existsSync(path.join(piperDir, `${v}.onnx.json`)));
if (missing.length) {
	say(`Downloading Piper voices: ${missing.join(", ")}`);
	run(PY, ["-m", "piper.download_voices", "--download-dir", piperDir, ...missing]);
}

// 3. Whisper
const wdir = path.join(DIR, "models", "whisper", WHISPER);
if (!fs.existsSync(path.join(wdir, "model.bin"))) {
	say(`Downloading Whisper ${WHISPER} for dictation`);
	run(PY, ["-c", `from huggingface_hub import snapshot_download; snapshot_download("Systran/faster-whisper-${WHISPER}", local_dir=${JSON.stringify(wdir)})`]);
}

// 4. Swedish Whisper (KBLab kb-whisper-small, Apache-2.0): far fewer errors on Swedish speech. Only the
// CTranslate2 weights faster-whisper reads (the repo also holds ONNX and GGML copies, several GB).
const kbdir = path.join(DIR, "models", "whisper", "kb-small");
if (!flag("--no-swedish-whisper") && !fs.existsSync(path.join(kbdir, "model.bin"))) {
	say("Downloading KBLab's Swedish Whisper (kb-whisper-small, 480 MB) for Swedish dictation");
	run(PY, ["-c", `from huggingface_hub import snapshot_download; snapshot_download("KBLab/kb-whisper-small", local_dir=${JSON.stringify(kbdir)}, allow_patterns=["model.bin", "config.json", "tokenizer.json", "vocabulary.json", "preprocessor_config.json", "README.md"])`]);
}

// Check: one short sentence each way.
const check = spawnSync(PY, ["-c", [
	"import io, wave, sys",
	"from piper import PiperVoice",
	`v = PiperVoice.load(${JSON.stringify(path.join(piperDir, `${VOICES[0]}.onnx`))})`,
	"b = io.BytesIO()",
	"w = wave.open(b, 'wb'); v.synthesize_wav('Ready.', w); w.close()",
	"print('piper ok', len(b.getvalue()), 'bytes')",
].join("\n")], { encoding: "utf8", windowsHide: true });
say(check.status === 0 ? check.stdout.trim() : `Piper check failed: ${check.stderr.trim().split("\n").slice(-2).join(" ")}`);
say(`Done. Local voices live in ${DIR}. Restart the study app if it is running.`);
