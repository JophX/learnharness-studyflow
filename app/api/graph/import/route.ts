/**
 * POST /api/graph/import — the format-agnostic front door's transport
 * (vision §1, 2026-09-13): raw personal-notes files in, one extraction run
 * per file through the SAME pipeline the sessions use. The files arrive the
 * way every upload does (6 Nov 2026): the browser sends each file in chunks to
 * /api/library/upload (purpose "notes"), which stages it on disk, and this
 * route gets JSON {uploads: [{id, path}]}. There is no size limit; a file is
 * read from disk when its run starts. The pipeline mints a deterministic source
 * id per file path, persists the source record (the file's provenance + the
 * run's usage), and runs extractor → auditor → merger over the raw text.
 *
 * A PDF (spotted by its %PDF- header, not its name) is converted to
 * Markdown first. A PDF with nothing to extract is refused before any
 * model call or source record.
 *
 * Small concurrency cap: the model calls are the slow part, and a burst of
 * 25 simultaneous runs would trip provider rate limits — a 3-wide worker
 * pool keeps the run registry (the dock's status chips) and the ledgers
 * healthy. The dock's chips + graph refetch track progress live through
 * /api/graph/status, as with session runs.
 */
import * as fs from "node:fs";
import { convertPdf, extraction, joinPages, NotesImportError, sourceDirectory } from "@/src/server";
import { discardStaged, takeStaged, UploadError } from "@/src/server/uploads";
import { validNotesPath } from "@/lib/notes-import-limits.ts";
import {
	emit,
	ModelsNotConfiguredError,
	PROVIDER_KEY_MISSING_CODE,
	ProviderKeyMissingError,
	type EmissionStats,
} from "@/src/core";

export const dynamic = "force-dynamic";

interface ImportResult {
	requestIndex: number;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	filePath: string;
	ok: boolean;
	stats?: EmissionStats;
	error?: string;
	/** The machine discriminator when ok:false is a config refusal — the
	 * BYOK models refusal (owner, 2026-09-22) or the provider-key refusal
	 * (2026-09-25); the client can open the setup/keys flow off it. */
	code?: "models_not_configured" | (typeof PROVIDER_KEY_MISSING_CODE);
	missing?: string[];
	/** The key-refusal specifics (provider_key_missing only). */
	provider?: string;
	slots?: string[];
	/** Shown beside a completed import (every PDF: scanner text may be wrong). */
	notice?: string;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

type NotesFile = { kind: "notes"; text: string; notice?: string } | { kind: "refused"; error: string };

/** A PDF becomes page-marked Markdown; any other file is read as text, as before. No page limit: the pages are read one after another. */
async function readNotesFile(file: string): Promise<NotesFile> {
	const bytes = new Uint8Array(await fs.promises.readFile(file));
	if (!PDF_MAGIC.every((byte, i) => bytes[i] === byte)) return { kind: "notes", text: new TextDecoder().decode(bytes) };
	const pdf = await convertPdf(bytes);
	switch (pdf.kind) {
		case "unreadable":
			return { kind: "refused", error: "Could not open this PDF: it is damaged or password-protected. Save an unprotected copy (print to PDF) and import that." };
		case "converted": {
			const text = joinPages(pdf.pages);
			if (!text) return { kind: "refused", error: "This PDF is a scan with no text. Add it to a course folder with Add files; there \"Read scanned pages\" has Claude read it." };
			const skipped = pdf.pages.filter((page) => page.kind === "image-only").length;
			const omission = skipped > 0 ? ` Skipped ${skipped} image-only ${skipped === 1 ? "page" : "pages"}. To have Claude read them, add the PDF to a course folder.` : "";
			return { kind: "notes", text, notice: `Scanned pages may have errors.${omission}` };
		}
	}
}

export async function POST(request: Request) {
	const body = (await request.json().catch(() => null)) as { uploads?: unknown } | null;
	const uploads = Array.isArray(body?.uploads) ? body.uploads as { id?: unknown; path?: unknown }[] : [];
	if (uploads.length === 0) {
		return Response.json({ results: [] as ImportResult[], error: "No file arrived. Choose one or more files and import again." }, { status: 400 });
	}
	// Every upload must be complete and its path safe before any conversion, metadata write, or model call.
	const files: { file: string; path: string; id: string }[] = [];
	try {
		for (const u of uploads) {
			if (typeof u.id !== "string" || typeof u.path !== "string") throw new UploadError("The file names did not come through. Choose the files and import again.", 400);
			const staged = takeStaged(u.id);
			if (!validNotesPath(u.path, u.path.split("/").at(-1)!)) throw new UploadError("A file has a name or folder path the app cannot accept (it points outside the folder). Rename it or choose the files again.", 400);
			files.push({ file: staged.file, path: u.path, id: u.id });
		}
	} catch (err) {
		for (const u of uploads) if (typeof u.id === "string") discardStaged(u.id);
		const status = err instanceof UploadError ? err.status : 400;
		return Response.json({ results: [], error: err instanceof UploadError ? err.message : "Could not read the upload. Select the files again." }, { status });
	}

	const results: ImportResult[] = [];
	const queue = files.map((file, requestIndex) => ({ file: file.file, id: file.id, requestIndex, filePath: file.path }));
	const workers = Array.from({ length: Math.min(3, files.length) }, async () => {
		for (;;) {
			const next = queue.shift();
			if (!next) return;
			const { file, requestIndex, filePath } = next;
			try {
				const notes = await readNotesFile(file);
				if (notes.kind === "refused") {
					results.push({ filePath, requestIndex, outcome: "failed", ok: false, error: notes.error });
					continue;
				}
				sourceDirectory.registerImport(filePath);
				const stats = await extraction.importNotes({ filePath, text: notes.text });
				results.push({ filePath, requestIndex, outcome: "completed", ok: true, stats, ...(notes.notice ? { notice: notes.notice } : {}) });
			} catch (err) {
				if (err instanceof ModelsNotConfiguredError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: err.envelope.error,
						code: "models_not_configured", missing: err.envelope.missing });
				} else if (err instanceof ProviderKeyMissingError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: err.envelope.error,
						code: PROVIDER_KEY_MISSING_CODE, provider: err.envelope.provider, slots: err.envelope.slots });
				} else {
					results.push({ filePath, requestIndex, ok: false,
						outcome: err instanceof NotesImportError ? err.outcome : "failed",
						...(err instanceof NotesImportError ? { stats: err.partialStats } : {}),
						error: err instanceof Error ? err.message : String(err) });
				}
			} finally { discardStaged(next.id); emit("sources-changed", {}); }
		}
	});
	await Promise.all(workers);
	return Response.json({ results });
}
