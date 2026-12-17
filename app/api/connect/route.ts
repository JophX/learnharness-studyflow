import { connectionRoute } from "@/src/server";

export const dynamic = "force-dynamic";

/** ?a=&b= -> why two concepts connect: the route through the typed links, each hop with its reason. */
export async function GET(req: Request) {
	const p = new URL(req.url).searchParams;
	const a = p.get("a")?.trim() ?? "";
	const b = p.get("b")?.trim() ?? "";
	if (!a || !b) return Response.json({ error: "Give two concepts, ?a=&b=" }, { status: 400 });
	const route = connectionRoute(a, b);
	// No route is an answer, not a failure: 200 with the reason (a 404 would read as a broken page in the console).
	return route ? Response.json(route) : Response.json({ none: true, error: `No route between "${a}" and "${b}" in your library yet.` });
}
