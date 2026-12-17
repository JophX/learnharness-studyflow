import { buildConceptTree } from "@/src/server";

export const dynamic = "force-dynamic";

/** The meaning tree (themes, topics, concepts, bridges), or { tree: null } until it has been built. */
export async function GET() {
	return Response.json({ tree: buildConceptTree() });
}
