import { dictationVocabulary, localTranscribe } from "@/src/server";

export const dynamic = "force-dynamic";

const MAX_BYTES = 25 * 1024 * 1024; // under the proxy body limit (next.config.ts)

/** Raw audio (what the browser recorded) -> { text } from the local Whisper model. ?lang=sv|en|auto&allow=sv,en&folder=<slug>
 *  Whisper is told the library's own terms (the folder's, when the page is in one). */
export async function POST(req: Request) {
	const params = new URL(req.url).searchParams;
	const lang = (params.get("lang") ?? "auto").slice(0, 4).toLowerCase();
	const allow = (params.get("allow") ?? "").split(",").map((a) => a.trim().toLowerCase().slice(0, 3)).filter(Boolean).slice(0, 8);
	const audio = new Uint8Array(await req.arrayBuffer());
	if (audio.length < 100) return Response.json({ error: "No audio." }, { status: 400 });
	if (audio.length > MAX_BYTES) return Response.json({ error: "Recording too long (over 25 MB)." }, { status: 413 });
	try {
		let vocabulary = {};
		try {
			vocabulary = dictationVocabulary({ folder: params.get("folder"), doc: params.get("doc") });
		} catch {} // dictation works without it
		return Response.json(await localTranscribe(audio, lang, allow, vocabulary));
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
	}
}
