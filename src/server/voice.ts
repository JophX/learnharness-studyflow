/**
 * Local voices: Piper (read aloud) and faster-whisper (dictation), free and offline.
 *
 * They live outside the learner data on purpose (models are not learner data, and a test
 * data folder must not need its own 1 GB copy): `<repo>/data/voice`, or LH_VOICE_DIR.
 *   venv/                  Python with piper-tts and faster-whisper (scripts/install-voices.mjs)
 *   models/piper/*.onnx    one voice per language (+ .onnx.json)
 *   models/whisper/<size>/ a CTranslate2 Whisper model (small, base or tiny)
 *   models/whisper/kb-small/ KBLab's Swedish Whisper, used for what is heard as Swedish (optional)
 *
 * The Python side (scripts/voice_server.py) starts on first use, listens on 127.0.0.1, and
 * exits when this process is gone or after 15 idle minutes.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

export const VOICE_DIR = process.env.LH_VOICE_DIR ? path.resolve(process.env.LH_VOICE_DIR) : path.join(PATHS.root, "data", "voice");
const PY = process.platform === "win32" ? path.join(VOICE_DIR, "venv", "Scripts", "python.exe") : path.join(VOICE_DIR, "venv", "bin", "python");
const SERVER = path.join(PATHS.root, "scripts", "voice_server.py");

export interface LocalVoiceStatus {
	installed: boolean;
	/** Languages with a Piper voice, e.g. ["en", "sv"], and the voice file names. */
	tts: { lang: string; voice: string }[];
	/** The Whisper model size on disk, or null. */
	stt: string | null;
	/** How to install, when not installed. */
	hint?: string;
}

export function localVoiceStatus(): LocalVoiceStatus {
	const tts: { lang: string; voice: string }[] = [];
	const piper = path.join(VOICE_DIR, "models", "piper");
	if (fs.existsSync(piper)) {
		const seen = new Set<string>();
		for (const f of fs.readdirSync(piper).sort()) {
			if (!f.endsWith(".onnx") || !fs.existsSync(path.join(piper, `${f}.json`))) continue;
			const lang = f.split("_")[0]!.toLowerCase();
			if (seen.has(lang)) continue;
			seen.add(lang);
			tts.push({ lang, voice: f.replace(/\.onnx$/, "") });
		}
	}
	const wdir = path.join(VOICE_DIR, "models", "whisper");
	const stt = ["small", "base", "tiny"].find((s) => fs.existsSync(path.join(wdir, s, "model.bin"))) ?? null;
	const installed = fs.existsSync(PY) && (tts.length > 0 || stt !== null);
	return { installed, tts, stt, ...(installed ? {} : { hint: "Run install-voices.cmd in the app folder (about 1 GB, once)." }) };
}

let child: ChildProcess | null = null;
let ready: Promise<number> | null = null;

/**
 * The voice process's environment: the app's, minus anything that looks like a credential (it needs
 * none, so it never holds one), plus the Hugging Face offline switches, so the models are only ever
 * read from data/voice and nothing is fetched. Exported for the test.
 */
export function voiceEnv(source: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
	const env: Record<string, string | undefined> = {};
	for (const [k, v] of Object.entries(source)) if (!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(k)) env[k] = v;
	return { ...env, HF_HUB_OFFLINE: "1", HF_DATASETS_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1", PYTHONIOENCODING: "utf-8" };
}

/** The port of the running voice server, starting it when needed. */
function server(): Promise<number> {
	if (ready && child && child.exitCode === null) return ready;
	if (!fs.existsSync(PY)) return Promise.reject(new Error("Local voices are not installed. Run install-voices.cmd."));
	ready = new Promise<number>((resolve, reject) => {
		const p = spawn(PY, ["-u", SERVER, "--dir", VOICE_DIR, "--parent", String(process.pid)], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: voiceEnv() as NodeJS.ProcessEnv });
		child = p;
		let out = "";
		let err = "";
		const timer = setTimeout(() => reject(new Error("The voice server did not start within 30 s.")), 30_000);
		p.stdout!.on("data", (d: Buffer) => {
			out += d.toString();
			const m = out.match(/PORT (\d+)/);
			if (m) { clearTimeout(timer); resolve(Number(m[1])); }
		});
		p.stderr!.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
		p.on("exit", (code) => {
			clearTimeout(timer);
			if (child === p) { child = null; ready = null; }
			reject(new Error(`The voice server stopped (exit ${code}). ${err.trim().split("\n").slice(-3).join(" ")}`));
		});
	});
	ready.catch(() => { ready = null; });
	return ready;
}

/** On Windows the venv's python.exe is a launcher that starts the real interpreter as its child: kill the tree. */
function killTree(p: ChildProcess | null): void {
	if (!p || p.exitCode !== null || !p.pid) return;
	try {
		if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(p.pid)], { stdio: "ignore", windowsHide: true });
		else p.kill();
	} catch {}
}

// Never leave the voice server behind (it also watches this process and exits by itself).
for (const ev of ["exit", "SIGINT", "SIGTERM"] as const) process.once(ev, () => killTree(child));

async function call(pathname: string, init: RequestInit, timeoutMs: number): Promise<Response> {
	const port = await server();
	return fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/** One piece of text as WAV audio, in the language's Piper voice. */
/**
 * Spoken audio, kept for a while: Listen says "Explain", "in your own words." and "Grade it." on every card,
 * and fetches the answer during the pause so it plays the moment the pause ends. The newest 32 MB stay
 * (about 12 minutes of speech); the same text, language and speed is the same audio.
 */
const spokenCache = new Map<string, Uint8Array>();
let spokenBytes = 0;
const SPOKEN_MAX_BYTES = 32 * 1024 * 1024;
const inFlight = new Map<string, Promise<Uint8Array>>();

export async function localSpeak(text: string, lang: string, rate = 1): Promise<Uint8Array> {
	const key = `${lang}|${rate}|${text}`;
	const hit = spokenCache.get(key);
	if (hit) {
		spokenCache.delete(key);
		spokenCache.set(key, hit); // most recently used last
		return hit;
	}
	// The same text asked twice at once (a prefetch, then the play) is synthesised once.
	const pending = inFlight.get(key);
	if (pending) return pending;
	const job = (async () => {
		const res = await call("/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, lang, rate }) }, 60_000);
		if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `voice server ${res.status}`);
		const wav = new Uint8Array(await res.arrayBuffer());
		spokenCache.set(key, wav);
		spokenBytes += wav.byteLength;
		for (const [k, v] of spokenCache) {
			if (spokenBytes <= SPOKEN_MAX_BYTES) break;
			spokenCache.delete(k);
			spokenBytes -= v.byteLength;
		}
		return wav;
	})();
	inFlight.set(key, job);
	try {
		return await job;
	} finally {
		inFlight.delete(key);
	}
}

/** Speech to text: any audio the browser records (webm/opus, wav, ogg). */
/** `lang` "auto" detects the language, choosing only among `allow` (e.g. ["sv", "en"]) when given.
 *  `vocabulary`: per language, the course terms to expect (the initial prompt, see dictation-vocabulary.ts). */
export async function localTranscribe(audio: Uint8Array, lang: string, allow: readonly string[] = [], vocabulary: Partial<Record<string, readonly string[]>> = {}): Promise<{ text: string; lang: string; seconds: number; audio_seconds: number }> {
	const vocab = Object.keys(vocabulary).length ? `&vocab=${encodeURIComponent(JSON.stringify(vocabulary))}` : "";
	const res = await call(`/stt?lang=${encodeURIComponent(lang || "auto")}&allow=${encodeURIComponent(allow.join(","))}${vocab}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: audio as unknown as BodyInit }, 180_000);
	const body = (await res.json().catch(() => ({}))) as { text?: string; lang?: string; seconds?: number; audio_seconds?: number; error?: string };
	if (!res.ok) throw new Error(body.error ?? `voice server ${res.status}`);
	return { text: body.text ?? "", lang: body.lang ?? lang, seconds: body.seconds ?? 0, audio_seconds: body.audio_seconds ?? 0 };
}

/** For tests and shutdown. */
export function stopLocalVoices(): void {
	killTree(child);
	child = null;
	ready = null;
}

/** The running voice server's own report, including its network self-test ("offline": true). */
export async function localVoiceHealth(): Promise<{ ok: boolean; voices: string[]; whisper: string | null; whisper_sv?: string | null; offline?: boolean }> {
	const res = await call("/health", {}, 30_000);
	return (await res.json()) as { ok: boolean; voices: string[]; whisper: string | null; whisper_sv?: string | null; offline?: boolean };
}
