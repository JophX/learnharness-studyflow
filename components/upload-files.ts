/** Browser-side upload helpers: dropped folders walked into files with their relative paths, and the multipart post. */
import { quoteFilePath } from "../src/core/file-paths.ts";
import { splitImages, uploadChatImages } from "./chat-images.ts";

export interface PickedFile { file: File; rel: string }

type Entry = { isFile: boolean; isDirectory: boolean; name: string; fullPath: string; file?: (cb: (f: File) => void, err: (e: unknown) => void) => void; createReader?: () => { readEntries: (cb: (e: Entry[]) => void, err: (e: unknown) => void) => void } };

async function walk(entry: Entry, out: PickedFile[]): Promise<void> {
	if (entry.isFile && entry.file) {
		const file = await new Promise<File>((res, rej) => entry.file!(res, rej));
		out.push({ file, rel: entry.fullPath.replace(/^\/+/, "") || file.name });
	} else if (entry.isDirectory && entry.createReader) {
		const reader = entry.createReader();
		for (;;) {
			const batch = await new Promise<Entry[]>((res, rej) => reader.readEntries(res, rej));
			if (!batch.length) break;
			for (const e of batch) await walk(e, out);
		}
	}
}

/** Everything a drop carried, folders included, each with its path inside the dropped folder. */
export async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
	const out: PickedFile[] = [];
	const entries = Array.from(dt.items ?? []).map((i) => (i.kind === "file" ? (i as unknown as { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.() ?? null : null));
	if (entries.some(Boolean)) { for (const e of entries) if (e) await walk(e, out); return out; }
	return Array.from(dt.files).map((file) => ({ file, rel: file.name }));
}

/** Files from an <input type=file>, a picked folder's files carrying webkitRelativePath. */
export const filesFromInput = (list: FileList | null): PickedFile[] => Array.from(list ?? []).map((file) => ({ file, rel: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));

/** Drops the one folder every path shares (a picked folder's own name), so titles keep only the folders inside it. */
export function withoutWrapper(items: readonly PickedFile[]): PickedFile[] {
	const tops = new Set(items.map((i) => i.rel.split("/")[0]));
	return items.length > 1 && tops.size === 1 && items.every((i) => i.rel.includes("/")) ? items.map((i) => ({ ...i, rel: i.rel.slice(i.rel.indexOf("/") + 1) })) : [...items];
}

type Reply = { lines?: string[]; added?: unknown; skipped?: number; error?: string };

/** One file's progress, for a bar: bytes sent of the file's size, and which file of how many. */
export interface UploadProgress { index: number; count: number; name: string; sent: number; total: number }

/** Bytes per request. A request never carries more, so neither the browser nor the server holds more than this at once, whatever the file's size. */
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const CHUNK_TRIES = 4;

type Fetch = typeof fetch;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends one file in chunks and finishes it. A failed or cut-off chunk is retried from the offset the server reports. Throws a plain message. */
async function sendFile(i: PickedFile, target: UploadTarget, api: Fetch, chunk: number, progress: (sent: number) => void): Promise<Reply> {
	const id = await stageFile(i, target, api, chunk, progress);
	return finishFile(i, id, api);
}

/** Starts an upload and sends every chunk; returns the upload id once all bytes are staged on the server's disk. */
export async function stageFile(i: PickedFile, target: UploadTarget, api: Fetch = fetch, chunk: number = UPLOAD_CHUNK_BYTES, progress: (sent: number) => void = () => {}): Promise<string> {
	const start = await api("/api/library/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...target, name: i.rel, size: i.file.size }) }).catch(() => null);
	if (!start) throw new Error(`${i.rel}: the app could not be reached. Check that it is still running, then add the file again.`);
	const began = (await start.json().catch(() => ({}))) as { id?: string; offset?: number; error?: string };
	if (!start.ok || !began.id) throw new Error(began.error ?? `${i.rel}: the upload could not start (HTTP ${start.status}). Add the file again.`);
	const id = began.id;
	let offset = began.offset ?? 0;
	let tries = 0;
	while (offset < i.file.size) {
		progress(offset);
		const end = Math.min(offset + chunk, i.file.size);
		const res = await api(`/api/library/upload?id=${id}&offset=${offset}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: i.file.slice(offset, end) }).catch(() => null);
		const body = res ? ((await res.json().catch(() => ({}))) as { offset?: number; error?: string }) : {};
		if (res?.ok && typeof body.offset === "number") { offset = body.offset; tries = 0; continue; }
		// 409: the server says where it really is. Anything else: ask, wait, and resume from there.
		if (res?.status === 409 && typeof body.offset === "number") { offset = body.offset; if (++tries < CHUNK_TRIES) continue; }
		if (res && res.status >= 400 && res.status < 500 && res.status !== 409 && res.status !== 400) throw new Error(body.error ?? `${i.rel}: the upload failed (HTTP ${res.status}). Add the file again.`);
		if (++tries >= CHUNK_TRIES) throw new Error(`${i.rel}: the connection kept dropping at ${Math.round((offset / Math.max(1, i.file.size)) * 100)}%. Add the file again; it carries on from where it stopped.`);
		await sleep(500 * tries);
		const st = await api(`/api/library/upload?id=${id}`).catch(() => null);
		const status = st?.ok ? ((await st.json().catch(() => ({}))) as { offset?: number }) : {};
		if (typeof status.offset === "number") offset = status.offset;
	}
	progress(i.file.size);
	return id;
}

async function finishFile(i: PickedFile, id: string, api: Fetch): Promise<Reply> {
	const done = await api(`/api/library/upload?op=finish&id=${id}`, { method: "POST" }).catch(() => null);
	if (!done) throw new Error(`${i.rel}: the app could not be reached at the last step. Add the file again; nothing half-finished was kept.`);
	const out = (await done.json().catch(() => ({}))) as Reply;
	if (!done.ok) throw new Error(out.error ?? `${i.rel}: the last step failed (HTTP ${done.status}). Add the file again.`);
	return out;
}

/** Where the files go: a course folder, or the folder of a chat. */
export type UploadTarget = { folder: string } | { chatId: string } | { purpose: "notes" };

/** Uploads the files one at a time, each in chunks (resumable, a progress call per chunk); the report is merged. */
export async function postUpload(target: UploadTarget, items: readonly PickedFile[], opts: { onProgress?: (p: UploadProgress) => void; fetchImpl?: Fetch; chunkBytes?: number } = {}): Promise<{ lines: string[]; added: string[] }> {
	const picked = withoutWrapper(items);
	const added: string[] = [];
	const other = new Set<string>();
	let skipped = 0;
	for (const [n, i] of picked.entries()) {
		let body: Reply;
		try {
			body = await sendFile(i, target, opts.fetchImpl ?? fetch, opts.chunkBytes ?? UPLOAD_CHUNK_BYTES, (sent) => opts.onProgress?.({ index: n + 1, count: picked.length, name: i.rel, sent, total: i.file.size }));
		} catch (e) { other.add(e instanceof Error ? e.message : String(e)); continue; }
		for (const a of Array.isArray(body.added) ? body.added : []) added.push(typeof a === "string" ? a : (a as { title?: string }).title ?? "");
		skipped += body.skipped ?? 0;
		for (const l of body.lines ?? []) if (!/ added: |skipped \(|^Nothing new/.test(l)) other.add(l);
	}
	const lines = [...(added.length ? [`${added.length} document${added.length === 1 ? "" : "s"} added: ${added.slice(0, 6).join(", ")}${added.length > 6 ? ", ..." : ""}.`] : []), ...other];
	if (skipped) lines.push(`${skipped} file${skipped === 1 ? "" : "s"} skipped (video, hidden files and other things the library cannot read).`);
	return { lines: lines.length ? lines : ["Nothing new to add."], added };
}

/** The chat the page is showing (/chat/<id>), if any. */
export const currentChatId = (): string | undefined => /^\/chat\/([^/]+)/.exec(window.location.pathname)?.[1];

/** A browser has no local paths: files go to the chat's folder library, and the draft names them so the teacher reads them this turn. Returns the notice, and the draft text to add. */
export async function uploadToChat(items: readonly PickedFile[], onProgress?: (p: UploadProgress) => void): Promise<{ notice: string; draft: string }> {
	const id = currentChatId();
	if (!id) return { notice: "Open a lesson or chat to attach files, or add them on the folder page.", draft: "" };
	// Images are chat attachments the teacher sees (their stored paths enter the draft as chips); the rest is library material.
	const { images, rest } = splitImages(items);
	const img = images.length ? await uploadChatImages(id, images.map((i) => i.file)) : { paths: [], problems: [] };
	const out = rest.length ? await postUpload({ chatId: id }, rest, { onProgress }) : { lines: [] as string[], added: [] as string[] };
	const notice = [...img.problems, ...(img.paths.length ? [`${img.paths.length} image${img.paths.length === 1 ? "" : "s"} attached.`] : []), ...out.lines].join(" ");
	const draft = `${img.paths.map((p) => `${quoteFilePath(p)} `).join("")}${out.added.length ? `I added to the folder: ${out.added.join(", ")}. ` : ""}`;
	return { notice, draft };
}
