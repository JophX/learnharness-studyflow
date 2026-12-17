import { conceptPayload } from "@/src/server";
import { recapLines } from "@/src/server/summaries";

export const dynamic = "force-dynamic";

/** One concept's atlas: everywhere it lives, its typed links, the path to it. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
	const payload = conceptPayload(decodeURIComponent((await params).name));
	if (!payload) return Response.json({ error: "No such concept." }, { status: 404 });
	// Where you met it: each session carries its one-line wrap-up, when it has one.
	const recaps = recapLines();
	return Response.json({ ...payload, concept: { ...payload.concept, sessions: payload.concept.sessions.map((s) => (recaps[s.id] ? { ...s, recap: recaps[s.id] } : s)) } });
}
