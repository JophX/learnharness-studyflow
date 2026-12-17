import * as fs from "node:fs";
import { docFile } from "@/src/server";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
	pdf: "application/pdf",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	md: "text/markdown; charset=utf-8",
	txt: "text/plain; charset=utf-8",
};

/** The original upload, shown inline (a PDF opens in the browser's own viewer). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const found = docFile((await params).id);
	if (!found) return Response.json({ error: "The original file was not kept for this document (it was pasted or written here). Nothing to download." }, { status: 404 });
	const body = fs.readFileSync(found.file);
	const name = encodeURIComponent(found.doc.fileName ?? `${found.doc.title}.${found.doc.ext}`);
	const inline = found.doc.ext === "pdf" || found.doc.ext === "txt" || found.doc.ext === "md";
	return new Response(body, {
		headers: {
			"Content-Type": TYPES[found.doc.ext ?? ""] ?? "application/octet-stream",
			"Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
			"Cache-Control": "no-store",
		},
	});
}
