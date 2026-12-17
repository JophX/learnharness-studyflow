import { getChat } from "@/src/server";
import { IMAGE_TOO_BIG, ImageError, MAX_IMAGE_BYTES, readChatImage, saveChatImage } from "@/src/server/chat-images";

export const dynamic = "force-dynamic";

/** POST ?chatId=&name= with the raw image bytes as the body. Replies {path, name}; refuses over 10 MB or a non-image. */
export async function POST(req: Request) {
	const q = new URL(req.url).searchParams;
	try {
		const chatId = q.get("chatId") ?? "";
		if (!getChat(chatId)) throw new ImageError("This session no longer exists. Open it again from the sidebar.", 404);
		if (Number(req.headers.get("content-length")) > MAX_IMAGE_BYTES) {
			void req.body?.cancel().catch(() => undefined);
			throw new ImageError(IMAGE_TOO_BIG, 413);
		}
		return Response.json(saveChatImage({ chatId, name: q.get("name") ?? "", bytes: new Uint8Array(await req.arrayBuffer()) }));
	} catch (e) {
		if (e instanceof ImageError) return Response.json({ error: e.message }, { status: e.status });
		return Response.json({ error: "The image could not be saved on the app's side. Add it again." }, { status: 500 });
	}
}

/** GET ?chatId=&name= serves one attached image, for the thumbnail chip. */
export async function GET(req: Request) {
	const q = new URL(req.url).searchParams;
	const img = readChatImage(q.get("chatId") ?? "", q.get("name") ?? "");
	return img ? new Response(new Uint8Array(img.bytes), { headers: { "content-type": img.mime, "cache-control": "private, max-age=3600" } }) : new Response("Not found", { status: 404 });
}
