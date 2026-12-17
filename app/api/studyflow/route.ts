import { flushOutbox, flushSyncs, pendingUpdates, resolveRefused, studyflowSettings, studyflowToday } from "@/src/server";

export const dynamic = "force-dynamic";

/** Today's plan from StudyFlow (cached two minutes; ?fresh=1 re-reads), with every update not yet in StudyFlow. */
export async function GET(req: Request) {
	const fresh = new URL(req.url).searchParams.get("fresh") === "1";
	const today = await studyflowToday(fresh);
	const { waiting, refused } = pendingUpdates();
	return Response.json({
		...today, execUrl: studyflowSettings().execUrl ?? null,
		pending: waiting.map((w) => ({ id: w.id, queue: w.queue, label: w.label, tries: w.tries, lastError: w.why, state: w.state, ...(w.course ? { course: w.course } : {}) })),
		refused: refused.map((r) => ({ id: r.id, queue: r.queue, label: r.label, why: r.why, ...(r.course ? { course: r.course } : {}) })),
	});
}

/** Send what is waiting now; or { retry | drop: id, queue } for an update StudyFlow refused. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { retry?: unknown; drop?: unknown; queue?: unknown };
	const queue = body.queue === "sync" ? "sync" : "outbox";
	if (typeof body.retry === "string") return Response.json({ ok: await resolveRefused(queue, body.retry, "retry") });
	if (typeof body.drop === "string") return Response.json({ ok: await resolveRefused(queue, body.drop, "drop") });
	const sent = await flushOutbox();
	const syncs = await flushSyncs();
	const { waiting } = pendingUpdates();
	return Response.json({ sent, syncs, pending: waiting.length });
}
