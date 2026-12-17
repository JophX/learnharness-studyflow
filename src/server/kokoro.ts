/**
 * Kokoro-82M read-aloud on the server: one lazily loaded model, unloaded after 2 minutes without a request.
 * Runs on the GPU (CUDA, in the Python runner of data/voice/venv-gpu, ~0.5 s per sentence, 140 MB of RAM), falling back
 * to the CPU (native onnxruntime-node, 4 threads, ~2 s per sentence, 0.8 GB of RAM) when that is missing or fails.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { KOKORO_VOICES, KOKORO_VOICE } from "../../lib/kokoro-route";
import { VOICE_DIR } from "./voice";

export const KOKORO_IDLE_MS = 2 * 60_000;
export const KOKORO_THREADS = 4;
const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";

/** Windows commit charge (the training job shares this PC): used share of total, and the total in bytes. */
export type CommitProbe = () => Promise<{ usedPct: number; totalBytes: number } | null>;
export const LOAD_LIMIT_PCT = 74; // do not load if the model would push the commit charge past this (below the unload line, so a load is never undone at once)
export const UNLOAD_ABOVE_PCT = 78; // give the RAM back early above this (RL training's own guard trips at ~79%)
/** A pressure unload waits until the voice has been silent this long: sentences of one reply arrive seconds apart and must not lose the model between them. */
export const PRESSURE_GRACE_MS = 15_000;
export const MODEL_COMMIT_BYTES = 0.9 * 1024 ** 3;
/** The CUDA runner holds the model in video memory: about 140 MB of RAM (the Python process), not the CPU engine's 0.9 GB. */
export const GPU_COMMIT_BYTES = 0.3 * 1024 ** 3;
/** What loading the model will commit, by the first device that will be tried: a memory-heavy training job must not keep the GPU voice out. */
export const loadCommitBytes = (order: KokoroDevice[] = deviceOrder()): number => (order[0] === "cuda" ? GPU_COMMIT_BYTES : MODEL_COMMIT_BYTES);

export class KokoroBusyError extends Error {
	constructor() {
		super("Not enough free memory to load Kokoro right now");
	}
}

/** Cheap cached probe (one PowerShell call per 15 s); null where it cannot be read (then loading is allowed). */
export function windowsCommitProbe(ttlMs = 15_000): CommitProbe {
	let at = 0;
	let last: Awaited<ReturnType<CommitProbe>> = null;
	return async () => {
		if (process.platform !== "win32") return null;
		if (Date.now() - at < ttlMs) return last;
		at = Date.now();
		try {
			const { execFile } = await import("node:child_process");
			const out = await new Promise<string>((ok, fail) =>
				execFile("powershell", ["-NoProfile", "-Command", "$o=Get-CimInstance Win32_OperatingSystem; \"$($o.TotalVirtualMemorySize) $($o.FreeVirtualMemory)\""], { timeout: 10_000, windowsHide: true }, (e, so) => (e ? fail(e) : ok(so))),
			);
			const [totalKb, freeKb] = out.trim().split(/\s+/).map(Number);
			last = totalKb && Number.isFinite(freeKb) ? { usedPct: (100 * (totalKb - freeKb!)) / totalKb, totalBytes: totalKb * 1024 } : null;
		} catch {
			last = null;
		}
		return last;
	};
}

export type KokoroEngine = {
	generate(text: string, voice: string): Promise<Uint8Array>;
	dispose(): Promise<void> | void;
};
export type KokoroLoader = () => Promise<KokoroEngine>;

export type KokoroDevice = "cuda" | "dml" | "cpu";

const GPU_PY = path.join(VOICE_DIR, "venv-gpu", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
const GPU_SERVER = path.join(PATHS.root, "scripts", "kokoro_gpu_server.py");
export const KOKORO_VRAM_MB = 1024;

/**
 * Devices to try in order. The GPU is CUDA through the Python runner in data/voice/venv-gpu (scripts/kokoro_gpu_server.py):
 * onnxruntime-node has no CUDA build for Windows, and its DirectML recompiles for every new input length (no faster than the CPU).
 * Without that venv (or with KOKORO_DEVICE=cpu) the CPU runs it, 4 threads, about 0.5 s of work per second of audio.
 * KOKORO_DEVICE=cuda|dml|cpu forces a device first; the CPU is always the last resort.
 */
export function deviceOrder(env: string | undefined = process.env.KOKORO_DEVICE, gpuAvailable: boolean = fs.existsSync(GPU_PY)): KokoroDevice[] {
	if (env === "cpu") return ["cpu"];
	if (env === "dml") return ["dml", "cpu"];
	if (env === "cuda") return ["cuda", "cpu"];
	return gpuAvailable ? ["cuda", "cpu"] : ["cpu"];
}

/** Build an engine on the first device that loads AND produces audio; a GPU failure falls through to the CPU. */
export async function loadWithFallback(order: KokoroDevice[], build: (d: KokoroDevice) => Promise<KokoroEngine>, onFallback: (d: KokoroDevice, e: unknown) => void = () => {}): Promise<KokoroEngine> {
	let last: unknown;
	for (const d of order) {
		let eng: KokoroEngine | null = null;
		try {
			eng = await build(d);
			if (d !== "cpu") await eng.generate("Ready.", KOKORO_VOICE); // proves the provider really runs (and compiles the graph) before any learner request
			return eng;
		} catch (e) {
			last = e;
			onFallback(d, e);
			try { await eng?.dispose(); } catch {}
		}
	}
	throw last;
}

/** Wire format of kokoro_gpu_server.py: int32 N | int64[N] ids | float32[256] style | float32 speed. */
export function encodeRun(ids: BigInt64Array, style: Float32Array, speed: number): Uint8Array {
	const n = ids.length;
	const buf = new ArrayBuffer(4 + 8 * n + 4 * 256 + 4);
	const v = new DataView(buf);
	v.setInt32(0, n, true);
	for (let i = 0; i < n; i++) v.setBigInt64(4 + 8 * i, ids[i]!, true);
	for (let i = 0; i < 256; i++) v.setFloat32(4 + 8 * n + 4 * i, style[i]!, true);
	v.setFloat32(4 + 8 * n + 1024, speed, true);
	return new Uint8Array(buf);
}

/** Start the CUDA runner; resolves with its port once it has run the model on the GPU, rejects (and kills it) otherwise. */
async function startGpuServer(modelPath: string): Promise<{ port: number; kill: () => void }> {
	if (!fs.existsSync(GPU_PY)) throw new Error("GPU runner not installed (data/voice/venv-gpu)");
	const { spawn, spawnSync } = await import("node:child_process");
	const p = spawn(GPU_PY, ["-u", GPU_SERVER, "--model", modelPath, "--parent", String(process.pid), "--vram-mb", String(KOKORO_VRAM_MB)], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
	const kill = () => {
		if (p.exitCode !== null || !p.pid) return;
		try {
			if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(p.pid)], { stdio: "ignore", windowsHide: true });
			else p.kill();
		} catch {}
	};
	process.once("exit", kill);
	try {
		const port = await new Promise<number>((ok, fail) => {
			let out = "";
			let err = "";
			const timer = setTimeout(() => fail(new Error("GPU runner did not start within 90 s")), 90_000);
			p.stdout!.on("data", (d: Buffer) => {
				out += d.toString();
				const m = out.match(/PORT (\d+)/);
				if (m) { clearTimeout(timer); ok(Number(m[1])); }
			});
			p.stderr!.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-1500); });
			p.on("exit", (code) => { clearTimeout(timer); fail(new Error(`GPU runner stopped (exit ${code}). ${err.trim().split("\n").slice(-3).join(" ")}`)); });
		});
		return { port, kill };
	} catch (e) {
		kill();
		throw e;
	}
}

/** The real model. Imported lazily so nothing heavy loads until the first English request. */
export const loadRealKokoro: KokoroLoader = async () => {
	const { AutoTokenizer, StyleTextToSpeech2Model, env } = await import("@huggingface/transformers");
	const { KokoroTTS } = await import("kokoro-js");
	const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
	const cpuEngine = async (device: "cpu" | "dml"): Promise<KokoroEngine> => {
		const model = await StyleTextToSpeech2Model.from_pretrained(MODEL, {
			dtype: "fp32",
			device,
			session_options: device === "dml" ? { executionMode: "sequential", enableMemPattern: false } : { intraOpNumThreads: KOKORO_THREADS, interOpNumThreads: 1 },
		} as never);
		const tts = new KokoroTTS(model as never, tokenizer as never);
		return {
			async generate(text, voice) {
				const audio = await tts.generate(text, { voice: voice as never });
				return new Uint8Array(audio.toWav());
			},
			async dispose() {
				try {
					await (model as unknown as { dispose?: () => Promise<void> }).dispose?.();
				} catch {} // best effort: dropping the reference lets the GC free the rest
			},
		};
	};
	const gpuEngine = async (): Promise<KokoroEngine> => {
		const modelPath = path.join(String((env as { cacheDir?: string }).cacheDir ?? ""), MODEL, "onnx", "model.onnx");
		if (!fs.existsSync(modelPath)) throw new Error(`Kokoro model file not found: ${modelPath}`);
		const gpu = await startGpuServer(modelPath);
		let cpu: Promise<KokoroEngine> | null = null;
		const remote = async (inputs: { input_ids: { data: BigInt64Array }; style: { data: Float32Array }; speed: { data: Float32Array } }) => {
			const res = await fetch(`http://127.0.0.1:${gpu.port}/run`, { method: "POST", body: encodeRun(inputs.input_ids.data, inputs.style.data, inputs.speed.data[0] ?? 1) as unknown as BodyInit, signal: AbortSignal.timeout(30_000) });
			if (!res.ok) throw new Error(`GPU runner ${res.status}: ${await res.text()}`);
			return { waveform: { data: new Float32Array(await res.arrayBuffer()) } };
		};
		const tts = new KokoroTTS(remote as never, tokenizer as never);
		return {
			async generate(text, voice) {
				if (!cpu) {
					try {
						const audio = await tts.generate(text, { voice: voice as never });
						return new Uint8Array(audio.toWav());
					} catch (e) {
						// the GPU runner died or failed mid-session: free it and carry on, from now on, on the CPU
						console.warn("[kokoro] GPU failed, switching to the CPU:", e instanceof Error ? e.message : e);
						gpu.kill();
						cpu = cpuEngine("cpu");
					}
				}
				return (await cpu).generate(text, voice);
			},
			async dispose() {
				gpu.kill();
				try { await (await cpu)?.dispose(); } catch {}
			},
		};
	};
	return loadWithFallback(deviceOrder(), (d) => (d === "cuda" ? gpuEngine() : cpuEngine(d)), (d, e) => console.warn(`[kokoro] ${d} failed, trying next:`, e instanceof Error ? e.message : e));
};

export function createKokoroService(loader: KokoroLoader = loadRealKokoro, idleMs = KOKORO_IDLE_MS, probe: CommitProbe = windowsCommitProbe(), watchMs = 30_000, graceMs = PRESSURE_GRACE_MS) {
	let engine: Promise<KokoroEngine> | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let chain: Promise<unknown> = Promise.resolve();
	let watch: ReturnType<typeof setInterval> | null = null;
	let lastUse = 0;

	const arm = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(unload, idleMs);
		timer.unref?.();
		if (!watch) {
			// Idle and loaded: if the commit charge climbs past the limit, free the model now rather than at the idle time.
			watch = setInterval(async () => {
				const c = await probe();
				if (c && c.usedPct > UNLOAD_ABOVE_PCT && !busy && Date.now() - lastUse >= graceMs) await unload();
			}, watchMs);
			watch.unref?.();
		}
	};
	let busy = false;
	async function unload() {
		timer = null;
		if (watch) clearInterval(watch);
		watch = null;
		const e = engine;
		engine = null;
		if (e) await (await e.catch(() => null))?.dispose();
	}

	return {
		/** WAV for one piece of text. One at a time, so the 4 threads are never oversubscribed. */
		speak(text: string, voice?: string, loadOnly = false): Promise<Uint8Array> {
			const v = KOKORO_VOICES.some((x) => x.id === voice) ? (voice as string) : KOKORO_VOICE;
			const job = chain.then(async () => {
				if (timer) clearTimeout(timer); // never unload mid-job
				busy = true;
				try {
					if (!engine) {
						const c = await probe();
						if (c && c.usedPct + (100 * loadCommitBytes()) / c.totalBytes > LOAD_LIMIT_PCT) throw new KokoroBusyError();
					}
					engine ??= loader();
					let e: KokoroEngine;
					try {
						e = await engine;
					} catch (err) {
						engine = null; // a failed load is retried on the next request
						throw err;
					}
					if (loadOnly) return new Uint8Array();
					return await e.generate(text, v);
				} finally {
					busy = false;
					lastUse = Date.now();
					arm();
				}
			});
			chain = job.catch(() => {});
			return job;
		},
		/** Load the model now (a reading surface opened, Play pressed) so the first sentence does not wait for it. Never throws. */
		warm(): Promise<void> {
			return this.speak("", undefined, true).then(() => {}, () => {});
		},
		loaded: () => engine !== null,
		unload,
	};
}

export const kokoro = createKokoroService();
