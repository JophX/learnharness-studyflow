/**
 * Images attached to a chat (pasted screenshots, dropped or picked png/jpg/gif/webp). They are not library
 * documents: no text extraction, no concepts. Each is stored under <data>/chat-images/<chatId>/ and the draft names
 * its absolute path, which the teacher's `read` tool opens and returns as an image the model sees.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

/** Largest image accepted, bytes. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TOO_BIG = "That image is over 10 MB, which is more than the app attaches. Shrink or crop it and add it again.";
export const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp"] as const;
export type ImageExt = "png" | "jpg" | "gif" | "webp";

const MIME: Record<ImageExt, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
export const imageMime = (ext: string): string | undefined => MIME[ext as ImageExt];

/** Whether a file name says png, jpg, jpeg, gif or webp. */
export const isImageName = (name: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(name);

/** The real format from the first bytes (a renamed file is not trusted), or null. */
export function sniffImage(b: Uint8Array): ImageExt | null {
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
	if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
	if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
	return null;
}

export class ImageError extends Error {
	constructor(message: string, readonly status: number) { super(message); }
}

const validChat = (id: string) => /^[A-Za-z0-9_-]{1,80}$/.test(id);
export const chatImagesDir = (chatId: string) => path.join(PATHS.data, "chat-images", chatId);

/** A safe stem from the sent name; the extension always comes from the sniffed format. */
function stem(name: string): string {
	const base = name.replaceAll("\\", "/").split("/").pop() ?? "";
	const s = base.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9 _.-]+/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 60);
	return s || "image";
}

/** Validates and stores one image; returns its absolute path. Never overwrites: a taken name gets -2, -3 ... */
export function saveChatImage(input: { chatId: string; name: string; bytes: Uint8Array }): { path: string; name: string } {
	if (!validChat(input.chatId)) throw new ImageError("This session no longer exists. Open it again from the sidebar.", 404);
	if (input.bytes.byteLength > MAX_IMAGE_BYTES) throw new ImageError(IMAGE_TOO_BIG, 413);
	const ext = sniffImage(input.bytes);
	if (!ext) throw new ImageError(`${input.name || "That file"} is not a png, jpg, gif or webp image, so it was not attached.`, 415);
	const dir = chatImagesDir(input.chatId);
	fs.mkdirSync(dir, { recursive: true });
	const s = stem(input.name);
	let n = 1;
	let name = `${s}.${ext}`;
	while (fs.existsSync(path.join(dir, name))) name = `${s}-${++n}.${ext}`;
	const file = path.join(dir, name);
	fs.writeFileSync(file, input.bytes);
	return { path: file, name };
}

/** One stored image for the thumbnail; null when the ids are not plain names or the file is gone. */
export function readChatImage(chatId: string, name: string): { bytes: Buffer; mime: string } | null {
	if (!validChat(chatId) || name !== path.basename(name) || !isImageName(name)) return null;
	try {
		return { bytes: fs.readFileSync(path.join(chatImagesDir(chatId), name)), mime: imageMime(name.split(".").pop()!.toLowerCase().replace("jpeg", "jpg"))! };
	} catch { return null; }
}
