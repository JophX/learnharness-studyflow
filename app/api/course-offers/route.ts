import { startDiskImport } from "@/src/server/course-setup/disk-export";
import { lookAround } from "@/src/server/course-setup/offers";
import { materialArrived, retryArrival } from "@/src/server/material/pipeline";
import { courseReceipts } from "@/src/server/material/receipt";
import { getFolder } from "@/src/store/folders";
import { getDoc, updateDoc } from "@/src/store/library";
import { shownCourseName } from "@/src/core/course-name";

export const dynamic = "force-dynamic";

const validFolder = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9-]+$/.test(s);

/**
 * What the app found by looking (an export on disk, a stalled Canvas walk) and what became of the material that came in (one
 * receipt per arrival). Opening the course page also runs the material pass: content keys, what is set aside, and anything not
 * yet sorted, read and connected, in the background (material/pipeline.ts).
 */
export async function GET(req: Request) {
	const folder = new URL(req.url).searchParams.get("folder");
	const f = validFolder(folder) ? getFolder(folder) : null;
	if (!folder || !f) return Response.json({ offers: [], receipts: [] });
	const offers = lookAround(folder, shownCourseName(f));
	return Response.json({ offers, receipts: courseReceipts(folder) });
}

/**
 * The yes to the export offer (the folder is found again on the server; nothing from the caller names a path); "retry" runs a
 * stopped arrival again; "keep" brings back one file that was set aside (it is never set aside again).
 */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { action?: string; folder?: unknown; docId?: unknown };
	if (!validFolder(body.folder)) return Response.json({ error: "Unknown folder." }, { status: 400 });
	if (body.action === "import-disk") {
		const r = startDiskImport(body.folder);
		return Response.json({ started: r.started, ...(r.reason ? { reason: r.reason } : {}) });
	}
	if (body.action === "retry") { retryArrival(body.folder); return Response.json({ ok: true }); }
	if (body.action === "keep" && typeof body.docId === "string") {
		const d = getDoc(body.docId);
		if (!d || d.folder !== body.folder) return Response.json({ error: "No such file in this course." }, { status: 404 });
		updateDoc(d.id, { keep: true });
		// Now material: it is sorted and read like any file that came in.
		materialArrived(d.folder, "upload", { docs: [d.id] });
		return Response.json({ ok: true });
	}
	return Response.json({ error: "Unknown action." }, { status: 400 });
}
