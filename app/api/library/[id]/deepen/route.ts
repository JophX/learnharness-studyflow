import { deepenStatus, startDeepen } from "@/src/server";

export const dynamic = "force-dynamic";

/** "Deepen with Claude": runs in the background on the configured model. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const r = startDeepen((await params).id);
	return r.started ? Response.json({ started: true }) : Response.json({ error: r.error }, { status: r.error === "Already running." ? 409 : 400 });
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	return Response.json({ status: deepenStatus((await params).id) });
}
