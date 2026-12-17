// Measures read-aloud latency: node node_modules/tsx/dist/cli.mjs scripts/bench-tts.ts [cpu|dml|auto|piper]
import { loadRealKokoro } from "../src/server/kokoro.ts";
import { localSpeak } from "../src/server/voice.ts";

const mode = process.argv[2] ?? "auto";
const FIRST = "Photosynthesis is how plants turn light into sugar.";
const FIRST_SHORT = "Photosynthesis is how plants turn light";
const LONG = "Plants capture light with chlorophyll, and the energy drives a chain of reactions that fixes carbon dioxide into glucose while releasing oxygen as a by-product.";
const secs = (w: Uint8Array) => {
	const v = new DataView(w.buffer, w.byteOffset, w.byteLength);
	return (w.length - 44) / (v.getUint32(28, true) || 1); // data bytes / byte rate
};
const ms = (t: number) => Math.round(performance.now() - t);

async function time(label: string, f: (t: string) => Promise<Uint8Array>, texts: string[]) {
	for (const t of texts) {
		const s = performance.now();
		const w = await f(t);
		const d = ms(s);
		console.log(`${label}: ${d} ms for ${secs(w).toFixed(1)} s audio, RTF ${(d / 1000 / secs(w)).toFixed(2)} (${t.split(" ").length} words)`);
	}
}

if (mode === "piper") {
	let s = performance.now();
	await localSpeak("Hello.", "en", 1);
	console.log("piper cold (server+model):", ms(s), "ms");
	await time("piper", (t) => localSpeak(t, "en", 1), [FIRST, FIRST, LONG, FIRST_SHORT]);
} else {
	if (mode !== "auto") process.env.KOKORO_DEVICE = mode;
	const s = performance.now();
	const e = await loadRealKokoro();
	console.log(`kokoro[${mode}] load:`, ms(s), "ms");
	const s2 = performance.now();
	const w0 = await e.generate(FIRST, "af_heart");
	console.log("first generate after load:", ms(s2), "ms; total cold to first audio:", ms(s), "ms");
	const MIX = ["Force equals mass times acceleration.", "A heavier body needs more force to speed up.", "Why does the derivative of x squared equal two x?", "When a plant absorbs light, chlorophyll passes the energy on", "It also releases oxygen.", "Newton, Joule, and Watt are all units named after people.", "The mitochondria produce most of the cell's ATP."];
	await time(`kokoro[${mode}] varied`, (t) => e.generate(t, "af_heart"), [...MIX, ...MIX, FIRST, FIRST_SHORT, LONG]);
	console.log("rss MB", Math.round(process.memoryUsage().rss / 1e6));
	await e.dispose();
}
process.exit(0);
