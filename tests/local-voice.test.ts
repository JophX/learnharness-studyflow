import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const voice = await import("../src/server/voice.ts");
const status = voice.localVoiceStatus();
const skip = !status.installed && "local voices are not installed (install-voices.cmd)";

describe("local voices (Piper + Whisper)", { skip }, () => {
	after(() => voice.stopLocalVoices());

	it("lists the installed voices and model", () => {
		assert.ok(status.tts.some((t) => t.lang === "en"), JSON.stringify(status));
		assert.ok(status.tts.some((t) => t.lang === "sv"), JSON.stringify(status));
		assert.ok(status.stt, "a Whisper model");
	});

	it("speaks English and hears it back (Piper -> Whisper)", { timeout: 120_000 }, async () => {
		const wav = await voice.localSpeak("The eigenvalue tells us how much the eigenvector is stretched.", "en");
		assert.equal(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
		assert.ok(wav.length > 50_000, `${wav.length} bytes`);
		const heard = await voice.localTranscribe(wav, "en");
		assert.match(heard.text.toLowerCase(), /eigenvalue/);
		assert.match(heard.text.toLowerCase(), /stretched/);
	});

	it("speaks Swedish with the Swedish voice and hears most of it back", { timeout: 120_000 }, async () => {
		const wav = await voice.localSpeak("Systemet är stabilt om alla poler ligger i vänstra halvplanet.", "sv");
		const heard = await voice.localTranscribe(wav, "sv");
		assert.equal(heard.lang, "sv");
		// Piper's speech varies run to run (it samples), and one word can go ("pooler" for "poler"): count.
		const said = heard.text.toLowerCase();
		const got = ["systemet", "stabilt", "poler", "ligger", "vänstra"].filter((w) => said.includes(w));
		assert.ok(got.length >= 4, `${got.length} of 5 in: ${heard.text}`);
	});

	it("keeps Swedish speech Swedish when the dictation preference is English (detects among the allowed)", { timeout: 120_000 }, async () => {
		// The factory preference is "en"; forcing it made Whisper translate ("A mark describes ..."), measured 5 Nov.
		const wav = await voice.localSpeak("Ett egenvärde beskriver hur mycket matrisen sträcker ut egenvektorn. Systemet är stabilt om alla poler ligger i vänstra halvplanet.", "sv");
		const heard = await voice.localTranscribe(wav, "auto", ["en", "sv"]);
		assert.equal(heard.lang, "sv", heard.text);
		// Swedish words, not an English translation. Exact wording varies with CPU load
		// (a full-suite run heard "Systemets istabilt"), so count words instead of one phrase.
		const said = heard.text.toLowerCase();
		const swedish = ["matrisen", "poler", "systemet", "ligger", "alla", "beskriver", "hur mycket"].filter((w) => said.includes(w));
		assert.ok(swedish.length >= 4, `${swedish.length} Swedish words in: ${heard.text}`);
		assert.doesNotMatch(said, /\b(the|describes|matrix|stable)\b/, heard.text);
		const en = await voice.localTranscribe(await voice.localSpeak("The system is stable when every pole is in the left half plane.", "en"), "auto", ["en", "sv"]);
		assert.equal(en.lang, "en", en.text);
	});

	it("hears Swedish course words (KBLab's Swedish model when installed, else the course's terms as the prompt)", { timeout: 120_000 }, async () => {
		// Whisper small with neither heard "Över före insumkonen ... lappplatset transformerar" (5 Nov).
		// (Not "Laplacetransformera": Piper says "lapplasse", and KBLab's model writes what it hears.)
		const wav = await voice.localSpeak("Överföringsfunktionen avgör stabiliteten, och asymptotisk stabilitet kräver att alla poler har negativ realdel.", "sv");
		const heard = await voice.localTranscribe(wav, "auto", ["en", "sv"], { sv: ["överföringsfunktion", "laplacetransform", "differentialekvation", "återkoppling", "stabilitet"], en: ["gradient descent"] });
		assert.equal(heard.lang, "sv", heard.text);
		const said = heard.text.toLowerCase();
		assert.match(said, /överföringsfunktion/, heard.text);
		const got = ["stabilitet", "alla", "poler", "negativ", "realdel", "kräver"].filter((w) => said.includes(w));
		assert.ok(got.length >= 4, `${got.length} of 6 in: ${heard.text}`);
		assert.doesNotMatch(said, /gradient/, "never the other language's terms");
	});

	it("works offline by construction: the voice process refuses the network and holds no credentials", async () => {
		const health = await voice.localVoiceHealth();
		assert.equal(health.offline, true, "the audit hook refuses a lookup of a public name");
		if (fs.existsSync(path.join(voice.VOICE_DIR, "models", "whisper", "kb-small", "model.bin"))) assert.equal(health.whisper_sv, "kb-small");
		const env = voice.voiceEnv({ PATH: "x", SYSTEMROOT: "C:/Windows", OPENAI_API_KEY: "sk-test", GITHUB_TOKEN: "t", MY_SECRET: "s", HF_TOKEN: "h" });
		assert.deepEqual(Object.keys(env).filter((k) => /KEY|TOKEN|SECRET/.test(k)), [], "no credential reaches the voice process");
		assert.equal(env.PATH, "x");
		assert.equal(env.HF_HUB_OFFLINE, "1");
		// And it holds no connection to anywhere but this computer.
		if (process.platform === "win32") {
			const out = execFileSync("powershell", ["-NoProfile", "-Command", "$p = (Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -match 'voice_server' -and $_.CommandLine -match [regex]::Escape('" + String(process.pid) + "') }).ProcessId; if ($p) { Get-NetTCPConnection -OwningProcess $p -ErrorAction SilentlyContinue | Where-Object { $_.RemoteAddress -notin @('127.0.0.1','0.0.0.0','::','::1') } | ForEach-Object { $_.RemoteAddress } }; exit 0"], { encoding: "utf8" }).trim();
			assert.equal(out, "", `remote connections: ${out}`);
		}
	});

	it("leaves no voice server behind when stopped (the venv launcher and the real interpreter)", async () => {
		voice.stopLocalVoices();
		await new Promise((r) => setTimeout(r, 1500));
		if (process.platform !== "win32") return;
		const out = execFileSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -match 'voice_server' -and $_.CommandLine -match [regex]::Escape('" + String(process.pid) + "') }).Count"], { encoding: "utf8" }).trim();
		assert.equal(Number(out || 0), 0, "voice_server.py still running");
	});
});
