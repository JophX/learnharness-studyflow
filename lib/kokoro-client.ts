import { validKokoroVoice, type KokoroStatus } from "@/lib/kokoro-route";

/**
 * Client side of the Kokoro engine. The model runs on the server (/api/voice/tts, native onnxruntime);
 * nothing is downloaded to the browser. If the first clip is not back within FIRST_CLIP_MS, or any request
 * fails, Kokoro is marked failed for this page load and the existing engine takes over.
 */

export const FIRST_CLIP_MS = 8000;

let status: KokoroStatus = "unknown";
/** The Natural voice setting. Off until the saved choice has been read, so nothing is warmed on a page load before it is known. */
let enabled = false;
export const NATURAL_VOICE_EVENT = "lh:natural-voice";
export function setKokoroEnabled(on: boolean) {
	if (enabled === on) return;
	enabled = on;
	if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(NATURAL_VOICE_EVENT, { detail: on }));
}
export const kokoroEnabled = () => enabled;
let loading: Promise<void> | null = null;
/** Read the setting once per page load from the settings record (an unreadable record means off). */
export function loadKokoroSetting(request: typeof fetch = (...a) => fetch(...a)): Promise<void> {
	return (loading ??= request("/api/settings", { cache: "no-store" })
		.then((r) => (r.ok ? r.json() : null))
		.then((b: { settings?: { general?: { naturalVoice?: unknown } } | null } | null) => setKokoroEnabled(b?.settings?.general?.naturalVoice === true))
		.catch(() => {}));
}
let firstSent = false;

/** Test hook: back to a fresh page load. */
export function resetKokoroClient() {
	status = "unknown";
	firstSent = false;
	lastWarm = 0;
	enabled = false;
	loading = null;
}
export const kokoroStatus = (): KokoroStatus => (enabled ? status : "off");

const VOICE_KEY = "lh:read-aloud:kokoro-voice";
export function getKokoroVoice(): string {
	try {
		return validKokoroVoice(window.localStorage.getItem(VOICE_KEY));
	} catch {
		return validKokoroVoice(null);
	}
}
export function setKokoroVoice(id: string) {
	try {
		window.localStorage.setItem(VOICE_KEY, validKokoroVoice(id));
	} catch {} // storage blocked: the default voice is used
}

export type KokoroDeps = { fetch: typeof fetch; timeoutMs: number };

/** WAV for one piece of text. Rejects, and marks Kokoro failed, on an error or (before any clip has arrived) after 8 s. */
export async function kokoroSynthesize(text: string, voice = getKokoroVoice(), deps: KokoroDeps = { fetch: (...a) => fetch(...a), timeoutMs: FIRST_CLIP_MS }): Promise<Blob> {
	if (!enabled || status === "failed") throw new Error("Kokoro unavailable");
	const ctl = new AbortController();
	// Only the first clip is on a deadline: the prefetched ones queue behind it on the server.
	const timed = status === "unknown" && !firstSent;
	firstSent = true;
	const timer = timed ? setTimeout(() => ctl.abort(), deps.timeoutMs) : null;
	try {
		const r = await deps.fetch("/api/voice/tts", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text, lang: "en", rate: 1, voice, engine: "kokoro" }),
			signal: ctl.signal,
		});
		if (r.ok && r.headers.get("x-kokoro-busy")) return await r.blob(); // PC short of memory: this clip came from the existing engine; Kokoro is asked again next time
		if (!r.ok || r.headers.get("x-engine") === "existing") throw new Error(`Kokoro ${r.status}`);
		const blob = await r.blob();
		status = "ready";
		return blob;
	} catch (e) {
		status = "failed";
		throw e instanceof Error ? e : new Error("Kokoro failed");
	} finally {
		if (timer) clearTimeout(timer);
	}
}

let lastWarm = 0;
export const WARM_EVERY_MS = 60_000;
/**
 * Load (or keep loaded) the server model before the first sentence is asked for: on hover or press of Listen and when a
 * reading surface opens. At most once a minute, which also keeps it from unloading (2 idle minutes) while the learner is around.
 * Failure is recorded only by a real request.
 */
export function kokoroWarm(now = Date.now()) {
	if (!enabled || status === "failed" || now - lastWarm < WARM_EVERY_MS) return;
	lastWarm = now;
	fetch("/api/voice/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ warm: true }) }).catch(() => {});
}
