import { listChats } from "@/src/server";
import { courseState } from "@/src/server/course-facts";
import { courseOverview } from "@/src/server/course-overview";

export const dynamic = "force-dynamic";

/** The facts of a course from both owners, what the course page should offer (core/course-state.ts), and its plan overview (core/course-overview.ts). */
export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder");
	if (!folder || !/^[a-z0-9-]+$/.test(folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	const state = await courseState(folder, listChats());
	if (!state) return Response.json({ error: "No such folder." }, { status: 404 });
	return Response.json({ ...state, overview: courseOverview(folder) });
}
