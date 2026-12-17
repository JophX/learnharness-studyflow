import { startDeepenFolder } from "@/src/server";

export const dynamic = "force-dynamic";

/** Deepen every document of the folder Claude has not read yet ({ all: true } re-reads them all). */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	const body = (await req.json().catch(() => ({}))) as { all?: unknown };
	const r = startDeepenFolder(slug, body.all === true);
	return r.error ? Response.json(r, { status: 400 }) : Response.json(r);
}
