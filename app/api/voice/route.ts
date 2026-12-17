import { keyValue, localVoiceStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** Which local voices are installed: Piper languages for read aloud, a Whisper size for dictation;
 *  and whether a Deepgram key is set (a yes/no only: the key itself never leaves the server). */
export async function GET() {
	return Response.json({ ...localVoiceStatus(), deepgram: keyValue("DEEPGRAM_API_KEY") !== undefined });
}
