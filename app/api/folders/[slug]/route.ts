import { deleteFolder, ensureFolderSlug, getFolder, listChats, listDocs, reassignFolder, relayCourseRename, stores, updateFolderMeta } from "@/src/server";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	const folder = /^[a-z0-9-]+$/.test(slug) ? getFolder(slug) : null;
	return folder ? Response.json({ folder }) : Response.json({ error: "That folder is gone (deleted or renamed). Pick a folder from the sidebar." }, { status: 404 });
}

/** Rename, or tie the folder to a StudyFlow course. */
export async function PATCH(req: Request, { params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; studyflowCourse?: unknown };
	const ok = /^[a-z0-9-]+$/.test(slug) && updateFolderMeta(slug, {
		...(body.studyflowCourse === null || typeof body.studyflowCourse === "string" ? { studyflowCourse: body.studyflowCourse as string | null } : {}),
	});
	if (!ok) return Response.json({ error: "That folder is gone (deleted or renamed). Pick a folder from the sidebar." }, { status: 404 });
	// A linked course's name belongs to StudyFlow: the rename goes there too (and waits, shown on Today, until StudyFlow answers).
	const rename = typeof body.title === "string" && body.title.trim() ? await relayCourseRename(slug, body.title).catch((e) => ({ status: "local" as const, message: e instanceof Error ? e.message : String(e) })) : undefined;
	return Response.json({ folder: getFolder(slug), ...(rename ? { rename } : {}) });
}

/** Removes the folder and its plan. Its sessions stay, loose in the sidebar; its documents move to "Unfiled". */
export async function DELETE(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	if (!/^[a-z0-9-]+$/.test(slug) || !getFolder(slug)) return Response.json({ error: "That folder is gone (deleted or renamed). Pick a folder from the sidebar." }, { status: 404 });
	for (const chat of listChats()) {
		if (chat.folder === slug) stores.chatStore.setFolder(chat.id, null);
	}
	if (listDocs(slug).length) reassignFolder(slug, ensureFolderSlug(slug === "unfiled" ? "Unfiled documents" : "Unfiled"));
	deleteFolder(slug);
	return Response.json({ ok: true });
}
