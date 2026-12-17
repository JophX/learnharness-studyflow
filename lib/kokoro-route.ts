import { primaryLang } from "@/lib/speech-text";

/**
 * Pure routing for the Kokoro-82M read-aloud engine (runs on the server, see
 * src/server/kokoro.ts). Kokoro has no Swedish voice, so Swedish stays on the
 * existing engines (Piper sv_SE via install-voices.cmd, else the browser's own).
 */

/** "off": the Natural voice setting is off (the default): Kokoro is never used, warmed or loaded. */
export type KokoroStatus = "unknown" | "ready" | "failed" | "off";
export type SpeechEngine = "kokoro" | "existing";

/** Default Kokoro voice: clear American English. */
export const KOKORO_VOICE = "af_heart";

/** Kokoro for English while it has not failed to load; everything else (Swedish, any load failure) uses the existing engine. */
export function chooseEngine(lang: string, status: KokoroStatus): SpeechEngine {
	return primaryLang(lang) === "en" && status !== "failed" && status !== "off" ? "kokoro" : "existing";
}

/**
 * Sentence-sized pieces so the first sentence can play as soon as it is made
 * (about a second on CPU). Long sentences break at a comma, then at a space;
 * one-word scraps join the next sentence so the voice does not stutter.
 */
export function splitForKokoro(text: string, max = 240): string[] {
	return shortFirst(splitPieces(text, max), max);
}

/** First-piece budget: the first piece is made before any sound plays (about 0.15 s of work per word on the CPU), so it is kept short. */
export const FIRST_PIECE_WORDS = 10;
export const FIRST_PIECE_FALLBACK_WORDS = 8;

/**
 * Sound starts when the first piece is made, so that piece is cut to its first clause (3 to 10 words, ending at a comma,
 * semicolon, colon or dash), or to 8 words when there is no clause break; the rest follows as the second piece.
 */
export function shortFirst(pieces: string[], max = 240): string[] {
	const first = pieces[0];
	if (!first) return pieces;
	const words = first.split(/\s+/);
	if (words.length <= FIRST_PIECE_WORDS) return pieces;
	let cut = -1;
	for (let i = 2; i < FIRST_PIECE_WORDS; i++) if (/[,;:—–]$/.test(words[i]!)) { cut = i + 1; break; }
	if (cut < 0) cut = FIRST_PIECE_FALLBACK_WORDS;
	const head = words.slice(0, cut).join(" ");
	const rest = words.slice(cut).join(" ");
	if (!rest) return pieces;
	const second = pieces[1];
	const merged = second && rest.length + 1 + second.length <= max ? `${rest} ${second}` : null;
	return merged ? [head, merged, ...pieces.slice(2)] : [head, rest, ...pieces.slice(1)];
}

function splitPieces(text: string, max: number): string[] {
	const out: string[] = [];
	let carry = "";
	const sentences = text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
	for (const sentence of sentences) {
		let rest = sentence;
		const parts: string[] = [];
		while (rest.length > max) {
			let cut = rest.lastIndexOf(", ", max);
			if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
			if (cut < max / 2) cut = max;
			parts.push(rest.slice(0, cut + 1).trim());
			rest = rest.slice(cut + 1).trim();
		}
		if (rest) parts.push(rest);
		for (const p of parts) {
			const piece = carry ? `${carry} ${p}` : p;
			carry = "";
			if (piece.length < 25 && piece.length + 1 < max) carry = piece;
			else out.push(piece);
		}
	}
	if (carry) {
		if (out.length && out[out.length - 1]!.length + 1 + carry.length <= max) out[out.length - 1] += ` ${carry}`;
		else out.push(carry);
	}
	return out;
}

/** The English voices offered while Kokoro reads (the dropdown lists exactly these). */
export const KOKORO_VOICES = [
	{ id: "af_heart", label: "Heart (female)" },
	{ id: "af_bella", label: "Bella (female)" },
	{ id: "am_michael", label: "Michael (male)" },
	{ id: "bf_emma", label: "Emma (British female)" },
] as const;

export type VoiceOption = { value: string; label: string };

/** Dropdown options: Kokoro's list while Kokoro serves this language, else null (the caller shows the engine's own voices). */
export function kokoroVoiceOptions(lang: string, status: KokoroStatus): VoiceOption[] | null {
	return chooseEngine(lang, status) === "kokoro" ? KOKORO_VOICES.map((v) => ({ value: v.id, label: v.label })) : null;
}

/** A saved voice id if it is one we offer, else the default. */
export function validKokoroVoice(id: string | null | undefined): string {
	return KOKORO_VOICES.some((v) => v.id === id) ? (id as string) : KOKORO_VOICE;
}
