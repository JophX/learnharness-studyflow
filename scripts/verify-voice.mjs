// Standalone check of read-aloud (speechSynthesis) and dictation (webkitSpeechRecognition) in the
// installed Edge, against the running dev server. Not part of the app; run with tsx so the pure
// TS helper can be imported:
//   node node_modules/tsx/dist/cli.mjs scripts/verify-voice.mjs [headless|headed] [voices,speak,dictate,bare]
import { readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pickVoice } from "../lib/speech-text.ts";

const mode = process.argv[2] === "headed" ? "headed" : "headless";
const sections = new Set((process.argv[3] ?? "voices,speak,dictate,bare").split(","));
const BASE = process.env.VOICE_BASE ?? "http://localhost:3217/graph";
const SCRATCH = process.env.VOICE_SCRATCH ?? path.join(homedir(), "AppData", "Local", "Temp", "claude", "53adf887498a548c", "2ad553c3-fcf1-4c40-8e52-d667e329b27b", "scratchpad", "voice");
const WAV = path.join(SCRATCH, "dictation-test.wav");

const npx = path.join(homedir(), "AppData", "Local", "npm-cache", "_npx");
const core = readdirSync(npx).map((d) => path.join(npx, d, "node_modules", "playwright-core", "index.mjs")).find(existsSync);
if (!core) throw new Error("playwright-core not found in the npx cache");
const { chromium } = await import(pathToFileURL(core).href);
if (!existsSync(WAV)) throw new Error(`missing ${WAV}`);

const log = (k, v) => console.log(`[${mode}] ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
const browser = await chromium.launch({
	channel: "msedge",
	headless: mode === "headless",
	args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${WAV}`],
});
log("browser", browser.version());
try {
	const ctx = await browser.newContext({ permissions: ["microphone"] });
	const page = await ctx.newPage();
	const consoleMsgs = [];
	page.on("console", (m) => consoleMsgs.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
	page.on("pageerror", (e) => consoleMsgs.push(`pageerror: ${e.message}`.slice(0, 300)));
	await page.goto(BASE, { waitUntil: "domcontentloaded" });
	await page.waitForTimeout(1500);

	if (sections.has("voices") || sections.has("speak")) {
		const voices = await page.evaluate(
			() =>
				new Promise((resolve) => {
					// Edge fills the list ~0.5 s late (first voiceschanged may be empty): poll up to 10 s.
					const synth = window.speechSynthesis;
					let n = 0;
					const t = setInterval(() => {
						if (synth.getVoices().length || ++n > 40) {
							clearInterval(t);
							resolve(synth.getVoices().map((v) => ({ name: v.name, lang: v.lang, default: v.default, local: v.localService })));
						}
					}, 250);
				}),
		);
		log("voice count", voices.length);
		const interesting = voices.filter((v) => /^(en|sv)/i.test(v.lang));
		log("en/sv voices", interesting.map((v) => `${v.name} [${v.lang}]${v.default ? " default" : ""}`));
		log("natural/online voices", voices.filter((v) => /natural|online/i.test(v.name)).length);
		log("pickVoice en", pickVoice(voices, "en")?.name ?? null);
		log("pickVoice sv", pickVoice(voices, "sv")?.name ?? null);

		if (sections.has("speak")) {
			for (const [lang, text] of [["en", "The eigenvalue of a matrix tells how much its eigenvector is stretched."], ["sv", "Egenvärdet talar om hur mycket egenvektorn sträcks."]]) {
				const v = pickVoice(voices, lang);
				const r = await page.evaluate(
					({ text, voiceName, lang }) =>
						new Promise((resolve) => {
							const synth = window.speechSynthesis;
							const u = new SpeechSynthesisUtterance(text);
							const voice = synth.getVoices().find((x) => x.name === voiceName);
							if (voice) u.voice = voice;
							u.lang = voice?.lang ?? lang;
							const t0 = performance.now();
							const ev = { start: null, end: null, error: null };
							u.onstart = () => (ev.start = Math.round(performance.now() - t0));
							u.onend = () => { ev.end = Math.round(performance.now() - t0); resolve(ev); };
							u.onerror = (e) => { ev.error = e.error; resolve(ev); };
							window.__u = u; // keep alive (Chromium GC quirk)
							synth.speak(u);
							setTimeout(() => resolve({ ...ev, timeout: true }), 20000);
						}),
					{ text, voiceName: v?.name ?? null, lang },
				);
				log(`utterance ${lang} (${v?.name})`, r);
			}
		}
	}

	if (sections.has("dictate")) {
		await page.goto(BASE, { waitUntil: "domcontentloaded" });
		await page.waitForTimeout(2000);
		const hasRec = await page.evaluate(() => !!(window.SpeechRecognition || window.webkitSpeechRecognition));
		log("SpeechRecognition present", hasRec);
		const btn = page.locator('[data-testid="dictation-toggle"]').first();
		await btn.waitFor({ timeout: 15000 });
		const ta = page.locator("[contenteditable]").first();
		log("composer before", await ta.innerText());
		await btn.click();
		await page.waitForTimeout(1000);
		log("bar after click", await page.locator('[data-testid="dictation-bar"]').count());
		await page.waitForTimeout(8000);
		const meterBefore = await page.locator('[data-testid="dictation-meter"] span').evaluateAll((els) => els.map((e) => e.style.height).join(","));
		log("meter heights", meterBefore.slice(-120));
		await page.locator('[data-testid="dictation-toggle"]').first().click();
		await page.waitForTimeout(5000);
		log("composer after", await ta.innerText());
		log("button label after", (await page.locator('[data-testid="dictation-toggle"]').first().innerText()).trim());
	}

	// App-logic check independent of the browser's cloud service: a mock recognizer that emits one final
	// per start, ends itself after 2 s (as Chromium does after silence) and ends on stop(). The app must
	// restart it, collect both finals, and flush them once into the composer at the end.
	if (sections.has("mock")) {
		const mp = await ctx.newPage();
		await mp.addInitScript(() => {
			window.__recLog = [];
			class Mock {
				constructor() { this.n = 0; }
				start() {
					window.__recLog.push(`start lang=${this.lang} continuous=${this.continuous} interim=${this.interimResults}`);
					this.onstart?.();
					this.t1 = setTimeout(() => this.emit(`final number ${++window.__recN}`), 700);
					this.t2 = setTimeout(() => this.end(), 2000);
				}
				emit(text) {
					const r = [{ transcript: text }]; r.isFinal = true;
					this.onresult?.({ resultIndex: 0, results: [r] });
				}
				end() { clearTimeout(this.t1); clearTimeout(this.t2); window.__recLog.push("end"); this.onend?.(); }
				stop() { window.__recLog.push("stop"); setTimeout(() => this.end(), 100); }
				abort() { window.__recLog.push("abort"); clearTimeout(this.t1); clearTimeout(this.t2); }
			}
			window.__recN = 0;
			window.webkitSpeechRecognition = Mock;
			delete window.SpeechRecognition;
		});
		await mp.goto(BASE, { waitUntil: "domcontentloaded" });
		const mbtn = mp.locator('[data-testid="dictation-toggle"]').first();
		await mbtn.waitFor({ timeout: 15000 });
		await mbtn.click();
		await mp.waitForTimeout(5000);
		const midRun = await mp.locator("[contenteditable]").first().innerText();
		await mp.locator('[data-testid="dictation-toggle"]').first().click();
		await mp.waitForTimeout(1500);
		log("mock: composer mid-run (must be empty: deferred)", midRun);
		log("mock: composer after stop", await mp.locator("[contenteditable]").first().innerText());
		log("mock: engine log", await mp.evaluate(() => window.__recLog));
		log("mock: error shown", (await mp.locator('[data-testid="dictation-toggle"]').first().innerText()).trim());
		await mp.close();
	}

	if (sections.has("bare")) {
		await page.goto(BASE, { waitUntil: "domcontentloaded" });
		const r = await page.evaluate(
			() =>
				new Promise((resolve) => {
					const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
					if (!Ctor) return resolve({ error: "no ctor" });
					const rec = new Ctor();
					rec.continuous = true;
					rec.interimResults = false;
					rec.lang = "en-US";
					const out = { events: [], finals: [], errors: [] };
					const t0 = performance.now();
					const mark = (n) => out.events.push(`${n}@${Math.round(performance.now() - t0)}`);
					rec.onstart = () => mark("start");
					rec.onaudiostart = () => mark("audiostart");
					rec.onsoundstart = () => mark("soundstart");
					rec.onspeechstart = () => mark("speechstart");
					rec.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) out.finals.push(e.results[i][0].transcript); mark("result"); };
					rec.onerror = (e) => { out.errors.push(e.error + (e.message ? `: ${e.message}` : "")); mark("error"); };
					rec.onend = () => { mark("end"); resolve(out); };
					rec.start();
					setTimeout(() => rec.stop(), 9000);
					setTimeout(() => resolve({ ...out, timeout: true }), 20000);
				}),
		);
		log("bare webkitSpeechRecognition", r);
	}
	log("console (last 8)", consoleMsgs.slice(-8));
} finally {
	await browser.close();
}
