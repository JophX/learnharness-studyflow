import { isResultChoice, recordResult } from "@/src/server/course-result";

export const dynamic = "force-dynamic";

/** The learner's answer for an exam that was sat: passed, failed or needs completing. Written to StudyFlow (core/passport-facts.ts says which exam). */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { folder?: unknown; step?: unknown; undo?: { nodeId?: unknown; attempt?: unknown } };
	if (typeof body.folder !== "string" || !/^[a-z0-9-]+$/.test(body.folder) || !isResultChoice(body.step)) return Response.json({ error: "A course and a result are needed." }, { status: 400 });
	const u = body.undo && typeof body.undo.nodeId === "string" ? { nodeId: body.undo.nodeId, ...(typeof body.undo.attempt === "number" || typeof body.undo.attempt === "string" ? { attempt: body.undo.attempt } : {}) } : undefined;
	const r = await recordResult(body.folder, body.step, undefined, u);
	return Response.json(r, { status: r.ok ? 200 : 502 });
}
