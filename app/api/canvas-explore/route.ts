import { addFileToSetup, readSetup, runSetup, type SetupDeps } from "@/src/server/course-setup";
import { exploreTurn, readCanvasMap, startExplore } from "@/src/server/course-setup/canvas-explore";
import { studyflowPort } from "@/src/server/studyflow";

export const dynamic = "force-dynamic";

const validFolder = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9-]+$/.test(s);
const deps = (): SetupDeps => ({ studyflow: studyflowPort() });

/** When the exploration ends, the course setup goes on (from the facts, if it ran before) with the smarter planner. */
const handOff = (folder: string) => {
	const going = readSetup(folder) ? addFileToSetup(folder, "web_page", deps()) : runSetup(folder, deps());
	going.catch(() => {}); // each setup stage records its own failure in the folder's setup state, which the page shows
};

export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder");
	if (!validFolder(folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	return Response.json({ map: readCanvasMap(folder) });
}

/** start | turn: { html? | text?, stop? }. Nothing pasted moves on after a download request. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { action?: string; folder?: unknown; html?: unknown; text?: unknown; stop?: unknown };
	if (!validFolder(body.folder)) return Response.json({ error: "A folder is needed." }, { status: 400 });
	try {
		if (body.action === "start") return Response.json({ map: startExplore(body.folder) });
		if (body.action !== "turn") return Response.json({ error: "Unknown action." }, { status: 400 });
		const map = await exploreTurn(body.folder, {
			...(typeof body.html === "string" ? { html: body.html } : {}),
			...(typeof body.text === "string" ? { text: body.text } : {}),
			...(body.stop ? { stop: true } : {}),
		}, { handOff });
		return Response.json({ map });
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
}
