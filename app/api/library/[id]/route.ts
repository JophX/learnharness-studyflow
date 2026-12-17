import { deleteDoc, readerPayload, updateDoc } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const payload = readerPayload((await params).id);
	return payload ? Response.json(payload) : Response.json({ error: "That document is gone (deleted?). Reload the folder page." }, { status: 404 });
}

/** Rename, move to another folder, or correct the language. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; folder?: unknown; lang?: unknown; role?: unknown };
	try {
		const doc = updateDoc((await params).id, {
			...(typeof body.title === "string" ? { title: body.title } : {}),
			...(typeof body.folder === "string" ? { folder: body.folder } : {}),
			...(typeof body.role === "string" ? { role: body.role as never } : {}),
			...(body.lang === "en" || body.lang === "sv" ? { lang: body.lang } : {}),
		});
		return doc ? Response.json({ doc }) : Response.json({ error: "That document is gone (deleted?). Reload the folder page." }, { status: 404 });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	return deleteDoc((await params).id) ? Response.json({ ok: true }) : Response.json({ error: "That document is gone (deleted?). Reload the folder page." }, { status: 404 });
}
