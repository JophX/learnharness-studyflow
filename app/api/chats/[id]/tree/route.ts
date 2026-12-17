import { getChat } from "@/src/server";
import { taskTreeFor } from "@/src/server/task-tree";

export const dynamic = "force-dynamic";

/** The task tree beside the chat: the lesson's steps under the StudyFlow task, or null when this chat has no lesson plan. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ view: taskTreeFor(id) ?? null });
}
