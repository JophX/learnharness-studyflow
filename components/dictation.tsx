"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { dedupedFetch } from "@/lib/dedupe-fetch";
import { Loader2Icon, MicIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { deepgramListenUrl, type DictationLanguage } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
import { PcmChunker, encodeWav, joinTranscripts, previewFromResults, previewTail, settledText } from "@/components/dictation-chunks";
export { isDictationActive } from "@/components/dictation-state";

/**
 * Voice dictation — the cloud engine (STT wave 1, 2026-09-17).
 *
 * Architecture (docs/research/stt.md): the renderer captures mic audio in
 * an AudioWorklet (public/worklets/pcm-capture.js → linear16 16kHz mono),
 * opens the Deepgram streaming WebSocket DIRECTLY (audio never loops
 * through our server) with a short-lived token minted by /api/stt/token
 * (the real key stays server-side), and streams frames while it listens.
 * Finals append into the PRIMARY INPUT (see below).
 *
 * Ported patterns from the owner's pi `dictate` extension (his words:
 * "very well tuned") — see ~/.pi/agent/extensions/dictate:
 *   - generation counter: every start/stop increments it; all async
 *     handlers no-op when stale, so a dying session's socket can never
 *     tear down the current one.
 *   - meter: latest-RMS-never-resets — the level ref keeps the last
 *     observed value, so a tick with no fresh audio re-renders the last
 *     level instead of dropping to silence (60ms tick samples the ref).
 *   - dB mapping floor −50 / ceiling −10: the sweet spot for showing
 *     conversational speech as mid-height bars without pegging.
 *   - stop: mic dies FIRST (no more audio enqueues), then CloseStream,
 *     then a 3s safety net in case Deepgram never closes the socket.
 *   - interim_results=false, endpointing=300: his live-tuned params — no
 *     partial hypotheses, finals commit ~300ms after a pause (owner
 *     round 1: live words are distracting and shift the meter; the
 *     meter's width is FIXED while recording).
 *
 * Owner round 2 (2026-09-17, second live test):
 *   - DEFERRED transcript: finals accumulate in a buffer during the run
 *     and flush into the primary input ONCE, when the dictation ends
 *     (click-again/Esc → Deepgram flushes its last finals → socket close
 *     → one joined append). Nothing textual renders while recording —
 *     only the meter. Live output may return as a toggleable setting at
 *     the settings milestone; deferred is the only behavior for now.
 *   - ADAPTIVE meter: the strip's cell count derives from its measured
 *     width (4px pitch, 8–48 cells, ResizeObserver) so narrow rows (the
 *     draft view's tighter column) show fewer bars instead of
 *     overflowing under their neighbors.
 *
 * Owner round 1 (2026-09-17, first live mic test):
 *   - ONE primary transcription input at all times: the pending
 *     quiz/ask question's field while one waits (text mode → the answer
 *     field, select modes → "Your thinking"), else the page's composer.
 *     Implemented as a module-level registry the question form claims on
 *     mount — see useDictationTarget below.
 *   - Click → meter IMMEDIATELY (optimistic): the meter strip renders
 *     from the click, connection + TCC happen behind it. The token mint
 *     and the mic acquisition run CONCURRENTLY (Promise.all) to shrink
 *     the real gap.
 *
 * Meter rendering lives in <DictationBar> (own 60ms timer over the level
 * ref) so the 16-renders/sec never touch the page component — only the
 * tiny bar strip repaints.
 *
 * Start-latency mitigation wave (owner, 2026-09-27 — A+B+C+D, the
 * optimistic meter stays): the old start path serialized [token ∥ mic] →
 * NEW AudioContext → addModule fetch → WSS handshake, and DROPPED every
 * frame that arrived before the socket was OPEN — the first seconds of
 * speech never reached Deepgram. Now:
 *   - QUEUE-DON'T-DROP (A): frames arriving before OPEN buffer (capped,
 *     oldest dropped) and flush in order on open — captured speech is
 *     never lost, wherever in setup it lands.
 *   - PARALLEL HANDSHAKE (B, mic-gated): the handshake starts the moment
 *     the capture graph is live, not after it. Mic-gated, NOT token-gated:
 *     an OS TCC prompt can outlive Deepgram's 10s idle timeout.
 *   - PERSISTENT GRAPH (C): one app-lifetime AudioContext + a memoized
 *     worklet module — per-run contexts paid context creation AND a
 *     worklet-module fetch on every start (through the dev server in dev).
 *   - WARM TOKEN (D): pre-minted at page mount and refreshed after every
 *     run (TTL 3min); the click no longer waits on the remote mint. A
 *     stale-token handshake failure self-heals via the reconnect-once
 *     path, which always mints FRESH.
 *   - The honest floor stays: getUserMedia can't be pre-warmed (the mic
 *     indicator would stay lit) — hence the owner's optimistic meter.
 */

/*
 * Deepgram streaming params (the owner's live-tuned dictate config): nova-3,
 * endpointing=300, no interims. Silence streams too (the worklet never
 * pauses), so the socket never idles — no KeepAlive needed.
 */
// URL construction lives in the browser-safe core; only language varies.

/** Meter tuning — the owner's tested values, see the file header. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
/** Rolling history: 48 cells × 60ms ≈ 2.9s of recent loudness. */
export const METER_CELLS = 48;

/** The Deepgram key's id in the keys store (the env-var name — the Keys
 *  section's openRow state and the PUT /api/keys/:id seam). */
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";

/** The client-authored KEYLESS line (zero-keys wave, owner 2026-09-25):
 * the token route's raw 503 message is dev-speak ("add it to auth.json
 * (desktop) or .env.local (dev)") — the surface says the short truth
 * instead. Exported for pins; the errored idle button's click recognizes
 * it and deep-links Settings → Providers → the Deepgram row. */
export const DICTATION_KEYLESS = "Dictation needs a Deepgram key";

/** Mint a fresh short-lived token (the route holds the real key
 *  server-side). Module-level: the start path's warm cache and the
 *  reconnect path both bottom out here. The keyless 503 (no
 *  DEEPGRAM_API_KEY) is the route's ONLY 503 — the raw message is
 *  dev-speak, so the error becomes the short client-authored line
 *  (zero-keys wave, owner 2026-09-25). */
async function mintFreshToken(): Promise<string> {
	const res = await fetch("/api/stt/token");
	const data = (await res.json()) as { token?: string; message?: string };
	if (!res.ok || !data.token) {
		if (res.status === 503) {
			keyless = true;
			throw new Error(DICTATION_KEYLESS);
		}
		throw new Error(data.message ?? `token route ${res.status}`);
	}
	keyless = false;
	return data.token;
}

/** Warm-token cache (mitigation D, owner 2026-09-27): the click path takes
 *  the cached promise instead of a remote mint. TTL keeps a cached token
 *  from going stale (self-heal anyway: a rejected handshake rides the
 *  reconnect-once path with a FRESH mint); a failed mint resets the cache
 *  so the next call re-mints — the honest error path stays honest.
 *  refresh() re-mints in the background (page mount, run end); its
 *  failures are silently tolerated (a keyless pre-mint just doesn't warm). */
export const WARM_TOKEN_TTL_MS = 3 * 60_000;

export type WarmMinter = { mint: () => Promise<string>; refresh: () => void };

export function createWarmMinter(
	mint: () => Promise<string>,
	now: () => number = Date.now,
	ttlMs: number = WARM_TOKEN_TTL_MS,
): WarmMinter {
	let warm: { p: Promise<string>; at: number } | null = null;
	const m: WarmMinter = {
		mint: () => {
			if (!warm || now() - warm.at > ttlMs) {
				const p = mint().catch((e: unknown) => {
					warm = null; // failed mint: next call re-mints
					throw e;
				});
				warm = { p, at: now() };
			}
			return warm.p;
		},
		refresh: () => {
			warm = null;
			m.mint().catch(() => {}); // background best-effort
		},
	};
	return m;
}

const warmTokens = createWarmMinter(mintFreshToken);
/** Set once the token route says there is no Deepgram key: the background pre-mint then stops, so
 *  a keyless app (local Whisper or the browser engine) does not log a 503 on every page. A press
 *  of Dictate still mints, so a key added later is found. */
let keyless = false;
const prewarm = () => {
	if (keyless || typeof window === "undefined") return;
	// Ask the voice status first: with no Deepgram key there is nothing to pre-mint (and no 503 to log).
	void voiceStatus().then((s) => {
		if (s?.deepgram === false) keyless = true;
		else warmTokens.refresh();
	});
};

/* Persistent capture graph (mitigation C, owner 2026-09-27): one
 * app-lifetime AudioContext + a module-load memo. Created under the
 * click gesture (autoplay policy) and NEVER closed — per-run nodes
 * (source, worklet) disconnect at teardown instead. */
let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;

function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: 16000 });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((e: unknown) => {
			workletModule = null; // failed load: retry next run
			throw e;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

/** RMS (0..1) → normalized 0..1 across the audible dB window. */
export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	const t = (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB);
	return Math.max(0, Math.min(1, t));
}

/* Free browser engine (Web Speech API; Edge/Chrome). Used when the Deepgram
 * token cannot be minted (no key) — the Deepgram path is untouched. */
type BrowserRecognitionEvent = {
	resultIndex: number;
	results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
};
type BrowserRecognition = {
	continuous: boolean;
	interimResults: boolean;
	lang: string;
	onstart: (() => void) | null;
	onresult: ((ev: BrowserRecognitionEvent) => void) | null;
	onerror: ((ev: { error: string }) => void) | null;
	onend: (() => void) | null;
	start: () => void;
	stop: () => void;
	abort: () => void;
};
type BrowserRecognitionCtor = new () => BrowserRecognition;

function browserRecognitionCtor(): BrowserRecognitionCtor | null {
	if (typeof window === "undefined") return null;
	const w = window as unknown as { SpeechRecognition?: BrowserRecognitionCtor; webkitSpeechRecognition?: BrowserRecognitionCtor };
	return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** True when the browser's own speech recognition exists (free dictation). */
export function browserDictationAvailable(): boolean {
	return browserRecognitionCtor() !== null;
}

const BROWSER_REGION: Record<string, string> = {
	en: "en-US", sv: "sv-SE", de: "de-DE", fr: "fr-FR", es: "es-ES", it: "it-IT", nl: "nl-NL", pt: "pt-PT",
	ja: "ja-JP", ko: "ko-KR", zh: "zh-CN", "zh-Hans": "zh-CN", "zh-Hant": "zh-TW", da: "da-DK", fi: "fi-FI",
	no: "nb-NO", pl: "pl-PL", ru: "ru-RU", tr: "tr-TR", uk: "uk-UA", he: "he-IL", hi: "hi-IN", ar: "ar-SA",
	el: "el-GR", cs: "cs-CZ", hu: "hu-HU", ro: "ro-RO", id: "id-ID", bg: "bg-BG", hr: "hr-HR", sk: "sk-SK",
	sl: "sl-SI", lt: "lt-LT", lv: "lv-LV", et: "et-EE", ca: "ca-ES", ms: "ms-MY", vi: "vi-VN", th: "th-TH",
};

/* Local engine: Whisper on this computer (install-voices.cmd, faster-whisper).
 * The run is recorded and transcribed once, at stop: the same deferred-buffer
 * shape as the other engines (text lands when the run ends). Preferred over the
 * browser engine when installed: private, offline, and good at Swedish. */
let voiceStatusCache: Promise<{ stt?: string | null; deepgram?: boolean } | null> | null = null;
function voiceStatus(): Promise<{ stt?: string | null; deepgram?: boolean } | null> {
	voiceStatusCache ??= dedupedFetch("/api/voice", { cache: "no-store", shareMs: 60_000 })
		.then((r) => (r.ok ? (r.json() as Promise<{ stt?: string | null; deepgram?: boolean }>) : null))
		.catch(() => null);
	return voiceStatusCache;
}
export function localDictationAvailable(): Promise<boolean> {
	if (typeof window === "undefined" || typeof MediaRecorder === "undefined") return Promise.resolve(false);
	return voiceStatus().then((s) => Boolean(s?.stt));
}

/** Dictation language preference -> the local Whisper query: the chosen language, never detected per chunk
 *  (13 Nov: English speech came back with a Swedish sentence in the middle). */
export function whisperQuery(language: DictationLanguage): string {
	return `lang=${language.split("-")[0]!.toLowerCase()}`;
}

/** The folder or document the page is about, so local Whisper is told that course's own terms
 *  (/folder/<slug>, /doc/<id>, or ?folder= / ?doc= on any page). */
export function whisperContext(pathname: string, search: string): string {
	const f = pathname.match(/^\/folder\/([^/?#]+)/);
	if (f) return `&folder=${f[1]}`;
	const d = pathname.match(/^\/doc\/([^/?#]+)/);
	if (d) return `&doc=${d[1]}`;
	const q = new URLSearchParams(search);
	const folder = q.get("folder");
	if (folder) return `&folder=${encodeURIComponent(folder)}`;
	const doc = q.get("doc");
	return doc ? `&doc=${encodeURIComponent(doc)}` : "";
}

/** Dictation language preference (a Deepgram code) -> BCP-47 tag for the browser engine. */
export function browserRecognitionLang(language: DictationLanguage, _navigatorLanguage?: string): string {
	return BROWSER_REGION[language] ?? language;
}

/**
 * The primary-input registry: at most ONE non-composer input can claim the
 * dictation target while mounted — the pending question's answer/thinking
 * field (question-dock.tsx). The page's `append` (the composer) is the
 * fallback when nobody claims. Module-level by design: the claimant is a
 * sibling subtree far from the hook's owner, and there is exactly one
 * window, one pending question, one target at a time.
 */
let questionTarget: ((text: string) => void) | null = null;
let composerTarget: ((text: string) => void) | null = null;

/** File references use the very same default destination as dictation,
 * including claims whose dock is currently collapsed. A focused editor can
 * insert at its caret instead; callers use this only as the fallback. */
export function appendToPrimaryInput(text: string): boolean {
	const target = questionTarget ?? composerTarget;
	if (!target) return false;
	target(text);
	return true;
}

/* The finisher registry: submit paths FAR from the hook's owner (the
 * pending question's dock) need finish() without a prop bridge. Same
 * module-level pattern as questionTarget — one window, one instance,
 * one finisher. Empty registry (no hook mounted) → resolve immediately. */
let dictationFinisher: (() => Promise<void>) | null = null;

/** Finish any live dictation run before continuing (see Dictation.finish). */
export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}

/** Join a dictated final onto the current text (shared separator rule). */
export function joinDictation(current: string, final: string): string {
	return current ? current.replace(/\s+$/, "") + " " + final : final;
}

/**
 * Claim the dictation target while mounted (and `claimed` is true). The
 * unmount guard is identity-based so dev-mode double-invoked effects
 * can't clear another claimant.
 */
export function useDictationTarget(append: (text: string) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => {
			if (questionTarget === append) questionTarget = null;
		};
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";

export type Dictation = {
	phase: DictationPhase;
	/** Terminal-state explanation, shown inside the wide button (cleared on the next start). */
	error: string | null;
	/** Live text from the browser engine while local Whisper works; replaced by Whisper's text at the end. */
	preview: string;
	/** Latest observed RMS, 0..1 — sampled by the meter's own tick, never reset. */
	levelRef: { current: number };
	/** Not idle — from the click until the stop completes (the optimistic window). */
	active: boolean;
	/** End + KEEP the transcript: flush the deferred buffer into the primary
	 *  input (the Stop pill and ⌘D). */
	toggle: () => void;
	stop: () => void;
	/** FINISH, THEN CONTINUE (owner, 2026-10-01 "nothing gets lost" round):
	 *  if a run is live, stop it and resolve only when the run has fully
	 *  ended — Deepgram's last finals have landed in the target field. A
	 *  submit path awaits this before building its payload, so a learner
	 *  who forgets to stop dictation before Enter never loses the spoken
	 *  reasoning. Idle → resolves immediately (the common no-run submit
	 *  pays nothing). Every terminal path runs cleanup(), and cleanup()
	 *  resolves the waiters — cancel (Esc) resolves them too, by its
	 *  discard semantics. */
	finish: () => Promise<void>;
	/** End + DISCARD the transcript: no flush, immediate teardown. The Esc
	 *  semantics (owner, 2026-09-17 round 3): Esc is a cancel, not a stop —
	 *  before, it flushed exactly like the toggle did. */
	cancel: () => void;
	/** Clear the terminal error without starting a run (zero-keys wave):
	 * the keyless click leaves for Settings and the surface must come
	 * back clean. */
	clearError: () => void;
};

/**
 * One dictation instance per composer-bearing page. `append` is the
 * composer fallback; the mounted question form's claim wins while a
 * question waits.
 */
export function useDictation({ append }: { append: (text: string) => void }): Dictation {
	const { getLanguage } = useDictationLanguage();
	const [phase, setPhase] = useState<DictationPhase>("idle");
	const [error, setError] = useState<string | null>(null);
	/** Latest RMS from the worklet — the meter samples this (dictate pattern). */
	const levelRef = useRef(0);
	/** The page's fallback append — kept fresh per render so a mid-recording
	 *  retarget (composer↔question) is honored on the very next final. */
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => {
			if (composerTarget === target) composerTarget = null;
		};
	}, []);

	// Live machinery (non-render values). The MediaStream tracks stop and
	// the per-run nodes disconnect on teardown; the socket is recreated per
	// run; the AudioContext is app-lifetime (mitigation C).
	const wsRef = useRef<WebSocket | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	/** Per-run graph nodes — the CONTEXT outlives runs (mitigation C). */
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	/** Frames captured before the socket is OPEN (mitigation A): flushed in
	 *  order on open; capped at 256 frames (≈32s) with the oldest dropped;
	 *  cleared at teardown so a dead run's audio can't leak into the next. */
	const pendingRef = useRef<ArrayBuffer[]>([]);
	const genRef = useRef(0); // stale-handler guard (dictate pattern)
	const safetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const reconnectsRef = useRef(0);
	/** The deferred transcript (owner round 2): finals land here during the
	 *  run and flush into the primary input once, at teardown. */
	const bufferRef = useRef<string[]>([]);
	/** Resolvers waiting for the run to fully end (finish(), owner
	 *  2026-10-01): released by cleanup() — every terminal path runs it. */
	const waitersRef = useRef<Array<() => void>>([]);
	/** The free browser engine's recognizer, while a run uses it. */
	const recRef = useRef<BrowserRecognition | null>(null);
	/** Set when the user (not the engine) ended the run — no auto-restart. */
	const recStopRef = useRef(false);
	/** The local engine's run (chunked Whisper), while a run uses it. */
	const localRef = useRef<{ feed: (frame: Int16Array) => void; finish: () => Promise<{ text: string; error: string | null }> } | null>(null);
	/** The live browser-engine preview shown while Whisper works; replaced by Whisper's text. */
	const previewStopRef = useRef<(() => void) | null>(null);
	const previewTextRef = useRef("");
	const [preview, setPreview] = useState("");

	/** Flush the buffered transcript into the primary input — question claim
	 *  first, composer fallback. Called exactly once per run, at cleanup; the
	 *  buffer clears itself so double-cleanup is a no-op. */
	const flush = useCallback(() => {
		if (bufferRef.current.length === 0) return;
		const text = bufferRef.current.join(" ");
		bufferRef.current = [];
		(questionTarget ?? appendRef.current)(text);
	}, []);

	/** Full teardown of one run's machinery. Idempotent; generation-guarded by callers. */
	const cleanup = useCallback((warmNext = true) => {
		genRef.current++;
		setDictationActive(false);
		flush(); // the deferred transcript appears when the run ends (owner round 2)
		if (safetyRef.current) {
			clearTimeout(safetyRef.current);
			safetyRef.current = null;
		}
		pendingRef.current = [];
		const rec = recRef.current;
		recRef.current = null;
		if (rec) {
			rec.onstart = rec.onresult = rec.onerror = rec.onend = null;
			try {
				rec.abort(); // tearing down: abort on an already-stopped recognizer throws, and there is nothing to recover
			} catch {}
		}
		localRef.current = null;
		previewStopRef.current?.();
		previewStopRef.current = null;
		previewTextRef.current = "";
		setPreview("");
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
		workletRef.current?.disconnect();
		workletRef.current = null;
		// The AudioContext is app-lifetime (mitigation C) — nodes die, it stays.
		const ws = wsRef.current;
		wsRef.current = null;
		if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
			try {
				ws.close(); // tearing down: closing a socket that is already gone throws, and there is nothing to recover
			} catch {}
		}
		setPhase("idle");
		// The finish() waiters ride until NOW — post-flush, post-teardown:
		// a submit path resuming after `await finishDictation()` reads the
		// target field with the dictated tail already in it.
		for (const w of waitersRef.current.splice(0)) w();
		// Pre-mint for the next run (mitigation D) — best-effort; a keyless
		// page just doesn't warm.
		if (warmNext) prewarm();
	}, []);

	/** Open the Deepgram socket and wire its messages. `gen` guards staleness. */
	const openSocket = useCallback(
		(gen: number, token: string, language: DictationLanguage) => {
			// Minted JWTs authenticate via the "bearer" subprotocol — ["token",
			// jwt] is rejected at the handshake (verified live; "token" is for
			// raw API keys only, as in the owner's pi dictate extension).
			const ws = new WebSocket(deepgramListenUrl(language), ["bearer", token]);
			wsRef.current = ws;

			ws.addEventListener("open", () => {
				if (gen !== genRef.current) return;
				// Mitigation A: everything captured during the handshake (or a
				// reconnect gap) goes out now, in order — Deepgram accepts
				// faster-than-realtime sends.
				for (const frame of pendingRef.current) ws.send(frame);
				pendingRef.current = [];
				setPhase("recording");
			});
			ws.addEventListener("message", (ev) => {
				if (gen !== genRef.current) return;
				let msg: any;
				try {
					msg = JSON.parse(ev.data as string);
				} catch {
					return;
				}
				if (msg.type === "Results") {
					const text: string | undefined = msg.channel?.alternatives?.[0]?.transcript;
					// Only finals stream (interim_results=false). DEFERRED (owner
					// round 2): they buffer here and reach the input once, at
					// teardown — the meter is the only live feedback.
					if (msg.is_final && text) bufferRef.current.push(text);
				}
			});
			ws.addEventListener("close", (ev) => {
				if (gen !== genRef.current) return;
				if (ev.code === 1000) {
					// Our own CloseStream landing: finalize now — the stop path's
					// safety net stays as the no-close backstop only.
					cleanup();
					return;
				}
				// Abnormal close mid-run: ONE reconnect with a fresh token (the
				// research pass: resume is our job, no SDK to lean on).
				if (reconnectsRef.current < 1) {
					reconnectsRef.current++;
					mintFreshToken() // always FRESH — a stale warm token is the likely culprit
						.then((t) => {
							if (gen === genRef.current) openSocket(gen, t, language);
						})
						.catch(() => {
							if (gen === genRef.current) {
								setError("Deepgram reconnect failed");
								cleanup();
							}
						});
				} else {
					setError(`Deepgram connection lost (${ev.code})`);
					cleanup();
				}
			});
		},
		[cleanup],
	);

	/** Dictate with the browser's own engine (no Deepgram key). Finals collect
	 *  in the same deferred buffer; ending flows through cleanup()/flush(). */
	const startBrowser = useCallback(
		(gen: number, language: DictationLanguage) => {
			const Ctor = browserRecognitionCtor();
			if (!Ctor) {
				setError(DICTATION_KEYLESS);
				cleanup();
				return;
			}
			recStopRef.current = false;
			const tag = browserRecognitionLang(language, typeof navigator !== "undefined" ? navigator.language : undefined);
			let quickEnds = 0;
			let startedAt = 0;
			const begin = () => {
				const rec = new Ctor();
				rec.continuous = true;
				rec.interimResults = false;
				rec.lang = tag;
				rec.onstart = () => {
					if (gen !== genRef.current) return;
					startedAt = Date.now();
					setPhase((p) => (p === "connecting" ? "recording" : p));
				};
				rec.onresult = (ev) => {
					if (gen !== genRef.current) return;
					for (let i = ev.resultIndex; i < ev.results.length; i++) {
						const r = ev.results[i];
						if (!r?.isFinal) continue;
						const text = r[0]?.transcript.trim();
						if (text) bufferRef.current.push(text);
					}
				};
				rec.onerror = (ev) => {
					if (gen !== genRef.current) return;
					// no-speech / aborted: the engine ends itself; onend restarts.
					if (ev.error === "no-speech" || ev.error === "aborted") return;
					setError(
						ev.error === "not-allowed" || ev.error === "service-not-allowed"
							? "Microphone permission denied"
							: ev.error === "network"
								? "Browser speech service unreachable"
								: ev.error === "language-not-supported"
									? `Browser dictation does not support ${tag}`
									: `Browser dictation failed (${ev.error})`,
					);
					cleanup();
				};
				rec.onend = () => {
					if (gen !== genRef.current) return;
					if (recStopRef.current) {
						cleanup(); // user ended: the last finals have landed
						return;
					}
					// Chromium ends after silence: restart while the user hasn't stopped.
					// A run of instant ends means the engine can't listen — give up.
					quickEnds = Date.now() - startedAt < 400 ? quickEnds + 1 : 0;
					if (quickEnds > 4) {
						setError("Browser dictation stopped unexpectedly");
						cleanup();
						return;
					}
					try {
						begin();
					} catch {
						setError("Browser dictation stopped unexpectedly");
						cleanup();
					}
				};
				recRef.current = rec;
				rec.start();
			};
			try {
				begin();
			} catch (e) {
				setError(e instanceof Error ? e.message : "Browser dictation unavailable");
				cleanup();
			}
		},
		[cleanup],
	);

	/** Dictate with local Whisper: record the run, transcribe it at stop. */
	/** Live preview from the browser engine while Whisper works. Best-effort: any failure
	 *  just leaves the preview empty. Whisper's text replaces it when the run ends. */
	const startPreview = useCallback((gen: number, language: DictationLanguage) => {
		const Ctor = browserRecognitionCtor();
		if (!Ctor) return;
		const tag = browserRecognitionLang(language, typeof navigator !== "undefined" ? navigator.language : undefined);
		let live = true;
		let banked = "";
		let quickEnds = 0;
		let startedAt = 0;
		let rec: BrowserRecognition | null = null;
		const begin = () => {
			const r = new Ctor();
			r.continuous = true;
			r.interimResults = true;
			r.lang = tag;
			r.onstart = () => { startedAt = Date.now(); };
			r.onresult = (ev) => {
				if (!live || gen !== genRef.current) return;
				const text = `${banked} ${previewFromResults(ev.results)}`.trim();
				previewTextRef.current = text;
				setPreview(text);
			};
			r.onerror = (ev) => {
				if (ev.error === "not-allowed" || ev.error === "service-not-allowed" || ev.error === "network" || ev.error === "language-not-supported") live = false;
			};
			r.onend = () => {
				if (!live || gen !== genRef.current) return;
				banked = previewTextRef.current;
				quickEnds = Date.now() - startedAt < 400 ? quickEnds + 1 : 0;
				if (quickEnds > 4) { live = false; return; }
				try { begin(); } catch { live = false; }
			};
			rec = r;
			r.start();
		};
		try { begin(); } catch { return; }
		previewStopRef.current = () => {
			live = false;
			const r = rec;
			rec = null;
			if (!r) return;
			r.onstart = r.onresult = r.onerror = r.onend = null;
			try { r.abort(); } catch {} // tearing down a recognizer that may already be stopped
		};
	}, []);

	/** Local engine: Whisper on this computer, fed while you speak. The mic PCM is cut into chunks at
	 *  pauses (hard cap 15 s) and each chunk is transcribed as it closes, so stop only has to finish the
	 *  last one. Chunks do not overlap; the texts are joined in order. */
	const startLocal = useCallback(
		(gen: number, language: DictationLanguage) => {
			const query = `${whisperQuery(language)}${whisperContext(location.pathname, location.search)}`;
			const chunker = new PcmChunker();
			const jobs: Promise<string>[] = [];
			let firstError: string | null = null;
			const transcribe = (pcm: Int16Array) => {
				const prev = jobs[jobs.length - 1] ?? Promise.resolve("");
				jobs.push(
					prev.then(async () => {
						try {
							const res = await fetch(`/api/voice/stt?${query}`, { method: "POST", body: new Blob([encodeWav(pcm) as BlobPart], { type: "audio/wav" }) });
							const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
							if (!res.ok) { firstError ??= body.error ?? "Local dictation failed"; return ""; }
							return body.text ?? "";
						} catch (e) {
							firstError ??= e instanceof Error ? e.message : "Local dictation failed";
							return "";
						}
					}),
				);
			};
			const run = {
				feed: (frame: Int16Array) => {
					const chunk = chunker.push(frame);
					if (chunk) transcribe(chunk);
				},
				finish: async () => {
					const tail = chunker.flush();
					if (tail) transcribe(tail);
					return { text: joinTranscripts(await Promise.all(jobs)), error: firstError };
				},
			};
			localRef.current = run;
			// Audio captured while the engine was being chosen (the token wait) is not lost.
			for (const buf of pendingRef.current) run.feed(new Int16Array(buf));
			pendingRef.current = [];
			startPreview(gen, language);
			setPhase("recording");
		},
		[startPreview],
	);

	const start = useCallback(async () => {
		setDictationActive(true);
		setError(null);
		setPhase("connecting");
		reconnectsRef.current = 0;
		bufferRef.current = []; // fresh run, fresh buffer (round 2)
		pendingRef.current = []; // fresh run, fresh queue (mitigation A)
		const gen = ++genRef.current;
		let language: DictationLanguage;
		try {
			language = await getLanguage();
		} catch (e) {
			if (gen !== genRef.current) return;
			setError(e instanceof Error ? e.message : "Dictation language unavailable");
			cleanup();
			return;
		}
		if (gen !== genRef.current) return;

		// Mitigation D: the warm token (pre-minted at mount / after the last
		// run) resolves ~instantly; a cold/keyless mint surfaces below. The
		// mic is the long pole (macOS HAL + APM init) and gates everything —
		// the token runs concurrently with it. 127.0.0.1 is a secure
		// context, so getUserMedia works without TLS; macOS TCC prompts on
		// first use.
		const tokenPromise = warmTokens.mint();
		tokenPromise.catch(() => {}); // surfaced below; no unhandled rejection
		const micPromise = navigator.mediaDevices.getUserMedia({
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
		let stream: MediaStream;
		try {
			stream = await micPromise;
			if (gen !== genRef.current) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			streamRef.current = stream;

			// Mitigation C: app-lifetime context + memoized worklet module —
			// per-run costs (context creation, module fetch) are gone.
			const { ctx, module } = ensureAudioGraph();
			await module;
			if (ctx.state === "suspended") await ctx.resume();
			if (gen !== genRef.current) return;

			const worklet = new AudioWorkletNode(ctx, "pcm-capture");
			workletRef.current = worklet;
			worklet.port.onmessage = (e) => {
				const msg = e.data as { type: string; rms?: number; buffer?: ArrayBuffer };
				if (msg.type === "level") {
					levelRef.current = msg.rms ?? 0; // never reset to zero (dictate pattern)
				} else if (msg.type === "audio") {
					if (recRef.current) return; // browser engine: the meter only
					const local = localRef.current;
					if (local) {
						local.feed(new Int16Array(msg.buffer!));
						return;
					}
					const ws = wsRef.current;
					if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg.buffer!);
					// Mitigation A: not OPEN yet (handshake or reconnect gap) —
					// queue, capped; the open handler flushes in order.
					else {
						pendingRef.current.push(msg.buffer!);
						if (pendingRef.current.length > 256) pendingRef.current.shift();
					}
				}
			};
			const source = ctx.createMediaStreamSource(stream);
			sourceRef.current = source;
			source.connect(worklet);
			// Pull the graph with silence out (the worklet writes no output) —
			// an unconnected worklet node is never clocked.
			worklet.connect(ctx.destination);
		} catch (e) {
			if (gen !== genRef.current) return;
			const msg =
				e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError")
					? "Microphone permission denied"
					: e instanceof Error
						? e.message
						: "mic unavailable";
			setError(msg);
			cleanup();
			return;
		}
		if (gen !== genRef.current) return;
		let token: string;
		try {
			token = await tokenPromise;
		} catch (e) {
			if (gen !== genRef.current) return;
			// No Deepgram token (keyless 503 or otherwise): local Whisper when
			// installed, else the free browser engine; the meter keeps running.
			const local = await localDictationAvailable();
			if (gen !== genRef.current) return;
			if (local && streamRef.current) {
				startLocal(gen, language);
				return;
			}
			if (browserDictationAvailable()) {
				startBrowser(gen, language);
				return;
			}
			setError(e instanceof Error ? e.message : "token unavailable");
			cleanup();
			return;
		}
		if (gen !== genRef.current) return;
		// Mitigation B: the handshake fires the moment the graph is live,
		// overlapping any remaining token wait — mic-gated, never before it.
		openSocket(gen, token, language);
	}, [openSocket, startBrowser, startLocal, cleanup, getLanguage]);

	const stop = useCallback(() => {
		const gen = genRef.current;
		if (phase !== "recording" && phase !== "connecting") return;
		setPhase("stopping");

		const local = localRef.current;
		if (local) {
			// Local engine: the mic stops, the last chunk is transcribed, the earlier ones are already done.
			for (const track of streamRef.current?.getTracks() ?? []) track.stop();
			streamRef.current = null;
			sourceRef.current?.disconnect();
			sourceRef.current = null;
			workletRef.current?.disconnect();
			workletRef.current = null;
			previewStopRef.current?.();
			previewStopRef.current = null;
			safetyRef.current = setTimeout(() => {
				if (gen === genRef.current) {
					setError("Local dictation took too long");
					cleanup();
				}
			}, 180_000);
			void local.finish().then(({ text, error }) => {
				if (gen !== genRef.current) return;
				const final = settledText(previewTextRef.current, text);
				if (final) bufferRef.current.push(final);
				else if (error) setError(error);
				cleanup();
			});
			return;
		}

		// Mic dies FIRST — no more audio enqueues (dictate pattern). The
		// per-run nodes die with it; the AudioContext stays (mitigation C).
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
		workletRef.current?.disconnect();
		workletRef.current = null;

		const rec = recRef.current;
		if (rec) {
			// Browser engine: stop() delivers the pending finals, then onend
			// runs cleanup(); the safety net covers an engine that never ends.
			recStopRef.current = true;
			try {
				rec.stop();
			} catch {
				cleanup();
				return;
			}
			safetyRef.current = setTimeout(() => {
				if (gen === genRef.current) cleanup();
			}, 3000);
			return;
		}
		const ws = wsRef.current;
		if (ws && ws.readyState === WebSocket.OPEN) {
			try {
				ws.send(JSON.stringify({ type: "CloseStream" }));
			} catch {
				cleanup();
				return;
			}
			// Deepgram flushes remaining finals then closes; if it never
			// does, the safety net ends the run anyway (dictate pattern).
			safetyRef.current = setTimeout(() => {
				if (gen === genRef.current) cleanup();
			}, 3000);
		} else {
			cleanup();
		}
	}, [phase, cleanup]);

	const cancel = useCallback(() => {
		if (phase === "idle") return;
		// Discard first, teardown second — cleanup() flushes, and the now-empty
		// buffer makes that flush a no-op. Also kills a "stopping" run: the
		// flush already underway is abandoned (its timer is cleared inside).
		bufferRef.current = [];
		cleanup();
	}, [phase, cleanup]);

	const finish = useCallback((): Promise<void> => {
		return new Promise((resolve) => {
			if (phase === "idle") {
				resolve();
				return;
			}
			waitersRef.current.push(resolve);
			// "stopping" is already ending — the waiter just rides to cleanup.
			if (phase === "recording" || phase === "connecting") stop();
		});
	}, [phase, stop]);

	// Publish finish() for the sibling subtrees (the pending question's
	// dock) — registered for as long as this page owns the hook.
	useEffect(() => {
		dictationFinisher = finish;
		return () => {
			if (dictationFinisher === finish) dictationFinisher = null;
		};
	}, [finish]);

	const toggle = useCallback(() => {
		if (phase === "idle") void start();
		else if (phase === "recording" || phase === "connecting") stop();
		// "stopping" presses are ignored — the flush is in flight.
	}, [phase, start, stop]);

	// Shortcut seams (keyboard wave A): ⌘D toggles from anywhere on the
	// page; the Esc chain lands here as a CANCEL (owner, round 3). Each
	// page owns ONE hook instance, and only the mounted page's listener is
	// attached.
	useEffect(() => {
		prewarm(); // pre-mint at mount (mitigation D) — once only while keyless
		return () => {
			// Navigation cancels capture: invalidate every pending await before
			// releasing resources, and never append into a different page's input.
			bufferRef.current = [];
			cleanup(false);
		};
	}, [cleanup]);
	useEffect(() => {
		window.addEventListener("lh:kbd-toggle-dictation", toggle);
		return () => window.removeEventListener("lh:kbd-toggle-dictation", toggle);
	}, [toggle]);
	useEffect(() => {
		window.addEventListener("lh:kbd-cancel-dictation", cancel);
		return () => window.removeEventListener("lh:kbd-cancel-dictation", cancel);
	}, [cancel]);

	return {
		phase,
		error,
		preview,
		levelRef,
		active: phase !== "idle",
		toggle,
		stop,
		finish,
		cancel,
		clearError: () => setError(null),
	};
}

/**
 * The stats-bar dictation slot (owner placement, round 1): the row's middle
 * is one strip that is always the full free width —
 *
 *   idle      a wide, quiet "Dictate" button (mic + label, grayed out — the
 *             whole middle is the affordance, per the owner).
 *   active    optimistic from the CLICK: red stop pill + the fixed-width
 *             meter (no interim text ever shifts it). Spinner while
 *             Deepgram flushes the last final.
 *   error     the wide button again, label swapped for the failure reason
 *             (full text in the tooltip), cleared on the next click.
 */
export function DictationBar({ dictation }: { dictation: Dictation }) {
	const { phase, error, preview, levelRef, toggle, active, clearError } = dictation;
	const { open: openSettings } = useSettingsDialog();
	/** The keyless click (zero-keys wave, owner dictation trio): the errored
	 *  idle button deep-links Settings → Providers → the Deepgram row and clears
	 *  the error — the surface is clean when the user returns. Any other
	 *  error keeps the old behavior (click = retry, which clears). */
	const keyless = error === DICTATION_KEYLESS;
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	/** Adaptive cell count (owner round 2): derived from the meter's
	 *  measured width — narrow rows show fewer bars instead of
	 *  overflowing under neighbors. */
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);

	// The meter's own heartbeat — 60ms samples of the level ref into a
	// rolling ring. Only THIS strip re-renders; the page never does.
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => {
			setLevels((ring) => {
				const next = ring.slice(1);
				next.push(rmsToMeter(levelRef.current));
				return next;
			});
		}, METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);

	// Fit the cell count to the available width (4px pitch per cell:
	// 2px bar + 2px gap, clamped 8..48). The meter div's width is set by
	// the row's free space — cells carry no minimum width — so measuring
	// it once per activation + on resize keeps the strip honest in the
	// draft/home rows where the slider leaves little middle.
	useEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => {
			const w = el.clientWidth;
			setCellCount(Math.max(8, Math.min(METER_CELLS, Math.floor(w / 4))));
		};
		fit();
		const ro = new ResizeObserver(fit);
		ro.observe(el);
		return () => ro.disconnect();
	}, [active]);

	if (!active) {
		return (
			<Hint
				// The error line truncates in the button; its tooltip reveals it.
				label={error ?? "Dictate"}
				action={error ? undefined : "toggle-dictation"}
				side="top"
			>
				<button
					type="button"
					onClick={() => {
						if (keyless) {
							clearError();
							openSettings("keys", DEEPGRAM_KEY_ID);
						} else {
							toggle();
						}
					}}
					aria-label={error ? `Dictation failed: ${error}` : "Start dictation"}
					data-testid="dictation-toggle"
					className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground"
				>
					<MicIcon className="size-3.5" />
					<span className="max-w-full truncate">{error ?? "Dictate"}</span>
				</button>
			</Hint>
		);
	}

	return (
		<div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar">
			<Hint label="Stop dictation (Esc)" side="top">
				<button
					type="button"
					onClick={toggle}
					disabled={phase === "stopping"}
					aria-label="Stop dictation"
					data-testid="dictation-toggle"
					className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
				>
					{phase === "stopping" ? <Loader2Icon className="size-3.5 animate-spin" /> : <MicIcon className="size-3.5" />}
					Stop
				</button>
			</Hint>
			<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
			<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
				{levels.slice(-cellCount).map((v, i) => (
					<span
						key={i}
						className="min-w-0 flex-1 rounded-full bg-foreground/40"
						style={{ height: `${2 + Math.round(v * 14)}px` }}
					/>
				))}
			</div>
			{preview && (
				<span className="min-w-0 max-w-[55%] shrink truncate text-xs text-muted-foreground" data-testid="dictation-preview" title={preview}>
					{previewTail(preview)}
				</span>
			)}
		</div>
	);
}
