import { lessonTimeline } from "@/src/server/lesson-timeline";

export const dynamic = "force-dynamic";

/** The course layer of the lesson map: next lessons, deadlines, the exam. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return Response.json(await lessonTimeline(id));
}
