import { ensureFolder, getFolder, listFolders } from "@/src/server";

/** Every folder, for the sidebar's tree. */
export async function GET() {
	return Response.json({ folders: listFolders() });
}

/** Create an empty folder. An existing title returns that folder. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { title?: unknown } | null;
	const title = typeof body?.title === "string" ? body.title.trim() : "";
	if (!title) return Response.json({ error: "title must be a non-empty string" }, { status: 400 });
	return Response.json({ folder: getFolder(ensureFolder(title)) });
}
