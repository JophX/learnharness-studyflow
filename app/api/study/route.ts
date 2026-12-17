import { finishSessionSync, finishStudySession, sessionProgress, studiedInStudyflow, studySessions, undoSessionTicks } from "@/src/server";
import { finishRecap } from "@/src/server/summaries";
import { measureOpenSession } from "@/src/server/study-time";

export const dynamic = "force-dynamic";

/** Study sessions finished since a time (default: today), and the minutes studied in StudyFlow itself (counted once). */
export async function GET(req: Request) {
	const q = new URL(req.url).searchParams;
	// ?folder&chat&minutes: what this session got done, for the Finish dialog.
	if (q.get("folder") && q.get("chat")) return Response.json({ summary: sessionProgress(q.get("folder")!, q.get("chat")!, Math.max(0, Number(q.get("minutes")) || 0)), engagedMin: measureOpenSession(q.get("chat")!)?.uncreditedMin ?? 0 });
	const since = q.get("since");
	const start = new Date();
	start.setHours(0, 0, 0, 0);
	const from = since ?? start.toISOString();
	const studyflow = await studiedInStudyflow(from).catch(() => []);
	return Response.json({ sessions: studySessions(from), studyflow });
}

/** How long Finish waits for StudyFlow before answering; what is not through by then goes on in the background. */
const FINISH_WAIT_MS = 3_000;

/** Finish a study session: { minutes, label, folder?, doc?, chat?, studyflow? }. Or take back its ticks: { undo: sessionId }. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
	if (typeof body.undo === "string") return Response.json({ ok: await undoSessionTicks(body.undo) });
	const sf = body.studyflow as { taskId?: unknown; blockId?: unknown; course?: unknown; stepDone?: { courseId?: unknown; nodeId?: unknown }; blockDone?: unknown; taskDone?: unknown; reflection?: unknown } | undefined;
	try {
		const result = await finishStudySession({
			minutes: Number(body.minutes),
			label: typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 200) : "Study",
			...(typeof body.folder === "string" ? { folder: body.folder } : {}),
			...(typeof body.doc === "string" ? { doc: body.doc } : {}),
			...(typeof body.chat === "string" ? { chat: body.chat } : {}),
			...(sf ? { studyflow: {
				...(typeof sf.taskId === "string" ? { taskId: sf.taskId } : {}),
				...(typeof sf.blockId === "string" ? { blockId: sf.blockId } : {}),
				...(typeof sf.course === "string" ? { course: sf.course } : {}),
				...(sf.stepDone && typeof sf.stepDone.courseId === "string" && typeof sf.stepDone.nodeId === "string" ? { stepDone: { courseId: sf.stepDone.courseId, nodeId: sf.stepDone.nodeId } } : {}),
				...(sf.blockDone === true ? { blockDone: true } : {}),
				...(sf.taskDone === true ? { taskDone: true } : {}),
				...(sf.reflection === "flow" || sf.reflection === "stuck" ? { reflection: sf.reflection } : {}),
			} } : {}),
		}, { waitMs: FINISH_WAIT_MS });
		// B05/B06: engaged time, earned value and the sync to StudyFlow (queued; sent in the background). Never lets a failure here lose the finished session.
		const report = result.session.folder
			? await finishSessionSync({ folder: result.session.folder, ...(result.session.chat ? { chat: result.session.chat } : {}), minutes: result.session.minutes, sessionId: result.session.id, ...(result.session.studyflow?.blockId ? { blockId: result.session.studyflow.blockId } : {}) }, { waitMs: 0 }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
			: undefined;
		// Finish ends the session: its wrap-up is written now, in the background.
		if (result.session.chat) void finishRecap(result.session.chat).catch(() => undefined);
		return Response.json({ ...result, ...(report ? { report } : {}) });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
