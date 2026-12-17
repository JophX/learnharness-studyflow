/** Browser side of chat images: what a paste or drop carried, which of it is an image, and the upload. */
export const MAX_CHAT_IMAGE_BYTES = 10 * 1024 * 1024;
export const CHAT_IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;
const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp)$/i;

/** png, jpg, gif or webp, by MIME type or, when the type is empty, by name. */
export const isChatImage = (f: { name: string; type: string }): boolean => (f.type ? IMAGE_TYPE.test(f.type) : IMAGE_NAME.test(f.name));

type ClipItem = { kind: string; type: string; getAsFile(): File | null };
/** The parts of a ClipboardEvent's DataTransfer this reads (a test can hand in plain objects). */
export interface ClipboardLike { files?: ArrayLike<File> | null; items?: ArrayLike<ClipItem> | null }

/**
 * The images on a clipboard: a screenshot (a bitmap item), "Copy image" from a page or PDF viewer, and image files
 * copied in Explorer (files). Browsers list one image in both `files` and `items`, so `files` wins and `items` is the
 * fallback; an image with no usable name gets a stamped one.
 */
export function imageFilesFromClipboard(data: ClipboardLike | null | undefined, stamp: () => number = Date.now): File[] {
	if (!data) return [];
	let found = Array.from(data.files ?? []).filter(isChatImage);
	if (!found.length) {
		found = Array.from(data.items ?? []).filter((i) => i.kind === "file" && IMAGE_TYPE.test(i.type)).map((i) => i.getAsFile()).filter((f): f is File => !!f);
	}
	const at = stamp();
	return found.map((f, n) => (/^image\.\w+$/i.test(f.name) || !f.name ? new File([f], `pasted-${at}-${n + 1}.${(f.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`, { type: f.type }) : f));
}

/** Splits picked files into chat images and everything else. */
export function splitImages<T extends { file: { name: string; type: string } }>(items: readonly T[]): { images: T[]; rest: T[] } {
	const images: T[] = [];
	const rest: T[] = [];
	for (const i of items) (isChatImage(i.file) ? images : rest).push(i);
	return { images, rest };
}

/** Uploads images to the chat; returns their stored paths and one plain line per refusal. */
export async function uploadChatImages(chatId: string, files: readonly File[], api: typeof fetch = fetch): Promise<{ paths: string[]; problems: string[] }> {
	const paths: string[] = [];
	const problems: string[] = [];
	for (const f of files) {
		if (f.size > MAX_CHAT_IMAGE_BYTES) { problems.push(`${f.name} is over 10 MB, which is more than the app attaches. Shrink or crop it and add it again.`); continue; }
		const res = await api(`/api/chat-images?chatId=${encodeURIComponent(chatId)}&name=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "content-type": f.type || "application/octet-stream" }, body: f }).catch(() => null);
		const body = res ? ((await res.json().catch(() => ({}))) as { path?: string; error?: string }) : {};
		if (res?.ok && body.path) paths.push(body.path);
		else problems.push(body.error ?? `${f.name}: the app could not be reached. Add the image again.`);
	}
	return { paths, problems };
}

/** The chat-image a stored path points at (…/chat-images/<chatId>/<name>), for the thumbnail URL. */
export function chatImageRef(p: string): { chatId: string; name: string } | null {
	const m = /[\\/]chat-images[\\/]([A-Za-z0-9_-]+)[\\/]([^\\/]+\.(?:png|jpe?g|gif|webp))$/i.exec(p);
	return m ? { chatId: m[1]!, name: m[2]! } : null;
}
