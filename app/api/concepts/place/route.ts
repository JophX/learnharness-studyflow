import { placeConcept } from "@/src/server";

export const dynamic = "force-dynamic";

/** Put one idea in a topic by hand: { name, topic } (topic null hands it back to the automatic sort). Later sorting keeps it there. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { name?: unknown; topic?: unknown };
	if (typeof body.name !== "string" || !body.name) return Response.json({ error: "name is the idea to move." }, { status: 400 });
	if (body.topic !== null && typeof body.topic !== "string") return Response.json({ error: "topic is a topic id, or null." }, { status: 400 });
	if (!placeConcept(body.name, body.topic as string | null)) return Response.json({ error: "No such topic." }, { status: 404 });
	return Response.json({ ok: true });
}
