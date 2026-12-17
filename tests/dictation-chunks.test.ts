import test from "node:test";
import assert from "node:assert/strict";
import { PcmChunker, encodeWav, joinTranscripts, previewFromResults, previewTail, settledText } from "../components/dictation-chunks";

const FRAME = 2048;
const loud = () => new Int16Array(FRAME).fill(8000);
const quiet = () => new Int16Array(FRAME);
const frames = (sec: number) => Math.ceil((sec * 16000) / FRAME);

test("chunker cuts at a pause after the minimum, not before", () => {
	const c = new PcmChunker({ minSec: 2, maxSec: 10, pauseSec: 0.5 });
	for (let i = 0; i < frames(0.5); i++) c.push(loud());
	for (let i = 0; i < frames(1); i++) assert.equal(c.push(quiet()), null, "pause before the minimum does not cut");
	for (let i = 0; i < frames(1.5); i++) c.push(loud());
	let chunk: Int16Array | null = null;
	for (let i = 0; i < frames(1); i++) {
		const r = c.push(quiet());
		if (r) {
			chunk = r;
			break;
		}
	}
	assert.ok(chunk && chunk.length >= 2 * 16000);
});

test("chunker hard-cuts at the maximum and loses no samples", () => {
	const c = new PcmChunker({ minSec: 2, maxSec: 4 });
	let total = 0;
	let pushed = 0;
	let cuts = 0;
	for (let i = 0; i < frames(9); i++) {
		pushed += FRAME;
		const r = c.push(loud());
		if (r) {
			total += r.length;
			cuts++;
		}
	}
	const tail = c.flush();
	if (tail) total += tail.length;
	assert.ok(cuts >= 2);
	assert.equal(total, pushed);
});

test("flush drops a sliver under the minimum tail", () => {
	const c = new PcmChunker();
	c.push(new Int16Array(100));
	assert.equal(c.flush(), null);
});

test("wav header is valid", () => {
	const w = encodeWav(new Int16Array([1, -1, 2]));
	assert.equal(String.fromCharCode(...w.slice(0, 4)), "RIFF");
	assert.equal(w.length, 44 + 6);
	assert.equal(new DataView(w.buffer).getUint32(24, true), 16000);
});

test("joinTranscripts joins in order, skips empties, drops a seam echo", () => {
	assert.equal(joinTranscripts(["hello there", "", "  my friend "]), "hello there my friend");
	assert.equal(
		joinTranscripts(["we then compute the gradient", "compute the gradient and update"]),
		"we then compute the gradient and update",
	);
	assert.equal(joinTranscripts(["it was very", "very good"]), "it was very very good", "a single repeated word is kept");
	assert.equal(joinTranscripts(["a b c", "d e f"]), "a b c d e f");
	assert.equal(joinTranscripts([]), "");
});

test("preview text, replace and fallback", () => {
	const r = [[{ transcript: " hello " }], [{ transcript: "wor" }]];
	assert.equal(previewFromResults(r), "hello wor");
	assert.equal(settledText("hello wor", "Hello world."), "Hello world.", "Whisper replaces the preview");
	assert.equal(settledText("hello wor", "  "), "hello wor", "failed Whisper keeps the preview");
	assert.equal(settledText("", ""), "");
});

test("previewTail keeps the end, whole words", () => {
	assert.equal(previewTail("short"), "short");
	const t = previewTail("word ".repeat(60), 40);
	assert.ok(t.startsWith("…") && t.length <= 42 && t.endsWith("word"));
});
