import { learningPath } from "@/src/server";

export const dynamic = "force-dynamic";

/** Everything a concept needs, in study order, across courses: where to read each step and why it is needed. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
	const { name } = await params;
	const path = learningPath(decodeURIComponent(name));
	return path ? Response.json(path) : Response.json({ error: "No such concept in your library yet." }, { status: 404 });
}
