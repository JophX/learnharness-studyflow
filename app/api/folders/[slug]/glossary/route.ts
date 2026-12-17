import { courseGlossary, getFolder } from "@/src/server";

export const dynamic = "force-dynamic";

/** The course's Swedish-English glossary: each pair the documents give, with the sentence that defines it. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	if (!/^[a-z0-9-]+$/.test(slug) || !getFolder(slug)) return Response.json({ error: "That folder is gone (deleted or renamed). Pick a folder from the sidebar." }, { status: 404 });
	return Response.json({ entries: courseGlossary(slug) });
}
