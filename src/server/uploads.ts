/**
 * Resumable, chunked uploads (the idea of the tus protocol, tus.io): the browser sends a file in ~8 MB chunks,
 * each at an offset; every chunk is appended to a staging file on disk, so memory per request is one chunk
 * whatever the file's size. The file reaches the library only when every byte has landed. A dropped connection
 * resumes from the offset the server reports. The one real limit is free disk space.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { freeDiskBytes, mb } from "../store/disk.ts";
import { importUploads, type ImportResult } from "./library-import.ts";

export const CHUNK_BYTES = 8 * 1024 * 1024;
/** What one request may carry. Anything bigger is refused: this is the memory bound per request. */
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
export const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const STAGING = () => path.join(PATHS.data, "uploads-staging");
const validId = (id: string) => /^[a-f0-9]{16}$/.test(id);

export class UploadError extends Error {
	constructor(message: string, readonly status: number, readonly offset?: number) { super(message); }
}

/** `notes` uploads are staged for the notes import (no folder); they are read from disk by that route, not finished into the library. */
interface Meta { id: string; folder: string; name: string; size: number; purpose?: "notes" }

const dirOf = (id: string) => path.join(STAGING(), id);
const dataOf = (id: string) => path.join(dirOf(id), "data");

function readMeta(id: string): Meta | null {
	if (!validId(id)) return null;
	try { return JSON.parse(fs.readFileSync(path.join(dirOf(id), "meta.json"), "utf8")) as Meta; } catch { return null; }
}

const received = (id: string): number => { try { return fs.statSync(dataOf(id)).size; } catch { return 0; } };

/** Staging dirs untouched for a day belong to uploads nobody will resume. */
export function sweepStaging(now = Date.now(), maxAgeMs = STAGING_MAX_AGE_MS): number {
	let removed = 0;
	let names: string[] = [];
	try { names = fs.readdirSync(STAGING()); } catch { return 0; }
	for (const n of names) {
		const dir = path.join(STAGING(), n);
		let last = 0;
		try { last = Math.max(fs.statSync(dir).mtimeMs, fs.statSync(dataOf(n)).mtimeMs); } catch { try { last = fs.statSync(dir).mtimeMs; } catch { continue; } }
		if (now - last > maxAgeMs) { fs.rmSync(dir, { recursive: true, force: true }); removed++; }
	}
	return removed;
}

/** Begins an upload. Refuses at once, saying how much room is needed and how much is free. */
export function startUpload(input: { folder: string; name: string; size: number; purpose?: "notes" }, free: () => number = () => freeDiskBytes(PATHS.data)): { id: string; offset: number } {
	if (!input.folder && input.purpose !== "notes") throw new UploadError("No folder to put the file in. Open a course folder and add it there.", 400);
	if (!input.name || !Number.isSafeInteger(input.size) || input.size < 0) throw new UploadError("The file's name or size did not come through. Add the file again.", 400);
	sweepStaging();
	// The staged copy plus the stored copy (and some room for the text), so the disk never fills halfway.
	const need = input.size * 2 + 64 * 1024 * 1024;
	const have = free();
	if (need > have) throw new UploadError(`Not enough disk space: this upload needs about ${mb(need)} and ${mb(have)} is free. Free some space on the disk and add it again.`, 507);
	const id = crypto.randomBytes(8).toString("hex");
	fs.mkdirSync(dirOf(id), { recursive: true });
	fs.writeFileSync(dataOf(id), "");
	fs.writeFileSync(path.join(dirOf(id), "meta.json"), JSON.stringify({ id, folder: input.folder, name: input.name, size: input.size, ...(input.purpose ? { purpose: input.purpose } : {}) } satisfies Meta));
	return { id, offset: 0 };
}

/** Where an upload stands, so a client can resume after a dropped connection. Null when it is gone (swept or finished). */
export function uploadStatus(id: string): { offset: number; size: number } | null {
	const m = readMeta(id);
	return m ? { offset: received(id), size: m.size } : null;
}

/** Appends one chunk at `offset`. A wrong offset is answered with the right one (409) so the client resumes from it. */
export function appendChunk(id: string, offset: number, chunk: Uint8Array): { offset: number } {
	const m = readMeta(id);
	if (!m) throw new UploadError("This upload expired or does not exist. Add the file again.", 404);
	const have = received(id);
	if (offset !== have) throw new UploadError("The chunk did not follow what already arrived; resuming from where it stopped.", 409, have);
	if (have + chunk.byteLength > m.size) throw new UploadError("More bytes arrived than the file's size. Add the file again.", 400);
	const fd = fs.openSync(dataOf(id), "a");
	try { fs.writeSync(fd, chunk); } finally { fs.closeSync(fd); }
	return { offset: have + chunk.byteLength };
}

/** Hands the finished file, from disk, to the library import. Staging is removed once the import returns; an incomplete file is refused and kept for resuming. */
export async function finishUpload(id: string): Promise<ImportResult> {
	const m = readMeta(id);
	if (!m) throw new UploadError("This upload expired or does not exist. Add the file again.", 404);
	if (m.purpose === "notes") throw new UploadError("This upload is for the notes import, not a course folder. Add the file again.", 400);
	const have = received(id);
	if (have !== m.size) throw new UploadError(`The upload is incomplete (${mb(have)} of ${mb(m.size)} arrived), so nothing was added. It will carry on from where it stopped.`, 409, have);
	const result = await importUploads(m.folder, [{ name: m.name, file: dataOf(id) }]);
	fs.rmSync(dirOf(id), { recursive: true, force: true });
	return result;
}

/** A complete staged file, for a route that reads it from disk itself (the notes import). Refuses an expired or cut-off upload. */
export function takeStaged(id: string): { file: string; name: string; size: number } {
	const m = readMeta(id);
	if (!m) throw new UploadError("A file expired before it was read. Choose the files and import again.", 404);
	const have = received(id);
	if (have !== m.size) throw new UploadError(`A file did not arrive in full (${mb(have)} of ${mb(m.size)}), so nothing was imported. Choose the files and import again.`, 409, have);
	return { file: dataOf(id), name: m.name, size: m.size };
}

/** Removes a staged upload once its file has been read (or the request was refused). */
export function discardStaged(id: string): void {
	if (validId(id)) fs.rmSync(dirOf(id), { recursive: true, force: true });
}
