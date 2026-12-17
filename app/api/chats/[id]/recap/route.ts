import { getChat } from "@/src/server";
import { finishRecap, readRecap } from "@/src/server/summaries";

export const dynamic = "force-dynamic";

/** The session's wrap-up: the cached one at once; a session that moved on and went quiet is recapped in the background. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json(readRecap(id));
}

/** Finish: write the recap now (answers at once; the write runs in the background). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	void finishRecap(id);
	return Response.json({ started: true });
}
