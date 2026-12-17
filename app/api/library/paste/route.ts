import { addPasted } from "@/src/server/library";
import { materialArrived } from "@/src/server/material/pipeline";

export const dynamic = "force-dynamic";

/** Pasted text or a pasted page's source as a document: { folder, title?, text }. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { folder?: string; title?: string; text?: string } | null;
	const folder = String(body?.folder ?? "").trim();
	if (!folder) return Response.json({ error: "No folder to put the text in. Open a course folder and paste it there." }, { status: 400 });
	try {
		const doc = await addPasted({ folder, ...(body?.title ? { title: body.title } : {}), text: String(body?.text ?? "") });
		materialArrived(doc.folder, "paste", { docs: [doc.id] });
		return Response.json({ doc });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
