/**
 * Uploads into the folder library: several files, a picked folder (relative paths) and a .zip course export.
 * A zip is extracted here; junk (macOS resource forks, hidden files, thumbnails) and files the library cannot read are
 * skipped and counted. The folder names an upload sat in are kept as the document's title context
 * ("handouts/intro slides"), without the export's own wrapper folder.
 */
import * as path from "node:path";
import type { LibraryDoc } from "../core/index.ts";
import * as fs from "node:fs";
import { addDocumentOnce, zipEntries, zipFileSource, type ZipSource } from "../store/library.ts";

/** An upload is bytes in memory (small pasted/form files) or a file already on disk (staged chunks): a zip on disk is read entry by entry, never loaded whole. */
export type Upload = { /** The file's name, or its relative path inside a picked folder. */ name: string } & ({ bytes: Uint8Array } | { file: string });
export interface ImportResult {
	added: LibraryDoc[];
	skipped: number;
	lines: string[];
	/** Files whose bytes the folder already held (by content, whatever the name): nothing was added for them. */
	same: string[];
	/** Files the library could not read, with the plain reason. */
	refused: { name: string; why: string }[];
}

const JUNK_FILE = /^(thumbs\.db|desktop\.ini|\.ds_store)$/i;
const isJunk = (p: string): boolean => p.endsWith("/") || p.split("/").some((seg) => seg.startsWith(".") || seg === "__MACOSX" || seg === "node_modules") || JUNK_FILE.test(path.posix.basename(p));
const clean = (p: string) => p.replaceAll("\\", "/").replace(/^\/+/, "");

/** Context for a title: the last two folders the file sat in. */
function titleOf(rel: string): string {
	const parts = rel.split("/");
	const base = parts.pop()!;
	return [...parts.slice(-2), path.posix.basename(base, path.posix.extname(base))].join("/");
}

/** Drops the one folder every path shares (the export's or the picked folder's own name). */
function withoutWrapper(rels: string[]): string[] {
	const tops = new Set(rels.map((r) => r.split("/")[0]));
	return rels.length > 0 && tops.size === 1 && rels.every((r) => r.includes("/")) ? rels.map((r) => r.slice(r.indexOf("/") + 1)) : rels;
}

/** `door`: where it came from, for the receipt; the material pipeline (material/pipeline.ts) runs on what arrived. */
export async function importUploads(folder: string, uploads: readonly Upload[], door: "upload" | "export" | "find" = "upload"): Promise<ImportResult> {
	type Pending = { rel: string; size?: number; read: () => Uint8Array | undefined };
	const files: Pending[] = [];
	const fds: number[] = [];
	const loose: Pending[] = [];
	let skipped = 0;
	const lines: string[] = [];
	for (const u of uploads) {
		const name = clean(u.name);
		if (/\.zip$/i.test(name)) {
			try {
				// Names first (nothing inflated); each entry is inflated only when it is added, so memory stays near one entry.
				let source: Buffer | ZipSource;
				if ("file" in u) { const fd = fs.openSync(u.file, "r"); fds.push(fd); source = zipFileSource(fd, fs.fstatSync(fd).size); }
				else source = Buffer.from(u.bytes.buffer, u.bytes.byteOffset, u.bytes.byteLength);
				const entries = [...zipEntries(source)].map((e) => ({ rel: clean(e.name), read: e.read }));
				const kept = entries.filter((e) => !isJunk(e.rel));
				skipped += entries.filter((e) => !e.rel.endsWith("/") && isJunk(e.rel)).length;
				const rels = withoutWrapper(kept.map((e) => e.rel));
				kept.forEach((e, i) => files.push({ rel: rels[i]!, read: e.read }));
			} catch {
				lines.push(`${name}: this zip could not be opened (broken or incomplete). Download or export it again, or unzip it and use Add folder.`);
			}
		} else if (!isJunk(name)) loose.push({ rel: name, read: () => ("file" in u ? new Uint8Array(fs.readFileSync(u.file)) : u.bytes) });
		else skipped++;
	}
	// A picked folder: its own name is a wrapper too (only when more than one file shares it).
	const looseRels = loose.length > 1 ? withoutWrapper(loose.map((f) => f.rel)) : loose.map((f) => f.rel);
	loose.forEach((f, i) => files.push({ ...f, rel: looseRels[i]! }));
	const added: LibraryDoc[] = [];
	const same: string[] = [];
	const refused: ImportResult["refused"] = [];
	for (const f of files) {
		const rel = f.rel;
		const title = titleOf(rel);
		try {
			const bytes = f.read();
			if (!bytes) { skipped++; refused.push({ name: rel, why: "it could not be unpacked" }); continue; }
			// Compared by content: the same bytes under any name are held once (store/library.ts addDocumentOnce).
			const r = await addDocumentOnce({ folder, fileName: path.posix.basename(rel), bytes, title });
			if (r.duplicate) same.push(rel);
			else added.push(r.doc);
		} catch (e) {
			const msg = e instanceof Error ? (/maxOutputLength|larger than/.test(e.message) ? "too large to unpack with the free disk space left. Free some space and add it again." : e.message) : String(e);
			refused.push({ name: rel, why: msg });
			if (/cannot be added|not supported|binary file/.test(msg)) skipped++;
			else lines.push(`${title}: ${msg}`);
		}
	}
	for (const fd of fds) { try { fs.closeSync(fd); } catch { /* already closed */ } }
	if (added.length) lines.unshift(`${added.length} document${added.length === 1 ? "" : "s"} added: ${added.slice(0, 6).map((d) => d.title).join(", ")}${added.length > 6 ? ", ..." : ""}.`);
	if (same.length) lines.push(`${same.length} file${same.length === 1 ? " was" : "s were"} already here, so ${same.length === 1 ? "it was" : "they were"} not added again.`);
	if (skipped) lines.push(`${skipped} file${skipped === 1 ? "" : "s"} skipped (images, video, hidden files and other things the library cannot read).`);
	if (!added.length && !lines.length) lines.push("Nothing new to add.");
	// What happens next is the pipeline: sort, understand, connect, with a receipt on the course page (material/pipeline.ts).
	if (added.length || same.length || refused.length) void import("./material/pipeline.ts").then((m) => m.materialArrived(folder, door, { docs: added.map((d) => d.id), same, refused })).catch(() => undefined);
	return { added, skipped, lines, same, refused };
}

/** The routes' shared step: form files (with optional relative names) into the folder. */
export async function importFormFiles(folder: string, files: readonly File[], namesJson = ""): Promise<ImportResult> {
	let names: unknown = [];
	try { names = namesJson ? JSON.parse(namesJson) : []; } catch { /* plain names */ }
	const uploads: Upload[] = [];
	for (const [i, f] of files.entries()) {
		const rel = Array.isArray(names) && typeof names[i] === "string" && names[i] ? (names[i] as string) : f.name;
		uploads.push({ name: rel, bytes: new Uint8Array(await f.arrayBuffer()) });
	}
	return importUploads(folder, uploads);
}
