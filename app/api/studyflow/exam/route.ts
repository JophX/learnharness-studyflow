import { relayExamDate } from "@/src/server";

export const dynamic = "force-dynamic";

/** An exam date given here goes into StudyFlow (which owns dates): { folder, date: YYYY-MM-DD, time?: HH:MM }. */
export async function POST(req: Request) {
	const b = (await req.json().catch(() => ({}))) as { folder?: unknown; date?: unknown; time?: unknown };
	if (typeof b.folder !== "string" || !/^[a-z0-9-]+$/.test(b.folder) || typeof b.date !== "string") return Response.json({ error: "Which course and which day?" }, { status: 400 });
	try {
		return Response.json(await relayExamDate(b.folder, b.date, typeof b.time === "string" && b.time ? b.time : undefined));
	} catch (e) {
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
	}
}
