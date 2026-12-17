import { movedToday } from "@/src/server/learner-model";

export const dynamic = "force-dynamic";

/** What moved today: ideas judged or reviewed, and those strengthened, as the learner model reads the ledger. Read only. */
export async function GET() {
	return Response.json(movedToday(new Date()));
}
