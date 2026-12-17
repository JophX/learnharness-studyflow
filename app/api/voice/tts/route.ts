import { handleTts } from "@/src/server/tts-route";

export const dynamic = "force-dynamic";

export const POST = (req: Request) => handleTts(req);
