import { recordReading } from "@/src/server";

export const dynamic = "force-dynamic";

/** The reader reports where it is: { section }. Today's "Pick up reading" opens the document there. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const body = (await req.json().catch(() => ({}))) as { section?: unknown };
	if (typeof body.section !== "string" || body.section.length > 100) return Response.json({ error: "No section." }, { status: 400 });
	const place = recordReading((await params).id, body.section);
	return place ? Response.json({ place }) : Response.json({ error: "That document or page is gone. Reload the folder page and open it again." }, { status: 404 });
}
