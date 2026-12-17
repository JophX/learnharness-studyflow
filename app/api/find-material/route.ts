import { readFind, startFind, stopFind } from "@/src/server/course-setup/find-material/run";

export const dynamic = "force-dynamic";

const validFolder = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9-]+$/.test(s);

/** The page shows the sources only once the run is over (the list grows by the second while it runs). */
const forPage = (folder: string) => {
	const s = readFind(folder);
	if (s && s.status === "running") return { ...s, sources: [] };
	return s;
};

export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder");
	if (!validFolder(folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	return Response.json({ find: forPage(folder) });
}

/** start { input } | stop. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { action?: string; folder?: unknown; input?: unknown };
	if (!validFolder(body.folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	const input = typeof body.input === "string" ? body.input : "";
	try {
		if (body.action === "start") {
			startFind(body.folder, input);
			return Response.json({ find: forPage(body.folder) });
		}
		if (body.action === "stop") {
			stopFind(body.folder);
			return Response.json({ find: forPage(body.folder) });
		}
		return Response.json({ error: "Unknown action." }, { status: 400 });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
}
