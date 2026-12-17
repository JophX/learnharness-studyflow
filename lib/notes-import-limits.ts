/** The proxy's request-body ceiling. Not a file limit: files travel in 8 MB chunks, so no request is ever larger than this. */
export const MAX_IMPORT_BODY_BYTES = 20 * 1024 * 1024;
export const IMPORT_EXTENSIONS = /\.(?:md|markdown|txt|pdf)$/i;

/** Contributor's relative-path contract: identity only, never a disk path.
 * Chromium may serialize the basename or the full webkitRelativePath. */
export function validNotesPath(path: string, filename: string): boolean {
	const parts = path.split("/");
	return path.length > 0 && path.length <= 1024 && !/[\\:\x00-\x1f\x7f]/.test(path)
		&& parts.every((part) => part.length > 0 && part !== "." && part !== "..")
		&& (parts.at(-1) === filename || path === filename);
}
