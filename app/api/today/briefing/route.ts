import { readBriefing } from "@/src/server/summaries";

export const dynamic = "force-dynamic";

/** The Today briefing: the cached one at once, never a model call on the request. `refreshing` says a newer one may follow. */
export async function GET() {
	return Response.json(readBriefing());
}
