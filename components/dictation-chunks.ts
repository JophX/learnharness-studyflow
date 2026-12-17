/**
 * Pure helpers for local dictation (Whisper) that keeps up while you speak:
 * the mic's PCM is cut into chunks at pauses (or at a hard cap), each chunk is
 * transcribed as it closes, and stopping only has to finish the last one.
 * A live browser-engine preview shows text meanwhile; Whisper's text replaces it.
 */

export const SAMPLE_RATE = 16000;

export interface ChunkerOptions {
	/** Never cut before this much audio (seconds). */
	minSec?: number;
	/** Always cut at this much audio (seconds), pause or not. */
	maxSec?: number;
	/** A pause this long (seconds), after minSec, closes the chunk. */
	pauseSec?: number;
	/** Frame RMS (0..1) at or below this counts as silence. */
	quietRms?: number;
}

export function frameRms(frame: Int16Array): number {
	if (frame.length === 0) return 0;
	let sum = 0;
	for (let i = 0; i < frame.length; i++) {
		const v = frame[i]! / 32768;
		sum += v * v;
	}
	return Math.sqrt(sum / frame.length);
}

/** Cuts a stream of PCM frames into chunks at pauses. No overlap, so no word is heard twice. */
export class PcmChunker {
	private frames: Int16Array[] = [];
	private samples = 0;
	private quietSamples = 0;
	private readonly min: number;
	private readonly max: number;
	private readonly pause: number;
	private readonly quiet: number;

	constructor(o: ChunkerOptions = {}) {
		this.min = (o.minSec ?? 8) * SAMPLE_RATE;
		this.max = (o.maxSec ?? 15) * SAMPLE_RATE;
		this.pause = (o.pauseSec ?? 0.5) * SAMPLE_RATE;
		this.quiet = o.quietRms ?? 0.01;
	}

	/** Feed one frame; returns a closed chunk when this frame ends one. */
	push(frame: Int16Array): Int16Array | null {
		this.frames.push(frame);
		this.samples += frame.length;
		this.quietSamples = frameRms(frame) <= this.quiet ? this.quietSamples + frame.length : 0;
		if (this.samples >= this.max || (this.samples >= this.min && this.quietSamples >= this.pause)) return this.take();
		return null;
	}

	/** The remainder at stop (null when there is under minTailSec of audio). */
	flush(minTailSec = 0.3): Int16Array | null {
		if (this.samples >= minTailSec * SAMPLE_RATE) return this.take();
		this.reset();
		return null;
	}

	private take(): Int16Array {
		const out = new Int16Array(this.samples);
		let at = 0;
		for (const f of this.frames) {
			out.set(f, at);
			at += f.length;
		}
		this.reset();
		return out;
	}

	private reset() {
		this.frames = [];
		this.samples = 0;
		this.quietSamples = 0;
	}
}

/** 16-bit mono PCM -> a WAV file (what the local Whisper server decodes). */
export function encodeWav(pcm: Int16Array, sampleRate = SAMPLE_RATE): Uint8Array {
	const out = new Uint8Array(44 + pcm.length * 2);
	const v = new DataView(out.buffer);
	const str = (at: number, s: string) => {
		for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
	};
	str(0, "RIFF");
	v.setUint32(4, 36 + pcm.length * 2, true);
	str(8, "WAVE");
	str(12, "fmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, 1, true);
	v.setUint32(24, sampleRate, true);
	v.setUint32(28, sampleRate * 2, true);
	v.setUint16(32, 2, true);
	v.setUint16(34, 16, true);
	str(36, "data");
	v.setUint32(40, pcm.length * 2, true);
	for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i]!, true);
	return out;
}

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Join chunk transcripts in order. Chunks do not overlap, so the only repeat to
 *  guard is a model echo at a seam: a run of 2+ identical words ending one chunk and
 *  starting the next is kept once. */
export function joinTranscripts(parts: readonly string[]): string {
	let words: string[] = [];
	for (const part of parts) {
		const next = part.trim().split(/\s+/).filter(Boolean);
		if (next.length === 0) continue;
		let k = Math.min(6, words.length, next.length);
		for (; k >= 2; k--) {
			const tail = words.slice(-k).map(norm);
			if (tail.every((w, i) => w !== "" && w === norm(next[i]!))) break;
		}
		words = words.concat(k >= 2 ? next.slice(k) : next);
	}
	return words.join(" ");
}

/** The preview text from a recognizer's results (finals and interim, in order). */
export function previewFromResults(results: ArrayLike<ArrayLike<{ transcript: string }>>): string {
	const out: string[] = [];
	for (let i = 0; i < results.length; i++) {
		const t = results[i]?.[0]?.transcript.trim();
		if (t) out.push(t);
	}
	return out.join(" ");
}

/** What lands in the input when the run ends: Whisper's text replaces the preview;
 *  if Whisper gave nothing (failed), the preview is kept so the speech is not lost. */
export function settledText(preview: string, whisper: string): string {
	return whisper.trim() || preview.trim();
}

/** The last part of a long preview, for a one-line strip. */
export function previewTail(preview: string, max = 90): string {
	const t = preview.trim();
	return t.length <= max ? t : `…${t.slice(t.length - max).replace(/^\S*\s/, "")}`;
}
