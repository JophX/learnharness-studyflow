import { conceptMapVersioned } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * The concept map: every concept with its cached position, regions from the meaning tree, and its links with their trust.
 * Served from a cache that lasts until the map's inputs change, with an ETag: a repeat visit sends If-None-Match and gets a 304.
 */
export async function GET(req: Request) {
	const { etag, body } = await conceptMapVersioned();
	const headers = { ETag: etag, "Cache-Control": "no-cache" };
	if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
	return new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
}
