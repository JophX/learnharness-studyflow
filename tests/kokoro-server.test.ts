import assert from "node:assert/strict";
import { test } from "node:test";
import { createKokoroService, GPU_COMMIT_BYTES, KokoroBusyError, loadCommitBytes, MODEL_COMMIT_BYTES, type KokoroEngine } from "../src/server/kokoro";
import { handleTts } from "../src/server/tts-route";
import { kokoroStatus, kokoroSynthesize, resetKokoroClient, setKokoroEnabled } from "../lib/kokoro-client";

// Fakes only: the real model is never loaded here.

const post = (body: object) => new Request("http://x/api/voice/tts", { method: "POST", body: JSON.stringify(body) });
const wav = (n: number) => new Uint8Array([n]);

test("route: English goes to Kokoro with the requested voice, Swedish and engine=existing go to the existing engine", async () => {
	const calls: string[] = [];
	const sp = {
		kokoro: async (_t: string, v?: string) => (calls.push(`kokoro:${v}`), wav(1)),
		local: async (_t: string, l: string) => (calls.push(`local:${l}`), wav(2)),
	};
	assert.equal((await handleTts(post({ text: "Hello there.", lang: "en", voice: "am_michael" }), sp)).headers.get("x-engine"), "kokoro");
	assert.equal((await handleTts(post({ text: "Hej.", lang: "sv" }), sp)).headers.get("x-engine"), "existing");
	assert.equal((await handleTts(post({ text: "Hello.", lang: "en", engine: "existing" }), sp)).headers.get("x-engine"), "existing");
	assert.deepEqual(calls, ["kokoro:am_michael", "local:sv", "local:en"]);
});

test("route: a Kokoro error is answered by the existing engine", async () => {
	const sp = { kokoro: async () => { throw new Error("boom"); }, local: async () => wav(2) };
	const r = await handleTts(post({ text: "Hello.", lang: "en" }), sp);
	assert.equal(r.status, 200);
	assert.equal(r.headers.get("x-engine"), "existing");
});

test("service: lazy load once, serial, unloads after the idle time, reloads on the next request", async () => {
	let loads = 0, disposed = 0;
	const loader = async (): Promise<KokoroEngine> => (loads++, { generate: async () => wav(7), dispose: () => void disposed++ });
	const svc = createKokoroService(loader, 40, async () => null);
	assert.equal(loads, 0);
	assert.equal(svc.loaded(), false);
	await Promise.all([svc.speak("a"), svc.speak("b")]);
	assert.equal(loads, 1);
	assert.equal(svc.loaded(), true);
	await new Promise((r) => setTimeout(r, 120));
	assert.equal(svc.loaded(), false);
	assert.equal(disposed, 1);
	await svc.speak("c");
	assert.equal(loads, 2);
	await svc.unload();
});

test("service: an unknown voice becomes the default; a failed load is retried", async () => {
	const voices: string[] = [];
	let n = 0;
	const svc = createKokoroService(async () => {
		if (n++ === 0) throw new Error("load failed");
		return { generate: async (_t, v) => (voices.push(v), wav(1)), dispose() {} };
	}, 1000, async () => null);
	await assert.rejects(svc.speak("x"));
	await svc.speak("x", "nope");
	assert.deepEqual(voices, ["af_heart"]);
	await svc.unload();
});

test("client: no clip within the deadline marks Kokoro failed (silent fallback)", async () => {
	resetKokoroClient();
	setKokoroEnabled(true);
	const hang = ((_u: unknown, init?: RequestInit) => new Promise((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(new Error("aborted"))))) as unknown as typeof fetch;
	await assert.rejects(kokoroSynthesize("Hello.", "af_heart", { fetch: hang, timeoutMs: 30 }));
	assert.equal(kokoroStatus(), "failed");
	await assert.rejects(kokoroSynthesize("Again.", "af_heart", { fetch: hang, timeoutMs: 30 }), /unavailable/);
});

test("client: an error response fails; a good clip makes it ready and later clips have no deadline", async () => {
	resetKokoroClient();
	setKokoroEnabled(true);
	const bad = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
	await assert.rejects(kokoroSynthesize("Hi.", "af_heart", { fetch: bad, timeoutMs: 30 }));
	assert.equal(kokoroStatus(), "failed");
	resetKokoroClient();
	setKokoroEnabled(true);
	const ok = (async () => new Response(wav(1), { headers: { "x-engine": "kokoro" } })) as unknown as typeof fetch;
	await kokoroSynthesize("Hi.", "af_heart", { fetch: ok, timeoutMs: 30 });
	assert.equal(kokoroStatus(), "ready");
	const viaExisting = (async () => new Response(wav(1), { headers: { "x-engine": "existing" } })) as unknown as typeof fetch;
	resetKokoroClient();
	setKokoroEnabled(true);
	await assert.rejects(kokoroSynthesize("Hi.", "af_heart", { fetch: viaExisting, timeoutMs: 30 }));
	assert.equal(kokoroStatus(), "failed");
});

test("memory guard: no load when it would pass the load limit (retried later); early unload above 78%, never between sentences of one reply", async () => {
	let pct = 75, loads = 0, disposed = 0;
	const probe = async () => ({ usedPct: pct, totalBytes: 32 * 1024 ** 3 }); // 0.9 GB is ~2.8% of 32 GB
	const svc = createKokoroService(async (): Promise<KokoroEngine> => (loads++, { generate: async () => wav(1), dispose: () => void disposed++ }), 60_000, probe, 20, 60);
	await assert.rejects(svc.speak("a"), KokoroBusyError);
	assert.equal(loads, 0);
	pct = 60;
	await svc.speak("a");
	assert.equal(loads, 1);
	pct = 80;
	await new Promise((r) => setTimeout(r, 25));
	assert.equal(svc.loaded(), true); // pressure, but the last sentence was just now: the next one of the same reply keeps the model
	await svc.speak("b");
	assert.equal(loads, 1);
	await new Promise((r) => setTimeout(r, 160));
	assert.equal(svc.loaded(), false);
	assert.equal(disposed, 1);
});

test("route: a busy Kokoro is answered by the existing engine and flagged", async () => {
	const sp = { kokoro: async () => { throw new KokoroBusyError(); }, local: async () => wav(2) };
	const r = await handleTts(post({ text: "Hello.", lang: "en" }), sp);
	assert.equal(r.headers.get("x-engine"), "existing");
	assert.equal(r.headers.get("x-kokoro-busy"), "1");
});

test("device order: CPU by default, KOKORO_DEVICE=dml tries the GPU first and falls back to the CPU", async () => {
	const { deviceOrder, loadWithFallback } = await import("../src/server/kokoro");
	assert.deepEqual(deviceOrder(undefined, false), ["cpu"]);
	assert.deepEqual(deviceOrder(undefined, true), ["cuda", "cpu"]); // the GPU runner is installed: it goes first, the CPU is the last resort
	assert.deepEqual(deviceOrder("cpu", true), ["cpu"]);
	assert.deepEqual(deviceOrder("cuda", false), ["cuda", "cpu"]);
	const { encodeRun } = await import("../src/server/kokoro");
	const enc = encodeRun(BigInt64Array.from([0n, 5n, 0n]), new Float32Array(256).fill(0.5), 1.25);
	const dv = new DataView(enc.buffer);
	assert.equal(enc.length, 4 + 24 + 1024 + 4);
	assert.equal(dv.getInt32(0, true), 3);
	assert.equal(dv.getBigInt64(4 + 8, true), 5n);
	assert.equal(dv.getFloat32(4 + 24, true), 0.5);
	assert.equal(dv.getFloat32(4 + 24 + 1024, true), 1.25);
	assert.deepEqual(deviceOrder("cpu"), ["cpu"]);
	assert.deepEqual(deviceOrder("dml"), ["dml", "cpu"]);
	const tried: string[] = [];
	let disposed = 0;
	const eng = await loadWithFallback(["dml", "cpu"], async (d) => {
		tried.push(d);
		return { generate: async () => { if (d === "dml") throw new Error("ConvTranspose failed"); return wav(1); }, dispose: () => void disposed++ };
	});
	assert.deepEqual(tried, ["dml", "cpu"]);
	assert.equal(disposed, 1); // the failed GPU session is released
	assert.deepEqual([...(await eng.generate("x", "af_heart"))], [1]);
	// a GPU that fails to even load also falls back; when every device fails the error is raised
	assert.ok(await loadWithFallback(["dml", "cpu"], async (d) => { if (d === "dml") throw new Error("no dml"); return { generate: async () => wav(2), dispose() {} }; }));
	await assert.rejects(loadWithFallback(["dml", "cpu"], async () => { throw new Error("none"); }), /none/);
});

test("warm: loads the model without making audio, and the route answers 204 at once", async () => {
	let loads = 0, gens = 0;
	const svc = createKokoroService(async () => (loads++, { generate: async () => (gens++, wav(1)), dispose() {} }), 1000, async () => null);
	await svc.warm();
	assert.equal(loads, 1);
	assert.equal(gens, 0);
	assert.equal(svc.loaded(), true);
	await svc.unload();
	let warmed = 0;
	const r = await handleTts(post({ warm: true }), { warm: async () => void warmed++, kokoro: async () => wav(1), local: async () => wav(2) });
	assert.equal(r.status, 204);
	assert.equal(warmed, 1);
});

test("the commit estimate follows the device: the CUDA runner needs far less RAM than the CPU engine (F-D-06)", () => {
	assert.equal(loadCommitBytes(["cuda", "cpu"]), GPU_COMMIT_BYTES);
	assert.equal(loadCommitBytes(["cpu"]), MODEL_COMMIT_BYTES);
	assert.ok(GPU_COMMIT_BYTES < MODEL_COMMIT_BYTES / 2);
});

test("Natural voice OFF (the default): the route never warms or calls Kokoro, English is read by the existing engine", async () => {
	let warmed = 0, kokoroCalls = 0;
	const sp = { enabled: () => false, warm: async () => void warmed++, kokoro: async () => (kokoroCalls++, wav(1)), local: async () => wav(2) };
	assert.equal((await handleTts(post({ warm: true }), sp)).status, 204);
	const r = await handleTts(post({ text: "Hello.", lang: "en" }), sp);
	assert.equal(r.headers.get("x-engine"), "existing");
	assert.equal(warmed, 0);
	assert.equal(kokoroCalls, 0);
	const on = { ...sp, enabled: () => true };
	assert.equal((await handleTts(post({ text: "Hello.", lang: "en" }), on)).headers.get("x-engine"), "kokoro");
	await handleTts(post({ warm: true }), on);
	assert.equal(warmed, 1);
});

test("Natural voice OFF: the client sends no warm or Kokoro request and routes to the existing engine", async () => {
	const { kokoroWarm, kokoroStatus, loadKokoroSetting } = await import("../lib/kokoro-client");
	const { chooseEngine } = await import("../lib/kokoro-route");
	resetKokoroClient();
	const sent: string[] = [];
	const orig = globalThis.fetch;
	globalThis.fetch = (async (u: unknown) => (sent.push(String(u)), new Response(null, { status: 204 }))) as typeof fetch;
	try {
		assert.equal(kokoroStatus(), "off");
		assert.equal(chooseEngine("en", kokoroStatus()), "existing");
		kokoroWarm(Date.now() + 1e6);
		await assert.rejects(kokoroSynthesize("Hi.", "af_heart"), /unavailable/);
		assert.deepEqual(sent, []);
		// the saved setting turns it on; a missing or unreadable record stays off
		const rec = (g: unknown) => (async () => Response.json({ settings: g })) as unknown as typeof fetch;
		await loadKokoroSetting(rec({ general: { naturalVoice: true } }));
		assert.equal(kokoroStatus(), "unknown");
		assert.equal(chooseEngine("en", kokoroStatus()), "kokoro");
		resetKokoroClient();
		await loadKokoroSetting(rec(null));
		assert.equal(kokoroStatus(), "off");
	} finally {
		globalThis.fetch = orig;
		resetKokoroClient();
	}
});

test("Natural voice setting: factory off, boolean only, kept by the sanitizer", async () => {
	const { FACTORY_SETTINGS, sanitizeUserSettings } = await import("../src/core");
	const { parseGeneralSettingsBody } = await import("../src/server/settings-body");
	assert.equal(FACTORY_SETTINGS.general.naturalVoice, false);
	assert.deepEqual(parseGeneralSettingsBody({ naturalVoice: true }), { ok: true, settings: { naturalVoice: true } });
	assert.equal(parseGeneralSettingsBody({ naturalVoice: "yes" }).ok, false);
	assert.equal(sanitizeUserSettings({ version: 1, general: { naturalVoice: true } })?.general?.naturalVoice, true);
});
