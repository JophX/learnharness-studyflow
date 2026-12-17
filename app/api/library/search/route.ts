import { searchLibrary } from "@/src/server";

export const dynamic = "force-dynamic";

/** ?q= -> every document section that speaks of it (inflections and the idea's other names too), best first. */
export async function GET(req: Request) {
	const q = new URL(req.url).searchParams.get("q") ?? "";
	return Response.json(searchLibrary(q));
}
