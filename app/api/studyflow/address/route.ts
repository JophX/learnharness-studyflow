import { saveStudyflowSettings, studyflowSettings, validExecUrl } from "@/src/server";

export const dynamic = "force-dynamic";

/** StudyFlow's web-app address (not secret, so shown). */
export function GET() {
	return Response.json({ execUrl: studyflowSettings().execUrl ?? "" });
}

/** Save the address. Only an https Apps Script web-app address (…/macros/s/…/exec) is taken. */
export async function PUT(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { execUrl?: unknown };
	const execUrl = typeof body.execUrl === "string" ? body.execUrl.trim() : "";
	let https = false;
	try { https = new URL(execUrl).protocol === "https:"; } catch { /* not a URL */ }
	if (!execUrl || !https || !validExecUrl(execUrl)) return Response.json({ error: "That is not a StudyFlow web-app address. It looks like https://script.google.com/macros/s/…/exec" }, { status: 400 });
	const saved = saveStudyflowSettings({ execUrl });
	return Response.json({ execUrl: saved.execUrl ?? "" });
}
