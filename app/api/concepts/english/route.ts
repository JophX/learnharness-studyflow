import { englishConceptNames } from "@/src/server";

export const dynamic = "force-dynamic";

/** Concept name -> its English equivalent, for names taught in another language (rule 43). */
export async function GET() {
	return Response.json({ names: englishConceptNames() });
}
