import * as fs from "node:fs";
import { labFile, runLab } from "@/src/agent/tools/labs";

/** The lab card's Run button: runs a script that was verified and saved for that session. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { chatId?: unknown; name?: unknown } | null;
	const file = typeof body?.chatId === "string" && typeof body?.name === "string" ? labFile(body.chatId, body.name) : null;
	if (!file || !fs.existsSync(file)) return Response.json({ error: "no such lab" }, { status: 404 });
	return Response.json(await runLab(file));
}
