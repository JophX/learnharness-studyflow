import type { StudyTarget } from "@/components/study-timer";

/**
 * Where Study lands. A course with a next lesson (and no document named) opens that lesson as a running session:
 * the server creates the lesson chat, or resumes the one already going for it, and the teacher starts by itself.
 * Anything else (no course plan, a document, any failure) keeps the folder or document path.
 */
export async function sessionPath(to: string, target: StudyTarget, hasDoc: boolean): Promise<string> {
	const slug = target.folder;
	// A catch-up session is already open: nothing here may start a lesson beside it.
	if (!slug || hasDoc || to.startsWith("/chat/")) return to;
	try {
		const f = await fetch(`/api/folders/${encodeURIComponent(slug)}`, { cache: "no-store" });
		const folder = f.ok ? ((await f.json()) as { folder: { kind: string; next?: string } }).folder : null;
		if (folder?.kind !== "course" || !folder.next) return to;
		const res = await fetch("/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: target.label, folder: slug, lesson: folder.next, purpose: "lesson", studyStart: true, studyflow: target.studyflow }),
		});
		const made = res.ok ? ((await res.json()) as { id?: unknown }) : null;
		return typeof made?.id === "string" && /^[A-Za-z0-9_-]+$/.test(made.id) ? `/chat/${made.id}` : to;
	} catch {
		return to;
	}
}
