/**
 * POST /api/learner-backfill: the one-shot back-fill of 12 Nov 2026 (src/server/learner-backfill.ts). Runs the material connect step
 * for MATRIS and Performance Programming and keeps what the learner said of MATRIS in the Computer Graphics check, through the app's
 * own code paths. Idempotent: a step that ran is skipped; ?force=1 runs every step again (connecting and claims write nothing twice).
 * GET: which steps ran and what Profile shows for the two courses now, without writing anything.
 */
import { listChats } from "@/src/server";
import { backfill1112, backfillState } from "@/src/server/learner-backfill";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	const force = new URL(req.url).searchParams.get("force") === "1";
	try {
		return Response.json(await backfill1112({ force, sessions: listChats() }));
	} catch (e) {
		return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
}

export async function GET() {
	return Response.json(backfillState(listChats()));
}
