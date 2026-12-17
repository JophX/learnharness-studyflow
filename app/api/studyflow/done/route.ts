import { markWorkDone } from "@/src/server";

export const dynamic = "force-dynamic";

/** Today's "Next due": mark that open StudyFlow item done, through the same write path the tutor uses: { taskId }. */
export async function POST(req: Request) {
	const b = (await req.json().catch(() => ({}))) as { taskId?: unknown };
	if (typeof b.taskId !== "string" || !b.taskId) return Response.json({ error: "Which item?" }, { status: 400 });
	try {
		return Response.json({ message: await markWorkDone({ taskId: b.taskId }) });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
