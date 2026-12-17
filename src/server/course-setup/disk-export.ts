/**
 * A course export already on the learner's disk (12 Nov audit, finding 5). The lesson planner already looks in Downloads for the
 * folders and zips of a course (lesson-plan/course-files.ts findCourseRoots: a folder that holds a file named like one of the
 * course's library documents). The course page uses the same finder to offer it in one line, and one yes brings it in through the
 * normal library import (importUploads) and hands it to the course setup, exactly as "find material" does. Reading only: nothing
 * on the disk is written, moved or run.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { DocRole } from "../../core/doc-role.ts";
import { shownCourseName } from "../../core/course-name.ts";
import { getFolder } from "../../store/folders.ts";
import { fileContentKey, heldContent, listDocs, TEXT_EXTS, zipEntries, zipFileSource } from "../../store/library.ts";
import { readSettings } from "../../store/settings.ts";
import { findCourseRoots } from "../lesson-plan/course-files.ts";
import { importUploads, type Upload } from "../library-import.ts";

export interface DiskExport {
	/** The folder or zip. */
	root: string;
	/** Files in it, nested zips and hidden files not counted. */
	files: number;
	/** Of those, the ones the folder's library does not hold yet (by name). */
	fresh: number;
	/** Old exams (an exam and its solutions are one). */
	exams: number;
	/** The one line the course page shows. */
	text: string;
}

const MAX_FILES = 3000;
const MAX_DEPTH = 5;
const norm = (s: string) => s.toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "").replace(/[^a-z0-9]+/g, " ").trim();
const hidden = (rel: string) => rel.split(/[\\/]/).some((seg) => seg.startsWith(".") || seg === "__MACOSX" || seg === "node_modules") || /(^|[\\/])(thumbs\.db|desktop\.ini)$/i.test(rel);

/** The files of a folder export (relative path with forward slashes, absolute path), nested zips and hidden files left out. */
export function exportFiles(root: string): { rel: string; abs: string }[] {
	const out: { rel: string; abs: string }[] = [];
	const walk = (dir: string, rel: string, depth: number) => {
		if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
		let kids: fs.Dirent[];
		try { kids = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const k of kids) {
			const r = rel ? `${rel}/${k.name}` : k.name;
			if (hidden(r)) continue;
			if (k.isDirectory()) walk(path.join(dir, k.name), r, depth + 1);
			else if (k.isFile() && !/\.zip$/i.test(k.name)) out.push({ rel: r, abs: path.join(dir, k.name) });
		}
	};
	walk(root, "", 0);
	return out;
}

const SOLUTION = /[\s_-]*\b(solutions?|sol|answers?|facit|losning\w*)\b/gi;
/** How many different old exams the file names show: in an "Old exams" folder or named like an exam, an exam and its solutions counted once. */
export function countExams(rels: readonly string[]): number {
	const keys = new Set<string>();
	for (const rel of rels) {
		const fwd = rel.replace(/\\/g, "/");
		const base = path.posix.basename(fwd);
		const inOldExams = /(^|\/)old[ _-]?exams?\//i.test(fwd);
		if (!inOldExams && !/^(old[ _-]?)?(re-?)?exam|^tenta|^omtenta/i.test(base)) continue;
		if (!/\.(pdf|docx?|txt|md)$/i.test(base)) continue;
		keys.add(norm(base).replace(SOLUTION, "").trim() || base.toLowerCase());
	}
	return keys.size;
}

const tokens = (s: string) => norm(s).split(" ").filter(Boolean);

/** Folders and zips under Downloads for a course: the planner's finder (a file named like one in the library), then a name that carries the course's slug or whole title. */
export function diskRootsFor(folder: string, searchRoots: readonly string[] = [path.join(os.homedir(), "Downloads")]): string[] {
	const f = getFolder(folder);
	const docs = listDocs(folder);
	const found = findCourseRoots(docs.map((d) => d.fileName ?? d.title), searchRoots);
	if (!f) return found;
	const title = new Set(tokens(shownCourseName(f)).filter((t) => t.length >= 3));
	for (const root of searchRoots) {
		let kids: fs.Dirent[];
		try { kids = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
		for (const k of kids) {
			if (!(k.isDirectory() || (k.isFile() && /\.zip$/i.test(k.name)))) continue;
			const p = path.join(root, k.name);
			if (found.includes(p)) continue;
			const t = tokens(k.name.replace(/\.zip$/i, ""));
			if (t.includes(folder) || (title.size > 0 && [...title].every((w) => t.includes(w)))) found.push(p);
		}
	}
	return found.filter((p) => !(/\.zip$/i.test(p) && found.includes(p.replace(/\.zip$/i, ""))));
}

/** A file the library can read (the import refuses the rest, so they are never "new"). */
const readable = (rel: string): boolean => { const ext = path.extname(rel).slice(1).toLowerCase(); return ext === "pdf" || ext === "pptx" || ext === "docx" || TEXT_EXTS.has(ext); };
/** Content keys of files on disk, kept while a file's size and time stay the same: a second look reads nothing again. */
const keys: Map<string, { stamp: string; hash: string }> = ((globalThis as { __lhDiskKeys?: Map<string, { stamp: string; hash: string }> }).__lhDiskKeys ??= new Map());
function diskHash(abs: string): string | null {
	let st: fs.Stats;
	try { st = fs.statSync(abs); } catch { return null; }
	const stamp = `${st.size}:${st.mtimeMs}`;
	const hit = keys.get(abs);
	if (hit?.stamp === stamp) return hit.hash;
	const k = fileContentKey(abs);
	if (!k) return null;
	keys.set(abs, { stamp, hash: k.hash });
	return k.hash;
}

/** One place in Downloads, compared with the course by content: its readable files, and those the course does not hold. */
function compare(root: string, held: ReturnType<typeof heldContent>): { files: string[]; fresh: string[] } | null {
	try {
		if (/\.zip$/i.test(root)) {
			// Only the zip's directory is read: each entry's crc and size say whether the course holds it.
			const fd = fs.openSync(root, "r");
			try {
				const entries = [...zipEntries(zipFileSource(fd, fs.fstatSync(fd).size))].filter((e) => !e.name.endsWith("/") && !hidden(e.name) && readable(e.name) && e.size > 0);
				return { files: entries.map((e) => e.name), fresh: entries.filter((e) => !held.crcs.has(e.key)).map((e) => e.name) };
			} finally { fs.closeSync(fd); }
		}
		const files = exportFiles(root).filter((x) => readable(x.rel));
		const fresh = files.filter((x) => { const h = diskHash(x.abs); return h !== null && !held.hashes.has(h); });
		return { files: files.map((x) => x.rel), fresh: fresh.map((x) => x.rel) };
	} catch { return null; }
}

/** The look must be on (Settings, General: "Look in Downloads for course files"). */
export const downloadsLookOn = (): boolean => readSettings()?.general?.lookInDownloads !== false;

/** The best course export on disk with files the course does not hold yet (compared by content), or null. */
export function findDiskExport(folder: string, searchRoots?: readonly string[]): DiskExport | null {
	return downloadsLook(folder, searchRoots).offer ?? null;
}

/**
 * What the look found, in plain words: an offer of only what is not held, or, once per place and content, a line saying it
 * looked and found nothing new (12 Nov: "it's double telling me to upload it again"). Reads Downloads only.
 */
export function downloadsLook(folder: string, searchRoots?: readonly string[]): { offer?: DiskExport; looked?: string } {
	const f = getFolder(folder);
	if (!f) return {};
	const held = heldContent(folder);
	const name = shownCourseName(f);
	let best: DiskExport | null = null;
	const nothing: string[] = [];
	for (const root of diskRootsFor(folder, searchRoots)) {
		const c = compare(root, held);
		if (!c || !c.files.length) continue;
		if (!c.fresh.length) { nothing.push(path.basename(root)); continue; }
		const exams = countExams(c.fresh);
		const fresh = c.fresh.length;
		const text = `I looked in your Downloads for ${name} and found ${path.basename(root)}: ${fresh === c.files.length ? `${fresh} file${fresh === 1 ? "" : "s"}` : `${fresh} of its ${c.files.length} files`} this course does not have yet${exams ? `, ${exams} old exam${exams === 1 ? "" : "s"} among them` : ""}. Bring ${fresh === 1 ? "it" : "them"} in?`;
		const cand: DiskExport = { root, files: c.files.length, fresh, exams, text };
		if (!best || cand.fresh > best.fresh) best = cand;
	}
	if (best) return { offer: best };
	if (!nothing.length) return {};
	return { looked: `I looked in your Downloads for ${name}: ${nothing.slice(0, 2).join(" and ")}${nothing.length > 2 ? ` and ${nothing.length - 2} more` : ""} hold${nothing.length === 1 ? "s" : ""} nothing this course does not already have.` };
}

export interface ImportStatus { phase: "importing" | "failed"; note?: string; startedAt: number }
const mem: Map<string, ImportStatus> = ((globalThis as { __lhDiskImport?: Map<string, ImportStatus> }).__lhDiskImport ??= new Map());
export const diskImportStatus = (folder: string): ImportStatus | undefined => mem.get(folder);

/** Uploads for one export root: every file of a folder (named from the export's own folder so the wrapper is dropped), or the zip itself. */
export function exportUploads(root: string): Upload[] {
	if (/\.zip$/i.test(root)) return [{ name: path.basename(root), file: root }];
	const wrap = path.basename(root);
	return exportFiles(root).map((x) => ({ name: `${wrap}/${x.rel}`, file: x.abs }));
}

export interface ImportDeps {
	/** Starts the course setup (or adds the files to it) for the roles imported; default: the real pipeline. */
	handOff?: (folder: string, roles: (DocRole | undefined)[]) => Promise<unknown>;
	searchRoots?: readonly string[];
}

/** The import already handed what came to the material pipeline (library-import.ts: sort, understand, connect, and the receipt); the plan waits for the learner. */
async function defaultHandOff(_folder: string, _roles: (DocRole | undefined)[]): Promise<unknown> {
	return undefined;
}

/**
 * The yes: brings the export in through the library import, then starts the setup (roles, old exams, skills, plan). The root is
 * found again here, never taken from the caller, so only a folder the finder offered can be imported. Returns at once; the
 * work goes on in the background and its state is `diskImportStatus` until it ends.
 */
export function startDiskImport(folder: string, deps: ImportDeps = {}): { started: boolean; reason?: string; done?: Promise<void> } {
	if (mem.get(folder)?.phase === "importing") return { started: false, reason: "Already importing." };
	const offer = findDiskExport(folder, deps.searchRoots);
	if (!offer) return { started: false, reason: "No course export found on this computer that the folder does not already hold." };
	mem.set(folder, { phase: "importing", startedAt: Date.now() });
	const done = (async () => {
		try {
			const r = await importUploads(folder, exportUploads(offer.root), "export");
			mem.delete(folder);
			if (!r.added.length) return;
			// Not awaited: the setup runs for minutes and records its own progress and failures in the setup state the page shows.
			void Promise.resolve((deps.handOff ?? defaultHandOff)(folder, r.added.map((d) => d.role))).catch(() => undefined);
		} catch (e) {
			mem.set(folder, { phase: "failed", note: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300), startedAt: Date.now() });
		}
	})();
	return { started: true, done };
}
