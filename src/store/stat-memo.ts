/**
 * A file's parsed content, kept until the file changes (mtime + size): hot paths that read the same JSON/JSONL for
 * every concept (conceptIndex: skills.json, links.jsonl) parse it once instead of once per call. Read-only callers only;
 * a writer re-reads with its own parse. A missing file is a stamp of its own.
 */
import * as fs from "node:fs";

const memo = new Map<string, { stamp: string; value: unknown }>();

/** `key` tells apart two readings of the same file (the ledger's reliability and its answer index). */
export function statMemo<T>(file: string, read: () => T, key: string = file): T {
	let stamp = "missing";
	try { const s = fs.statSync(file); stamp = `${s.mtimeMs}:${s.size}`; } catch { /* missing */ }
	const hit = memo.get(key);
	if (hit?.stamp === stamp) return hit.value as T;
	const value = read();
	memo.set(key, { stamp, value });
	return value;
}
