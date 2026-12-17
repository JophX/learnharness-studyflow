/**
 * Course files on the learner's disk, read only (docs/LESSON_ARCHITECTURE.md 10.4, approved "read-only"). The planner may
 * cite real paths from them; nothing here writes to those folders, extracts a zip to disk, or runs course code. A zip is
 * listed from its central directory and small text entries are read into memory.
 *
 * Which folders are a course's: a folder or zip under the search roots (Downloads by default) that holds a file named like
 * one of the course's library documents, or one the learner named for the course.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { zipEntries, zipFileSource } from "../../store/library.ts";

export interface CourseFileEntry {
	/** What the planner cites: a real path, or `<zip path>!/<entry>` for a file inside a zip. */
	display: string;
	/** For a file inside a zip, the entry's own path, which a Makefile or a readme also uses. */
	inner?: string;
	size: number;
}
export interface CourseFileText { display: string; inner?: string; text: string }
export interface CourseFiles { roots: string[]; entries: CourseFileEntry[]; texts: CourseFileText[]; truncated: boolean }

const MAX_ENTRIES = 3000;
const MAX_DEPTH = 5;
const MAX_ZIP_BYTES = 80 * 1024 * 1024;
const TEXT_EXT = new Set(["txt", "md", "py", "cpp", "cc", "c", "h", "hpp", "glsl", "vert", "frag", "cmake", "sh", "launch", "xml", "yaml", "yml", "json", "rviz", "obj", "mtl", "tex", "m", "java", "js", "ts", "csv"]);
const TEXT_NAMES = new Set(["makefile", "cmakelists.txt", "readme", "dockerfile"]);
const MAX_TEXT_BYTES = 24 * 1024;
const MAX_TEXT_CHARS = 9000;
const MAX_TEXTS = 40;

const norm = (s: string) => s.toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "").replace(/[^a-z0-9]+/g, " ").trim();
const isText = (name: string) => {
	const base = path.posix.basename(name.replace(/[\\]/g, "/")).toLowerCase();
	return TEXT_NAMES.has(base) || TEXT_EXT.has(base.split(".").pop() ?? "");
};
const SKIP = /(^|[\\/])(third_party|node_modules|\.git|build|__pycache__)([\\/]|$)/i;

/** Every file under a directory (depth and count capped). Never follows into a path that is not a plain directory. */
function walk(dir: string, out: { file: string; size: number }[], depth = 0): void {
	if (depth > MAX_DEPTH || out.length >= MAX_ENTRIES) return;
	let names: fs.Dirent[];
	try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
	for (const d of names) {
		if (out.length >= MAX_ENTRIES) return;
		const p = path.join(dir, d.name);
		if (d.isDirectory()) walk(p, out, depth + 1);
		else if (d.isFile()) { try { out.push({ file: p, size: fs.statSync(p).size }); } catch { /* unreadable: skipped */ } }
	}
}

/** The entries of one zip, read only. A zip that is broken or too big is skipped. */
function zipList(zipPath: string): { name: string; size: number; read: () => Buffer | undefined }[] {
	let fd: number | undefined;
	try {
		const size = fs.statSync(zipPath).size;
		if (size > MAX_ZIP_BYTES) return [];
		fd = fs.openSync(zipPath, "r");
		const list = [...zipEntries(zipFileSource(fd, size))].filter((e) => !e.name.endsWith("/"));
		// The entries read lazily through this descriptor, so the descriptor stays open until the caller reads; close at the end of scan.
		openFds.push(fd);
		return list;
	} catch {
		if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
		return [];
	}
}
const openFds: number[] = [];

/** Folders and zips under `searchRoots` that belong to the course, plus any `extra` the learner named. */
export function findCourseRoots(libraryFileNames: readonly string[], searchRoots: readonly string[] = [path.join(os.homedir(), "Downloads")], extra: readonly string[] = []): string[] {
	const wanted = new Set(libraryFileNames.map(norm).filter((n) => n.length >= 4));
	const found: string[] = [...extra.filter((p) => fs.existsSync(p))];
	if (!wanted.size) return found;
	for (const root of searchRoots) {
		let kids: fs.Dirent[];
		try { kids = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
		for (const k of kids) {
			const p = path.join(root, k.name);
			if (found.includes(p)) continue;
			if (k.isDirectory()) {
				const files: { file: string; size: number }[] = [];
				walk(p, files);
				if (files.some((f) => wanted.has(norm(path.basename(f.file))))) found.push(p);
			} else if (k.isFile() && /\.zip$/i.test(k.name)) {
				const hit = zipList(p).some((e) => wanted.has(norm(path.posix.basename(e.name))));
				if (hit) found.push(p);
				closeFds();
			}
		}
	}
	// A zip whose folder form is also found is the same material: keep the folder.
	return found.filter((p) => !(/\.zip$/i.test(p) && found.includes(p.replace(/\.zip$/i, ""))));
}

function closeFds(): void { for (const fd of openFds.splice(0)) try { fs.closeSync(fd); } catch { /* ignore */ } }

const words = (topic: string) => [...new Set(topic.toLowerCase().split(/[^a-z0-9+]+/).filter((w) => w.length >= 3 && !["and", "the", "with", "for"].includes(w)))];

/** Lists the roots' files (zips inside them expanded) and reads the small text files most about the topic. */
export function scanCourseFiles(roots: readonly string[], topic: string): CourseFiles {
	const entries: CourseFileEntry[] = [];
	const readers = new Map<string, () => string | undefined>();
	const addZip = (zipPath: string) => {
		for (const e of zipList(zipPath)) {
			if (entries.length >= MAX_ENTRIES) break;
			if (SKIP.test(e.name)) continue; // vendored code is neither listed nor read
			const display = `${zipPath}!/${e.name}`;
			entries.push({ display, inner: e.name, size: e.size });
			if (isText(e.name) && e.size <= MAX_TEXT_BYTES && !SKIP.test(e.name)) readers.set(display, () => { try { return e.read()?.toString("utf8"); } catch { return undefined; } });
		}
	};
	try {
		for (const root of roots) {
			if (entries.length >= MAX_ENTRIES) break;
			if (/\.zip$/i.test(root)) { addZip(root); continue; }
			const files: { file: string; size: number }[] = [];
			walk(root, files);
			for (const f of files) {
				if (entries.length >= MAX_ENTRIES) break;
				entries.push({ display: f.file, size: f.size });
				if (/\.zip$/i.test(f.file)) addZip(f.file);
				else if (isText(f.file) && f.size <= MAX_TEXT_BYTES && !SKIP.test(f.file)) readers.set(f.file, () => { try { return fs.readFileSync(f.file, "utf8"); } catch { return undefined; } });
			}
		}
		const ws = words(topic);
		const scored = [...readers.keys()].map((display) => {
			const text = readers.get(display)!() ?? "";
			const low = `${display}\n${text}`.toLowerCase();
			return { display, text, score: ws.reduce((n, w) => n + (low.split(w).length - 1), 0) };
		}).filter((s) => s.text.trim());
		scored.sort((a, b) => b.score - a.score || a.display.localeCompare(b.display));
		const texts = scored.slice(0, MAX_TEXTS).map((s): CourseFileText => {
			const inner = entries.find((e) => e.display === s.display)?.inner;
			return { display: s.display, ...(inner ? { inner } : {}), text: s.text.length > MAX_TEXT_CHARS ? `${s.text.slice(0, MAX_TEXT_CHARS)}\n[cut at ${MAX_TEXT_CHARS} characters]` : s.text };
		});
		return { roots: [...roots], entries, texts, truncated: entries.length >= MAX_ENTRIES };
	} finally {
		closeFds();
	}
}
