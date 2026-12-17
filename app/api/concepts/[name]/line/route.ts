import { readConceptLine, requestConceptLine } from "@/src/server/summaries";

export const dynamic = "force-dynamic";

/** The one line about a concept for this learner's course, from the cache. Reading never starts a model call. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
	return Response.json(readConceptLine(decodeURIComponent((await params).name)));
}

/** The learner stayed on the concept: write its line in the background (capped), cached by the material it is written from. */
export async function POST(_req: Request, { params }: { params: Promise<{ name: string }> }) {
	return Response.json(requestConceptLine(decodeURIComponent((await params).name)));
}
