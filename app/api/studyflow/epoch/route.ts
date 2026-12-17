import { checkStudyflowEpoch } from "@/src/server";

export const dynamic = "force-dynamic";

/** Did StudyFlow change since the last look? Reads its data epoch at most once per 25 s; a change drops the caches and refreshes open views. */
export async function GET() {
	return Response.json({ changed: await checkStudyflowEpoch() });
}
