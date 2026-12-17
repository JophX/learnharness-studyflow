import { savedView } from "@/src/server/saved";

export const dynamic = "force-dynamic";

/** What the app has saved and where: StudyFlow writes with their state, what was read from StudyFlow, the notes kept, what is local. Reads only. */
export function GET() {
	return Response.json(savedView());
}
