import { deepenPrompt, parseDeepenReply, saveDeepen } from "@/src/server";

export const dynamic = "force-dynamic";

/** The copy-paste fallback: the prompt to paste into any chat that has the course open. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	try {
		return Response.json({ prompt: deepenPrompt((await params).id, true) });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 404 });
	}
}

/** The pasted reply: parsed, checked and saved like Claude's own answer. dryRun previews it. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const body = (await req.json().catch(() => ({}))) as { text?: unknown; dryRun?: unknown };
	if (typeof body.text !== "string" || !body.text.trim()) return Response.json({ error: "Nothing pasted. Paste the reply into the box first, then send it." }, { status: 400 });
	try {
		const answer = parseDeepenReply(body.text);
		if (body.dryRun === true) return Response.json({ preview: { concepts: answer.concepts.length, links: answer.links.length } });
		return Response.json({ saved: saveDeepen((await params).id, answer, "paste") });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
