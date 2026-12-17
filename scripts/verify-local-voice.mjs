// End-to-end check of the local voices in a real browser (installed Edge), against a running app.
// Dictation: the fake microphone plays a WAV file (Chromium's --use-file-for-fake-audio-capture), the
// note editor's Dictate button records it, local Whisper transcribes it at stop, and the text must
// land in the note. Read aloud: the speaker button on a Swedish document must play Piper audio.
//   node scripts/verify-local-voice.mjs <base url> <wav file> <folder slug> <swedish doc id>
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [BASE = "http://127.0.0.1:3217", WAV, FOLDER = "reglerteknik", DOC] = process.argv.slice(2);
if (!WAV || !existsSync(WAV)) throw new Error(`missing WAV file: ${WAV}`);
const npx = path.join(homedir(), "AppData", "Local", "npm-cache", "_npx");
const core = readdirSync(npx).map((d) => path.join(npx, d, "node_modules", "playwright-core", "index.mjs")).find(existsSync);
if (!core) throw new Error("playwright-core not found in the npx cache");
const { chromium } = await import(pathToFileURL(core).href);
const log = (k, v) => console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);

const browser = await chromium.launch({
	channel: "msedge",
	headless: true,
	args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${WAV}`, "--autoplay-policy=no-user-gesture-required"],
});
try {
	const ctx = await browser.newContext({ permissions: ["microphone"] });
	await ctx.addInitScript(() => {
		window.__plays = [];
		const play = HTMLMediaElement.prototype.play;
		HTMLMediaElement.prototype.play = function () {
			window.__plays.push({ src: this.src.slice(0, 30), rate: this.playbackRate, at: Date.now() });
			return play.call(this);
		};
	});
	const page = await ctx.newPage();
	const voiceCalls = [];
	page.on("response", (r) => { if (r.url().includes("/api/voice/")) voiceCalls.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });

	// Dictation into a new note.
	await page.goto(`${BASE}/note/new?folder=${FOLDER}`);
	await page.waitForSelector('[data-testid="note-editor"]', { timeout: 60000 });
	const btn = page.locator('[data-testid="dictation-toggle"]').first();
	await btn.waitFor({ timeout: 15000 });
	await btn.click();
	await page.waitForTimeout(10000); // the WAV is ~8 s and loops
	await btn.click();
	const t0 = Date.now();
	await page.waitForFunction(() => (document.querySelector('[data-testid="note-text"]')?.value ?? "").trim().length > 0, null, { timeout: 90000 }).catch(() => {});
	log("dictated text", await page.locator('[data-testid="note-text"]').inputValue());
	log("dictation wait after stop (ms)", Date.now() - t0);
	const err = await page.locator('[data-testid="dictation-bar"]').innerText().catch(() => "");
	if (err) log("dictation bar", err.slice(0, 200));

	// Read aloud on the Swedish document.
	if (DOC) {
		await page.goto(`${BASE}/doc/${DOC}`);
		const ra = page.locator('[data-testid="read-aloud-toggle"]').first();
		await ra.waitFor({ timeout: 60000 });
		await page.waitForTimeout(1500); // the local voice list arrives with /api/voice
		log("read-aloud label", await ra.getAttribute("aria-label"));
		await ra.click();
		await page.waitForTimeout(12000);
		log("plays", await page.evaluate(() => window.__plays));
		log("read-aloud pressed", await ra.getAttribute("aria-pressed"));
		await ra.click().catch(() => {});
	}
	log("voice calls", voiceCalls);
} finally {
	await browser.close();
}
