import { startTranscribe, transcribeStatus } from "@/src/server";

export const dynamic = "force-dynamic";

/** Start reading this PDF's scanned pages with Claude (in the background). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const r = startTranscribe(id);
	return r.started ? Response.json({ status: transcribeStatus(id) }) : Response.json({ error: r.error }, { status: 409 });
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return Response.json({ status: transcribeStatus(id) });
}
