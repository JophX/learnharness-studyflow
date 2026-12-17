import { chooseEngine } from "../../lib/kokoro-route";
import { kokoro, KokoroBusyError } from "./kokoro";
import { readSettings } from "../store/settings";
import { localSpeak } from "./voice";

/** The Natural voice setting (default off); read per request so a toggle needs no restart. */
const naturalVoiceOn = () => {
	try {
		return readSettings()?.general?.naturalVoice === true;
	} catch {
		return false;
	}
};

export type Speakers = { enabled?: () => boolean; warm?: () => Promise<void>; kokoro: (text: string, voice?: string) => Promise<Uint8Array>; local: (text: string, lang: string, rate: number) => Promise<Uint8Array> };
const real: Speakers = { enabled: naturalVoiceOn, warm: () => kokoro.warm(), kokoro: (t, v) => kokoro.speak(t, v), local: localSpeak };

/** { text, lang, rate, voice?, engine? } -> audio/wav. English is read by Kokoro (native, server side); Swedish, engine "existing" and any Kokoro failure use the local Piper voice. */
export async function handleTts(req: Request, speakers: Speakers = real) {
	const body = (await req.json().catch(() => ({}))) as { text?: unknown; lang?: unknown; rate?: unknown; voice?: unknown; engine?: unknown; warm?: unknown };
	const natural = speakers.enabled ? speakers.enabled() : true; // injected test speakers are always on
	if (body.warm === true) {
		// Preload only: the model is loaded (or kept loaded) and no audio is made. Answers at once; loading goes on in the background.
		if (natural && speakers.warm) void speakers.warm(); // setting off: the runner is never loaded
		return new Response(null, { status: 204 });
	}
	const text = typeof body.text === "string" ? body.text.trim().slice(0, 4000) : "";
	if (!text) return Response.json({ error: "No text." }, { status: 400 });
	const lang = typeof body.lang === "string" ? body.lang.slice(0, 2).toLowerCase() : "en";
	const rate = typeof body.rate === "number" && Number.isFinite(body.rate) ? body.rate : 1;
	const voice = typeof body.voice === "string" ? body.voice : undefined;
	const headers: Record<string, string> = { "content-type": "audio/wav", "cache-control": "no-store" };
	try {
		if (natural && body.engine !== "existing" && chooseEngine(lang, "unknown") === "kokoro") {
			try {
				return new Response((await speakers.kokoro(text, voice)) as unknown as BodyInit, { headers: { ...headers, "x-engine": "kokoro" } });
			} catch (e) {
				// Kokoro could not run (or the PC is short of memory): the existing engine answers this request
				if (e instanceof KokoroBusyError) {
					headers["x-kokoro-busy"] = "1";
				}
			}
		}
		return new Response((await speakers.local(text, lang, rate)) as unknown as BodyInit, { headers: { ...headers, "x-engine": "existing" } });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
	}
}

