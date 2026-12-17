"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PauseIcon, PlayIcon, SlidersHorizontalIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import { dedupedFetch } from "@/lib/dedupe-fetch";
import { chooseEngine, kokoroVoiceOptions, splitForKokoro } from "@/lib/kokoro-route";
import { getKokoroVoice, kokoroStatus, setKokoroVoice, kokoroSynthesize, kokoroWarm } from "@/lib/kokoro-client";
import { useAutoReadSetting, useNaturalVoice } from "@/components/auto-read-setting";
import { setAutoRead } from "@/lib/auto-read";
import { detectLang, pickVoice, primaryLang, splitForSpeech, stripForSpeech, voicesForLang } from "@/lib/speech-text";

export { detectLang, pickVoice };

/**
 * English is read by Kokoro-82M running on the server (lib/kokoro-client.ts, src/server/kokoro.ts); if it cannot load, and for
 * Swedish, read-aloud uses the browser's own speechSynthesis (free; in Edge it exposes
 * Microsoft's neural "... Online (Natural)" voices, including Swedish).
 * Pure helpers (voice choice, language detection, Markdown/LaTeX stripping)
 * live in lib/speech-text.ts so they can be unit-tested without a browser.
 */

export type ReadChunk = { id: string; text: string };
export type ReadState = "idle" | "speaking" | "paused";

export const RATE_MIN = 0.75;
export const RATE_MAX = 2.0;
const RATE_KEY = "lh:read-aloud:rate";
/** Window event a player fires when it starts; every other player stops (one voice at a time across the page). */
export const READ_ALOUD_START = "lh:read-aloud-start";
const voiceKey = (lang: string) => `lh:read-aloud:voice:${primaryLang(lang)}`;

function clampRate(r: number): number {
	return Number.isFinite(r) ? Math.min(RATE_MAX, Math.max(RATE_MIN, r)) : 1;
}

function readStore(key: string): string | null {
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}
function writeStore(key: string, value: string | null) {
	try {
		if (value === null) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, value);
	} catch {} // storage blocked: the choice applies for this visit only, nothing else depends on it
}

export function speechSynthesisAvailable(): boolean {
	return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

type Piece = { id: string; text: string };

/** A Piper voice served by this app (install-voices.cmd): read through an audio element, not speechSynthesis. */
export type LocalVoice = { name: string; lang: string; voiceURI: string; default: false; localService: true; local: true };
export type AnyVoice = SpeechSynthesisVoice | LocalVoice;
const isLocal = (v: AnyVoice | null | undefined): v is LocalVoice => Boolean(v && (v as LocalVoice).local);

let localVoicesCache: Promise<LocalVoice[]> | null = null;
/** The installed Piper voices, once per page load. */
export function localVoices(): Promise<LocalVoice[]> {
	if (typeof window === "undefined") return Promise.resolve([]);
	localVoicesCache ??= dedupedFetch("/api/voice", { cache: "no-store", shareMs: 60_000 })
		.then((r) => (r.ok ? (r.json() as Promise<{ tts?: { lang: string; voice: string }[] }>) : { tts: [] }))
		.then((s) =>
			(s.tts ?? []).map((t) => {
				const speaker = t.voice.split("-")[1] ?? t.voice;
				return { name: `${speaker.charAt(0).toUpperCase()}${speaker.slice(1)} (local)`, lang: t.lang, voiceURI: `local:${t.voice}`, default: false, localService: true, local: true } as LocalVoice;
			}),
		)
		.catch(() => []);
	return localVoicesCache;
}

export function useReadAloud() {
	const [state, setState] = useState<ReadState>("idle");
	const [currentId, setCurrentId] = useState<string | null>(null);
	const [rate, setRateState] = useState(1);
	const [voices, setVoices] = useState<AnyVoice[]>([]);
	/** The PC's local voices are known (fetched, or none): a saved local choice can be honoured from here on. */
	const [ready, setReady] = useState(false);
	/** Voice overrides by primary language (voice name), mirrored to localStorage. */
	const [overrides, setOverrides] = useState<Record<string, string>>({});

	const genRef = useRef(0); // stale-handler guard: every speak/stop bumps it
	const instanceRef = useRef({}); // identity of this player: starting one player stops every other (never two voices at once)
	const piecesRef = useRef<Piece[]>([]);
	const langRef = useRef("en");
	const indexRef = useRef(0);
	const rateRef = useRef(1);
	const voicesRef = useRef<AnyVoice[]>([]);
	/** Local engine: the playing element, the fetched audio per piece, and which engine this run uses. */
	const audioRef = useRef<HTMLAudioElement | null>(null);
	const clipsRef = useRef(new Map<number, Promise<string>>());
	const engineRef = useRef<"browser" | "local" | "kokoro">("browser");
	const chunksRef = useRef<ReadChunk[]>([]);
	/** Paused while a clip was still being made: it is loaded when it arrives but plays only on resume. */
	const pausedRef = useRef(false);
	const localRef = useRef<LocalVoice[]>([]);
	const overridesRef = useRef<Record<string, string>>({});
	// Chromium garbage-collects utterances mid-speech and then never fires onend.
	const liveRef = useRef<SpeechSynthesisUtterance[]>([]);
	/** Called once when a run reads to its end by itself (not when stopped or replaced): Listen mode chains on it. */
	const onDoneRef = useRef<(() => void) | null>(null);
	const finished = () => {
		const done = onDoneRef.current;
		onDoneRef.current = null;
		done?.();
	};

	useEffect(() => {
		if (!speechSynthesisAvailable()) return;
		const r = Number(readStore(RATE_KEY));
		if (readStore(RATE_KEY) !== null) {
			rateRef.current = clampRate(r);
			setRateState(rateRef.current);
		}
		const synth = window.speechSynthesis;
		const load = () => {
			voicesRef.current = [...synth.getVoices(), ...localRef.current];
			setVoices(voicesRef.current);
		};
		load();
		void localVoices().then((lv) => {
			localRef.current = lv;
			load();
			setReady(true);
		});
		synth.addEventListener("voiceschanged", load);
		// Edge fills the list ~0.5 s after load (first voiceschanged can even be
		// empty): poll briefly as a backstop for a missed event.
		let tries = 0;
		const poll = window.setInterval(() => {
			if (voicesRef.current.length > localRef.current.length || ++tries > 20) return window.clearInterval(poll);
			load();
		}, 300);
		return () => {
			window.clearInterval(poll);
			synth.removeEventListener("voiceschanged", load);
			genRef.current++;
			synth.cancel(); // stop on unmount
			audioRef.current?.pause();
			for (const c of clipsRef.current.values()) void c.then((u) => URL.revokeObjectURL(u)).catch(() => {}); // cleanup: a clip that failed has no URL to free, and its failure was shown when it was played
			clipsRef.current.clear();
		};
	}, []);

	const voiceFor = useCallback(
		(lang: string): AnyVoice | null => {
			const saved = overrides[primaryLang(lang)] ?? readStore(voiceKey(lang));
			if (saved) {
				const hit = voices.find((v) => v.name === saved && primaryLang(v.lang) === primaryLang(lang));
				if (hit) return hit;
			}
			return pickVoice(voices, lang);
		},
		[voices, overrides],
	);

	const voicesFor = useCallback((lang: string) => voicesForLang(voices, lang), [voices]);

	const setVoice = useCallback((lang: string, name: string | null) => {
		const key = primaryLang(lang);
		writeStore(voiceKey(lang), name);
		const next = { ...overridesRef.current };
		if (name === null) delete next[key];
		else next[key] = name;
		overridesRef.current = next;
		setOverrides(next);
	}, []);

	const chosenVoice = (lang: string): AnyVoice | null => {
		const saved = overridesRef.current[primaryLang(lang)] ?? readStore(voiceKey(lang));
		const list: AnyVoice[] = voicesRef.current.length ? voicesRef.current : [...window.speechSynthesis.getVoices(), ...localRef.current];
		if (saved) {
			const hit = list.find((v) => v.name === saved && primaryLang(v.lang) === primaryLang(lang));
			if (hit) return hit;
		}
		return pickVoice(list, lang);
	};

	/** Local engine: the audio of piece i, fetched once per speak() (speed is the player's, so it stays valid). */
	const clip = (i: number): Promise<string> => {
		let c = clipsRef.current.get(i);
		if (!c) {
			const piece = piecesRef.current[i]!;
			c = (engineRef.current === "kokoro"
				? kokoroSynthesize(piece.text).then((b) => URL.createObjectURL(b))
				: fetch("/api/voice/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: piece.text, lang: primaryLang(langRef.current), rate: 1, engine: "existing" }) }).then(async (r) => {
					if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `voice ${r.status}`);
					return URL.createObjectURL(await r.blob());
				}));
			c.catch(() => {}); // no unhandled rejection: the failure is reported where the clip is awaited for playback
			clipsRef.current.set(i, c);
		}
		return c;
	};

	/** Local engine: play piece i, prefetching the next two, then go on to i + 1. */
	const playLocal = (i: number, gen: number) => {
		const pieces = piecesRef.current;
		if (gen !== genRef.current) return;
		if (i >= pieces.length) {
			genRef.current++;
			setState("idle");
			setCurrentId(null);
			finished();
			return;
		}
		indexRef.current = i;
		setCurrentId(pieces[i]!.id);
		for (const j of [i + 1, i + 2]) if (j < pieces.length) void clip(j).catch(() => {}); // prefetch of the next pieces: a failure is reported if and when that piece is played
		clip(i)
			.then(async (url) => {
				if (gen !== genRef.current) return;
				const a = audioRef.current ?? new Audio();
				audioRef.current = a;
				a.src = url;
				a.playbackRate = rateRef.current;
				a.onended = () => playLocal(i + 1, gen);
				a.onerror = () => playLocal(i + 1, gen);
				if (!pausedRef.current) await a.play();
			})
			.catch(() => {
				if (gen !== genRef.current) return;
				if (engineRef.current === "kokoro" && kokoroStatus() === "failed") {
					// Kokoro could not load or run: carry on silently with the existing engine from the chunk being read.
					const at = Math.max(0, chunksRef.current.findIndex((c) => c.id === pieces[i]?.id));
					startSpeaking(chunksRef.current.slice(at), langRef.current, onDoneRef.current ?? undefined);
					return;
				}
				genRef.current++;
				setState("idle");
				setCurrentId(null);
				finished(); // a voice that fails ends the run: the text is on the page, and Listen goes on
			});
	};

	/** Queue pieces[from..] on the engine under a fresh generation. */
	const run = useCallback((from: number) => {
		const synth = window.speechSynthesis;
		const gen = ++genRef.current;
		pausedRef.current = false;
		window.dispatchEvent(new CustomEvent(READ_ALOUD_START, { detail: instanceRef.current }));
		synth.cancel();
		audioRef.current?.pause();
		liveRef.current = [];
		const pieces = piecesRef.current;
		if (from >= pieces.length) {
			setState("idle");
			setCurrentId(null);
			return;
		}
		if (engineRef.current === "kokoro") {
			setState("speaking");
			playLocal(from, gen);
			return;
		}
		const voice = chosenVoice(langRef.current);
		if (isLocal(voice)) {
			engineRef.current = "local";
			setState("speaking");
			playLocal(from, gen);
			return;
		}
		engineRef.current = "browser";
		const lastIndex = pieces.length - 1;
		for (let i = from; i < pieces.length; i++) {
			const u = new SpeechSynthesisUtterance(pieces[i]!.text);
			u.lang = voice?.lang ?? langRef.current;
			if (voice && !isLocal(voice)) u.voice = voice;
			u.rate = rateRef.current;
			u.onstart = () => {
				if (gen !== genRef.current) return;
				indexRef.current = i;
				setCurrentId(pieces[i]!.id);
				setState("speaking");
			};
			u.onend = () => {
				if (gen !== genRef.current) return;
				if (i === lastIndex) {
					genRef.current++;
					liveRef.current = [];
					setState("idle");
					setCurrentId(null);
					finished();
				}
			};
			u.onerror = (e) => {
				if (gen !== genRef.current) return;
				if (e.error === "canceled" || e.error === "interrupted") return;
				genRef.current++;
				liveRef.current = [];
				setState("idle");
				setCurrentId(null);
				finished();
			};
			liveRef.current.push(u);
			synth.speak(u);
		}
		setState("speaking");
		setCurrentId(pieces[from]!.id);
		indexRef.current = from;
	}, []);

	function startSpeaking(chunks: ReadChunk[], lang: string, onDone?: () => void) {
		onDoneRef.current = onDone ?? null;
		chunksRef.current = chunks;
		const engine = chooseEngine(lang, kokoroStatus());
		const pieces: Piece[] = [];
		for (const c of chunks) {
			const text = stripForSpeech(c.text);
			for (const t of engine === "kokoro" ? splitForKokoro(text) : splitForSpeech(text)) pieces.push({ id: c.id, text: t });
		}
		piecesRef.current = pieces;
		for (const c of clipsRef.current.values()) void c.then((u) => URL.revokeObjectURL(u)).catch(() => {}); // cleanup: a clip that failed has no URL to free, and its failure was shown when it was played
		clipsRef.current.clear();
		langRef.current = lang;
		engineRef.current = engine === "kokoro" ? "kokoro" : "browser";
		run(0);
	}

	const speak = useCallback(
		(chunks: ReadChunk[], opts?: { lang?: string; onDone?: () => void }) => {
			if (!speechSynthesisAvailable()) return;
			startSpeaking(chunks, opts?.lang ?? detectLang(chunks.map((c) => stripForSpeech(c.text)).join(" ")), opts?.onDone);
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps -- startSpeaking only reads refs and stable setters
		[run],
	);

	const pause = useCallback(() => {
		if (!speechSynthesisAvailable() || state !== "speaking") return;
		if (engineRef.current !== "browser") audioRef.current?.pause();
		else window.speechSynthesis.pause();
		pausedRef.current = true;
		setState("paused");
	}, [state]);

	const resume = useCallback(() => {
		if (!speechSynthesisAvailable() || state !== "paused") return;
		if (engineRef.current !== "browser") void audioRef.current?.play();
		else window.speechSynthesis.resume();
		pausedRef.current = false;
		setState("speaking");
	}, [state]);

	const stop = useCallback(() => {
		if (!speechSynthesisAvailable()) return;
		onDoneRef.current = null;
		pausedRef.current = false;
		genRef.current++;
		liveRef.current = [];
		window.speechSynthesis.cancel();
		audioRef.current?.pause();
		setState("idle");
		setCurrentId(null);
	}, []);

	// Another player started: this one goes quiet.
	useEffect(() => {
		const onStart = (e: Event) => {
			if ((e as CustomEvent).detail !== instanceRef.current && genRef.current > 0) stop();
		};
		window.addEventListener(READ_ALOUD_START, onStart);
		return () => window.removeEventListener(READ_ALOUD_START, onStart);
	}, [stop]);

	const setRate = useCallback(
		(r: number) => {
			const next = clampRate(r);
			rateRef.current = next;
			setRateState(next);
			writeStore(RATE_KEY, String(next));
			// The local player changes speed in place; a live utterance keeps its old rate, so restart it.
			if (engineRef.current !== "browser" && audioRef.current) audioRef.current.playbackRate = next;
			else if (state === "speaking") run(indexRef.current);
		},
		[state, run],
	);

	return { state, currentId, rate, setRate, speak, pause, resume, stop, voicesFor, voiceFor, setVoice, voices, ready };
}

export type ReadAloud = ReturnType<typeof useReadAloud>;

const LANG_NAMES: Record<string, string> = { en: "English", sv: "Swedish" };

/**
 * One quiet button: play / stop, a pause toggle while reading, and a small
 * popover with speed and voice. `onCurrentId` lets a page highlight the
 * paragraph being read.
 */
export function ReadAloudButton({
	chunks,
	lang,
	label = "Read aloud",
	onCurrentId,
	className,
	autoStart,
	warmOnMount,
}: {
	chunks: ReadChunk[];
	/** BCP-47 language; omit (or "auto") to detect from the text. */
	lang?: string;
	label?: string;
	onCurrentId?: (id: string | null) => void;
	className?: string;
	/** Read these by itself once the voices are known (a page opened to listen: Today's "Listen from here"). */
	autoStart?: ReadChunk[];
	/** A reading surface (a document page): load the English voice as the page opens, so Play starts at once. */
	warmOnMount?: boolean;
}) {
	const ra = useReadAloud();
	const autoRef = useRef(true);
	useEffect(() => {
		if (!autoRef.current || !autoStart?.length || !ra.ready) return;
		autoRef.current = false;
		ra.speak(autoStart, { lang: lang && lang !== "auto" ? lang : detectLang(autoStart.map((c) => c.text).join(" ")) });
	}, [autoStart, ra.ready, ra.speak, lang]);
	const { state, currentId, stop } = ra;
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const closePanel = useCallback(() => setOpen(false), []);
	usePopoverDismiss(rootRef, open, closePanel);

	useEffect(() => {
		onCurrentId?.(currentId);
	}, [currentId, onCurrentId]);

	const resolvedLang = useMemo(
		() => (lang && lang !== "auto" ? lang : detectLang(chunks.map((c) => c.text).join(" "))),
		[lang, chunks],
	);
	const autoRead = useAutoReadSetting();
	const naturalVoice = useNaturalVoice(); // off by default: no warm-up, no Kokoro voice list, the browser's voice reads
	useEffect(() => {
		if ((warmOnMount || autoStart?.length) && chooseEngine(resolvedLang, kokoroStatus()) === "kokoro") kokoroWarm();
	}, [warmOnMount, autoStart, resolvedLang, naturalVoice]);
	const kokoroOpts = kokoroVoiceOptions(resolvedLang, kokoroStatus());
	const [kokoroVoice, setKokoroVoiceState] = useState("af_heart");
	useEffect(() => setKokoroVoiceState(getKokoroVoice()), []);
	const voices = ra.voicesFor(resolvedLang);
	const selected = ra.voiceFor(resolvedLang);

	if (typeof window !== "undefined" && !speechSynthesisAvailable()) return null;

	const active = state !== "idle";
	// No voice for this language: say so on the button instead of reading Swedish with an English voice unannounced.
	const langName = LANG_NAMES[primaryLang(resolvedLang)] ?? resolvedLang;
	const missing = ra.voicesFor("en").length + voices.length > 0 && voices.length === 0;
	const tip = active ? "Stop reading" : missing ? `${label} (no ${langName} voice here: reads with ${selected?.name.replace(/^Microsoft /, "") ?? "the default voice"})` : label;
	const small =
		"flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

	return (
		<div ref={rootRef} className={cn("relative inline-flex items-center gap-0.5", className)} data-testid="read-aloud">
			<Hint label={tip} side="top">
				<button
					type="button"
					onPointerEnter={() => {
						if (chooseEngine(resolvedLang, kokoroStatus()) === "kokoro") kokoroWarm();
					}}
					onFocus={() => {
						if (chooseEngine(resolvedLang, kokoroStatus()) === "kokoro") kokoroWarm();
					}}
					onClick={() => (active ? stop() : ra.speak(chunks, { lang: resolvedLang }))}
					aria-label={tip}
					aria-pressed={active}
					data-testid="read-aloud-toggle"
					data-missing-voice={missing ? langName : undefined}
					className={cn(small, active && "bg-accent text-foreground", missing && !active && "text-amber-600/80 dark:text-amber-400/80")}
				>
					{active ? <SquareIcon className="size-3" /> : <Volume2Icon className="size-3.5" />}
				</button>
			</Hint>
			{active && (
				<Hint label={state === "paused" ? "Resume" : "Pause"} side="top">
					<button
						type="button"
						onClick={() => (state === "paused" ? ra.resume() : ra.pause())}
						aria-label={state === "paused" ? "Resume reading" : "Pause reading"}
						data-testid="read-aloud-pause"
						className={small}
					>
						{state === "paused" ? <PlayIcon className="size-3" /> : <PauseIcon className="size-3" />}
					</button>
				</Hint>
			)}
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-label="Read-aloud speed and voice"
				aria-expanded={open}
				data-testid="read-aloud-options"
				className={small}
			>
				<SlidersHorizontalIcon className="size-3" />
			</button>
			{open && (
				<div
					role="dialog"
					aria-label="Read-aloud options"
					className="absolute top-full right-0 z-50 mt-1 flex w-60 flex-col gap-2 rounded-md border border-border bg-popover p-2.5 text-xs text-popover-foreground shadow-lg"
				>
					<label className="flex items-center gap-2" title="Reads each new reply and each new question by itself. Typing, dictating or Escape stops it.">
						<input type="checkbox" checked={autoRead} onChange={(e) => setAutoRead(e.target.checked)} data-testid="read-aloud-auto" />
						<span>Read aloud automatically</span>
					</label>
					<label className="flex items-center gap-2">
						<span className="w-10 shrink-0 text-muted-foreground">Speed</span>
						<input
							type="range"
							min={RATE_MIN}
							max={RATE_MAX}
							step={0.05}
							value={ra.rate}
							onChange={(e) => ra.setRate(Number(e.target.value))}
							className="min-w-0 flex-1"
							data-testid="read-aloud-rate"
						/>
						<span className="w-9 shrink-0 text-right tabular-nums">{ra.rate.toFixed(2)}x</span>
					</label>
					<label className="flex items-center gap-2">
						<span className="w-10 shrink-0 text-muted-foreground">Voice</span>
						<select
							value={kokoroOpts ? kokoroVoice : (selected?.name ?? "")}
							onChange={(e) => (kokoroOpts ? (setKokoroVoice(e.target.value), setKokoroVoiceState(e.target.value)) : ra.setVoice(resolvedLang, e.target.value || null))}
							disabled={!kokoroOpts && voices.length === 0}
							className="min-w-0 flex-1 truncate rounded border border-border bg-background px-1 py-0.5"
							data-testid="read-aloud-voice"
						>
							{kokoroOpts?.map((o) => (
								<option key={o.value} value={o.value}>
									{o.label}
								</option>
							))}
							{!kokoroOpts && voices.length === 0 && <option value="">No {LANG_NAMES[primaryLang(resolvedLang)] ?? resolvedLang} voice</option>}
							{!kokoroOpts && voices.map((v) => (
								<option key={v.voiceURI} value={v.name}>
									{v.name.replace(/^Microsoft /, "")}
								</option>
							))}
						</select>
					</label>
					{!kokoroOpts && voices.length === 0 && (
						<p className="text-muted-foreground" data-testid="read-aloud-missing">
							No {langName} voice here. Free ways to get one: run <b>install-voices.cmd</b> in the app folder (offline voices for English and Swedish, and offline dictation), open the app in Microsoft Edge (natural online voices), or add {langName} under Windows Settings › Time &amp; language › Speech.
						</p>
					)}
				</div>
			)}
		</div>
	);
}
