import { listDocs, readingPlaces } from "@/src/server";

export const dynamic = "force-dynamic";

/** The library's documents, all or one folder's, and where you stopped reading each. Files are added through /api/library/upload (chunked, resumable). */
export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder") ?? undefined;
	const docs = listDocs(folder || undefined);
	const places = readingPlaces();
	return Response.json({ docs, reading: Object.fromEntries(docs.filter((d) => places[d.id]).map((d) => [d.id, places[d.id]])) });
}
