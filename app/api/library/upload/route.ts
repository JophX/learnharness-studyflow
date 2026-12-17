import { getChat } from "@/src/server";
import { appendChunk, finishUpload, MAX_CHUNK_BYTES, startUpload, UploadError, uploadStatus } from "@/src/server/uploads";

export const dynamic = "force-dynamic";

const fail = (e: unknown): Response => {
	if (e instanceof UploadError) return Response.json({ error: e.message, ...(e.offset === undefined ? {} : { offset: e.offset }) }, { status: e.status });
	return Response.json({ error: "The upload failed on the app's side. Add the file again; nothing half-finished was kept." }, { status: 500 });
};

/** Where an upload stands: ?id=<upload id> gives {offset, size}, so a dropped connection resumes from the offset. */
export async function GET(req: Request) {
	const s = uploadStatus(new URL(req.url).searchParams.get("id") ?? "");
	return s ? Response.json(s) : Response.json({ error: "This upload expired or does not exist. Add the file again." }, { status: 404 });
}

/** POST ?op=start (JSON {folder | chatId, name, size}) begins an upload; POST ?op=finish&id= imports the complete file. */
export async function POST(req: Request) {
	const url = new URL(req.url);
	try {
		if (url.searchParams.get("op") === "finish") return Response.json(await finishUpload(url.searchParams.get("id") ?? ""));
		const body = (await req.json().catch(() => ({}))) as { folder?: unknown; chatId?: unknown; purpose?: unknown; name?: unknown; size?: unknown };
		let folder = typeof body.folder === "string" ? body.folder.trim() : "";
		if (typeof body.chatId === "string") {
			const chat = getChat(body.chatId);
			if (!chat) throw new UploadError("This session no longer exists. Open it again from the sidebar.", 404);
			if (!chat.folder) throw new UploadError("This session has no course folder to put files in. Open it from a course folder.", 400);
			folder = chat.folder;
		}
		return Response.json(startUpload({ folder, name: String(body.name ?? ""), size: Number(body.size), ...(body.purpose === "notes" ? { purpose: "notes" as const } : {}) }));
	} catch (e) {
		return fail(e);
	}
}

/** PUT ?id=&offset= with one raw chunk as the body. Never more than MAX_CHUNK_BYTES, and never accepted short: a cut-off chunk is refused. */
export async function PUT(req: Request) {
	const url = new URL(req.url);
	try {
		const declared = Number(req.headers.get("content-length"));
		if (declared > MAX_CHUNK_BYTES) {
			// Why swallowed: we are already refusing this request with a 413; failing to cancel the oversized body stream changes nothing the caller sees.
			void req.body?.cancel().catch(() => undefined);
			throw new UploadError("That chunk is bigger than the app accepts. Add the file again.", 413);
		}
		let bytes: Uint8Array;
		try { bytes = new Uint8Array(await req.arrayBuffer()); } catch { throw new UploadError("The chunk did not arrive in full; it will be sent again.", 400); }
		if (bytes.byteLength > MAX_CHUNK_BYTES) throw new UploadError("That chunk is bigger than the app accepts. Add the file again.", 413);
		if (Number.isFinite(declared) && declared > 0 && bytes.byteLength !== declared) throw new UploadError("The chunk was cut off on the way; it will be sent again.", 400);
		return Response.json(appendChunk(url.searchParams.get("id") ?? "", Number(url.searchParams.get("offset")), bytes));
	} catch (e) {
		return fail(e);
	}
}
