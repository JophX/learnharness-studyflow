import { listChats } from "@/src/server";
import { checkMap } from "@/src/store/know-check";

export const dynamic = "force-dynamic";

/** The course map the learner sees during the course check: each topic in plain words, and where it stands (not yet, holds, partly, new). */
export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder");
	if (typeof folder !== "string" || !/^[a-z0-9-]+$/.test(folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	try {
		return Response.json(checkMap(folder, listChats()));
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
}
