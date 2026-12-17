import { studyNextQuick } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * What to study next, with the reasons: from what StudyFlow has coming up and what is missing underneath it.
 * Never waits for StudyFlow (about 7 s): its last read answers; `stale` says a fresh read is under way (ask again in
 * a few seconds), `pending` that there is no read yet.
 */
export async function GET() {
	return Response.json(await studyNextQuick(6));
}
