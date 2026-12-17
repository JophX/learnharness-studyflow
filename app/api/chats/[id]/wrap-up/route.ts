// POST /api/chats/[id]/wrap-up: a catch-up session's minutes ran out (or Finish was pressed). If no still-to-do list is
// stored yet, the teacher is woken once to give it. Answers at once; the wake runs in the background.
import { getChat } from "@/src/server";
import { nudgeCatchUpWrapUp } from "@/src/server/catch-up";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	if (!getChat(id)) return Response.json({ error: "unknown chat" }, { status: 404 });
	return Response.json({ result: await nudgeCatchUpWrapUp(id) });
}
