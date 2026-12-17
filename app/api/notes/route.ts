import { saveNote } from "@/src/server";

export const dynamic = "force-dynamic";

/** Create or update a note: { id?, folder, title, text }. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { id?: unknown; folder?: unknown; title?: unknown; text?: unknown };
	if (typeof body.folder !== "string" || !body.folder.trim()) return Response.json({ error: "A note needs a folder." }, { status: 400 });
	try {
		const doc = saveNote({ ...(typeof body.id === "string" ? { id: body.id } : {}), folder: body.folder, title: typeof body.title === "string" ? body.title : "", text: typeof body.text === "string" ? body.text : "" });
		return Response.json({ doc });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
