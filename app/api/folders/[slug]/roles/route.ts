import { classifyUnsureRoles } from "@/src/server/doc-roles";

export const dynamic = "force-dynamic";

/** Ask the model for the role of the folder's documents no heuristic could place. */
export async function POST(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
	try {
		return Response.json(await classifyUnsureRoles((await params).slug));
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
