import { reviewQueue } from "@/src/server";
import { handleReviewPost } from "@/src/server/review-request";

export const dynamic = "force-dynamic";

/** The review queue, from evidence: what is due (and why), what fades within a week, and what is fading but no longer relevant. */
export async function GET(req: Request) {
	const q = new URL(req.url).searchParams;
	const folder = q.get("folder") ?? undefined;
	const doc = q.get("doc") ?? undefined;
	return Response.json(reviewQueue(folder || undefined, new Date(), doc || undefined));
}

/** { name, grade: 1..4 } grades a recall of a concept that has a card; { name, claim: true } records "I know this" as a claim; { name, keep: true } keeps a fading concept fresh; { name, fade: true } lets it fade to a summary. */
export async function POST(req: Request) {
	const { status, json } = await handleReviewPost((await req.json().catch(() => ({}))) as Parameters<typeof handleReviewPost>[0]);
	return Response.json(json, { status });
}
