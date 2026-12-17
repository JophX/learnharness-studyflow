import * as fs from "node:fs";
import * as path from "node:path";

/** Free bytes on the disk that holds `dir` (or its nearest existing parent). Unknown reads as unlimited so a platform without statfs never blocks an upload. */
export function freeDiskBytes(dir: string): number {
	let d = path.resolve(dir);
	while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
	try {
		const s = fs.statfsSync(d);
		return Number(s.bavail) * Number(s.bsize);
	} catch {
		return Number.MAX_SAFE_INTEGER;
	}
}

export const mb = (bytes: number): string => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);
