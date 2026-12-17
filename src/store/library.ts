/**
 * The study library: the course documents and notes that live in folders.
 * Uploads are COPIED in (the learner deletes course files after a course; the
 * study place keeps them). Plain files under the data folder:
 *   library/index.json          one row per document
 *   library/files/<id>.<ext>    the original upload
 *   library/text/<id>.json      its sections (a PDF page, a slide, a heading section, a note)
 *   library/text/<id>.md        the same text as one Markdown file, for the teacher's file tools
 * Text extraction is local: pdfjs for PDFs, a small ZIP reader for PPTX/DOCX.
 */

import { shownCourseName } from "../core/course-name.ts";
import * as buffer from "node:buffer";
import * as crypto from "node:crypto";
import { freeDiskBytes, mb } from "./disk.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { PATHS } from "../../config.ts";
import { fenceNumberedCode } from "../core/code-lines.ts";
import { emit } from "../core/events.ts";
import { guessLang, type StudyLang } from "../core/study-text.ts";
import { cleanHeading, extractConcepts, type LibraryConcepts } from "../core/concept-extract.ts";
import { curate } from "../core/concept-curation.ts";
import { curationStamp, loadCuration } from "./concept-curation.ts";
import { generalFrequencies } from "./general-words.ts";
import { guessRole, DOC_ROLES, type DocRole } from "../core/doc-role.ts";
import { isSourceOf, noiseOf } from "../core/material-noise.ts";
import { htmlTitle, htmlToMarkdown, pastedFileName } from "../core/html-doc.ts";
import type { DocKind, DocSection, LibraryDoc } from "../core/contracts.ts";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";
import { ensureFolderSlug, getFolder } from "./folders.ts";
import { forgetReading } from "./reading.ts";

const ROOT = () => path.join(PATHS.data, "library");
const INDEX = () => path.join(ROOT(), "index.json");
const FILES = () => path.join(ROOT(), "files");
const TEXT = () => path.join(ROOT(), "text");
/** Answers from "Deepen with Claude" or a pasted reply, one file per document. */
export const DEEPEN_DIR = () => path.join(ROOT(), "claude");


interface IndexFile {
	version: 1;
	docs: LibraryDoc[];
}

function readIndex(): IndexFile {
	try {
		const parsed = JSON.parse(fs.readFileSync(INDEX(), "utf8")) as IndexFile;
		return { version: 1, docs: Array.isArray(parsed.docs) ? parsed.docs.map((d) => ((d.role as string | undefined) === "canvas_page" ? { ...d, role: "web_page" as const } : d)) : [] };
	} catch {
		return { version: 1, docs: [] };
	}
}

function writeAtomic(file: string, data: string | Uint8Array): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, data);
	fs.renameSync(tmp, file);
}

let revision = 0;
/** Listeners told after every write of the library index (a document added, moved, deepened). One set per process, whichever module entry loaded this. */
const writeHooks = (): Set<() => void> => ((globalThis as { __lhLibraryWriteHooks?: Set<() => void> }).__lhLibraryWriteHooks ??= new Set());
export function onLibraryWrite(fn: () => void): () => void {
	writeHooks().add(fn);
	return () => writeHooks().delete(fn);
}
function writeIndex(index: IndexFile): void {
	writeAtomic(INDEX(), JSON.stringify(index, null, 1) + "\n");
	revision++;
	emit("chats-changed", {});
	for (const fn of [...writeHooks()]) { try { fn(); } catch { /* a listener never breaks a write */ } }
}

const validId = (id: string) => /^[a-z0-9]{6,32}$/.test(id);

export function listDocs(folder?: string): LibraryDoc[] {
	const docs = readIndex().docs;
	return (folder ? docs.filter((d) => d.folder === folder) : docs).sort((a, b) => a.folder.localeCompare(b.folder) || a.title.localeCompare(b.title));
}

export function getDoc(id: string): LibraryDoc | null {
	if (!validId(id)) return null;
	return readIndex().docs.find((d) => d.id === id) ?? null;
}

/** Slide code keeps its lines and loses the slide's line numbers (src/core/code-lines.ts); only slides and PDFs carry them. */
const fenceCode = (sections: DocSection[]): DocSection[] => sections.map((s) => { const text = fenceNumberedCode(s.text); return text === s.text ? s : { ...s, text }; });
const repaired = new Set<string>();

export function docSections(id: string): DocSection[] {
	if (!validId(id)) return [];
	try {
		const raw = (JSON.parse(fs.readFileSync(path.join(TEXT(), `${id}.json`), "utf8")) as { sections: DocSection[] }).sections;
		const kind = getDoc(id)?.kind;
		if (kind !== "pdf" && kind !== "pptx") return raw;
		const fixed = fenceCode(raw);
		// A document read before this repair has its flattened code in the text file the tutor reads: rewrite it once, in place.
		if (!repaired.has(id)) {
			repaired.add(id);
			if (fixed.some((x, i) => x !== raw[i])) { try { writeText(id, getDoc(id)?.title ?? id, fixed); } catch { /* the reader still gets the repaired text */ } }
		}
		return fixed;
	} catch {
		return [];
	}
}

/** The original upload on disk, for viewing it as it was. */
export function docFile(id: string): { file: string; doc: LibraryDoc } | null {
	const doc = getDoc(id);
	if (!doc?.ext) return null;
	const file = path.join(FILES(), `${id}.${doc.ext}`);
	return fs.existsSync(file) ? { file, doc } : null;
}

/** The Markdown text the teacher can read with its file tools. */
export function docTextPath(id: string): string {
	return path.join(TEXT(), `${id}.md`);
}

// ─── Text extraction ─────────────────────────────────────────────────────

/** Where zip bytes come from: a Buffer in memory, or a file on disk read piece by piece. */
export interface ZipSource { size: number; read(pos: number, len: number): Buffer }
export function zipFileSource(fd: number, size: number): ZipSource {
	return { size, read: (pos, len) => { const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos))); let got = 0; while (got < b.length) { const n = fs.readSync(fd, b, got, b.length - got, pos + got); if (n <= 0) break; got += n; } return got < b.length ? b.subarray(0, got) : b; } };
}
const bufferLimit = buffer.constants.MAX_LENGTH;

/** A zip's entries from its central directory; each entry's bytes are inflated only when read() is called (one at a time keeps memory near one entry). */
export function* zipEntries(input: Buffer | ZipSource): Generator<{ name: string; size: number; /** "crc:size" as contentKey gives it: an entry compared with what is held without unpacking it. */ key: string; read: () => Buffer | undefined }> {
	const src: ZipSource = Buffer.isBuffer(input) ? { size: input.length, read: (pos, len) => input.subarray(pos, pos + len) } : input;
	const tailLen = Math.min(src.size, 65_557);
	const tail = src.read(src.size - tailLen, tailLen);
	let eocd = -1;
	for (let i = tail.length - 22; i >= 0; i--) {
		if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
	}
	if (eocd < 0) throw new Error("not a zip file");
	const count = tail.readUInt16LE(eocd + 10);
	const dirSize = tail.readUInt32LE(eocd + 12);
	const dirAt = tail.readUInt32LE(eocd + 16);
	if (dirAt + dirSize > src.size) throw new Error("broken zip directory");
	// Only the (small) central directory is held; entry bytes are read from the source one entry at a time.
	const buf = src.read(dirAt, dirSize);
	let p = 0;
	for (let n = 0; n < count; n++) {
		if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("broken zip directory");
		const method = buf.readUInt16LE(p + 10);
		const crc = buf.readUInt32LE(p + 16);
		const compressed = buf.readUInt32LE(p + 20);
		const inflatedSize = buf.readUInt32LE(p + 24);
		const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
		const local = buf.readUInt32LE(p + 42);
		const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
		p += 46 + nameLen + extraLen + commentLen;
		yield {
			name,
			size: inflatedSize,
			key: `${(crc >>> 0).toString(16)}:${inflatedSize}`,
			read: () => {
				const head = src.read(local, 30);
				if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) return undefined;
				const dataStart = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
				const data = src.read(dataStart, compressed);
				if (data.length < compressed) throw new Error("zip is cut off");
				if (method === 0) return Buffer.from(data);
				// Zip-bomb check by disk, not by a fixed size: one entry may inflate only to what the disk can still hold.
				if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: Math.min(freeDiskBytes(ROOT()), bufferLimit) });
				return undefined;
			},
		};
	}
}

/** A minimal ZIP reader: every stored and deflated entry. Enough for Office files. */
export function unzip(buf: Buffer): Map<string, Buffer> {
	const out = new Map<string, Buffer>();
	for (const e of zipEntries(buf)) {
		const data = e.read();
		if (data) out.set(e.name, data);
	}
	return out;
}

const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, "&");

function pptxSections(files: Map<string, Buffer>): DocSection[] {
	const slides = [...files.keys()]
		.map((name) => name.match(/^ppt\/slides\/slide(\d+)\.xml$/))
		.filter((m): m is RegExpMatchArray => m !== null)
		.sort((a, b) => Number(a[1]) - Number(b[1]));
	return slides.map((m, i) => {
		const xml = files.get(m[0])!.toString("utf8");
		const paragraphs = [...xml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)]
			.map((p) => [...p[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => xmlText(t[1]!)).join(""))
			.filter((t) => t.trim());
		const notesFile = files.get(`ppt/notesSlides/notesSlide${m[1]}.xml`);
		const notes = notesFile ? [...notesFile.toString("utf8").matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => xmlText(t[1]!)).join(" ").trim() : "";
		const [title = `Slide ${i + 1}`, ...body] = paragraphs;
		const text = [...body.map((b) => `- ${b}`), ...(notes ? ["", `Speaker notes: ${notes}`] : [])].join("\n");
		return { id: `s${i + 1}`, title: title.trim(), page: i + 1, text };
	});
}

function docxSections(files: Map<string, Buffer>): DocSection[] {
	const xml = files.get("word/document.xml")?.toString("utf8") ?? "";
	const sections: DocSection[] = [];
	let current: DocSection = { id: "s1", title: "", text: "" };
	for (const p of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
		const text = [...p[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((t) => xmlText(t[1]!)).join("");
		if (!text.trim()) continue;
		const style = p[0].match(/<w:pStyle\s+w:val="([^"]+)"/)?.[1] ?? "";
		const level = style.match(/^(?:Heading|Rubrik|Title)(\d?)$/i);
		if (level) {
			if (current.text.trim() || current.title) sections.push(current);
			current = { id: `s${sections.length + 1}`, title: text.trim(), text: "" };
		} else {
			current.text += (current.text ? "\n\n" : "") + text;
		}
	}
	if (current.text.trim() || current.title) sections.push(current);
	return sections.map((s, i) => ({ ...s, id: `s${i + 1}` }));
}

/** Markdown/plain text: one section per heading (#, ##, ###), or per ~600 words when there are none. */
export function markdownSections(text: string, fallbackTitle: string): DocSection[] {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const sections: DocSection[] = [];
	let current: DocSection = { id: "s1", title: "", text: "" };
	for (const line of lines) {
		const h = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
		if (h) {
			if (current.text.trim() || current.title) sections.push(current);
			current = { id: "", title: h[2]!.trim(), text: "" };
		} else {
			current.text += `${line}\n`;
		}
	}
	if (current.text.trim() || current.title) sections.push(current);
	const split: DocSection[] = [];
	for (const s of sections) {
		const paras = s.text.trim().split(/\n{2,}/);
		let buf: string[] = [], words = 0, part = 0;
		const push = () => {
			split.push({ id: "", title: part === 0 ? s.title || (split.length === 0 ? fallbackTitle : "") : `${s.title || fallbackTitle} (cont.)`, text: buf.join("\n\n") });
			buf = []; words = 0; part++;
		};
		for (const para of paras) {
			buf.push(para);
			words += para.split(/\s+/).length;
			if (words > 600) push();
		}
		if (buf.length || part === 0) push();
	}
	return split.map((s, i) => ({ ...s, id: `s${i + 1}`, text: s.text.trim() }));
}

/**
 * Running headers and footers ("ML2301 Lecture 3 - Classification … Slide 1/9", "RT1101 Övning 1 … 1 / 4"):
 * a line at the top or bottom of at least half the pages (three or more), the same once its numbers are
 * ignored, is the page furniture, not the text. Exported for the test.
 */
export function dropRunningLines(pages: string[]): string[] {
	if (pages.length < 3) return pages;
	const key = (l: string) => l.replace(/[*#_`]/g, "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
	const edges = (text: string) => {
		const lines = text.split("\n").map((l, i) => ({ l, i })).filter((x) => x.l.trim());
		return [...lines.slice(0, 2), ...lines.slice(-2)];
	};
	const count = new Map<string, number>();
	for (const p of pages) for (const k of new Set(edges(p).map((x) => key(x.l)).filter((k) => k.length >= 3))) count.set(k, (count.get(k) ?? 0) + 1);
	const furniture = new Set([...count].filter(([, n]) => n >= Math.max(3, pages.length / 2)).map(([k]) => k));
	if (!furniture.size) return pages;
	return pages.map((p) => {
		const drop = new Set(edges(p).filter((x) => furniture.has(key(x.l))).map((x) => x.i));
		return p.split("\n").filter((_, i) => !drop.has(i)).join("\n");
	});
}

/** A PDF page's Markdown: the first heading becomes the section title. */
function pdfSection(markdown: string, page: number): DocSection {
	const lines = markdown.split("\n");
	const headingAt = lines.findIndex((l) => /^#{1,6}\s/.test(l));
	let title = `Page ${page}`;
	// Only a real title names the page: the converter also marks sentence fragments and figure labels as
	// headings ("sleep for N seconds"), and those stay in the text.
	if (headingAt >= 0 && headingAt < 4) {
		const heading = cleanHeading(lines[headingAt]!.replace(/^#{1,6}\s+/, "").trim());
		if (heading) {
			title = heading;
			lines.splice(headingAt, 1);
		}
	} else {
		const first = lines.find((l) => l.trim());
		const heading = first && first.length < 90 && !/[.:;]$/.test(first.trim()) ? cleanHeading(first.replace(/^\*\*|\*\*$/g, "").trim()) : null;
		if (heading) {
			title = heading;
			lines.splice(lines.indexOf(first!), 1);
		}
	}
	return { id: `s${page}`, title, page, text: lines.join("\n").trim() };
}

export type Extracted = { sections: DocSection[]; notice?: string };

/** What to tell the learner about pages that are only images. */
export function scannedNotice(sections: readonly DocSection[]): string | undefined {
	const n = sections.filter((s) => s.scanned).length;
	if (!n) return undefined;
	const all = n === sections.length;
	return `${all ? "This PDF is a scan" : `${n} page${n === 1 ? " is a scanned image" : "s are scanned images"}`}: no text to read yet. "Read scanned pages" has Claude transcribe ${all || n > 1 ? "them" : "it"}.`;
}

/** Puts transcribed text into scanned pages (page number -> Markdown) and re-indexes the document. */
export function fillScannedPages(id: string, pages: ReadonlyMap<number, string>): LibraryDoc | null {
	const index = readIndex();
	const doc = index.docs.find((d) => d.id === id);
	if (!doc) return null;
	const sections = docSections(id).map((s) => {
		const text = s.scanned && s.page !== undefined ? pages.get(s.page)?.trim() : undefined;
		if (!text) return s;
		const { scanned: _scanned, ...rest } = s;
		return { ...rest, text: clean(text) };
	});
	writeText(id, doc.title, sections);
	const notice = scannedNotice(sections);
	if (notice) doc.notice = notice;
	else delete doc.notice;
	doc.words = wordCount(sections);
	doc.lang = guessLang(sections.map((s) => s.text).join(" ").slice(0, 20_000));
	doc.updatedAt = new Date().toISOString();
	writeIndex(index);
	return doc;
}

/** Superscripts, subscripts and vulgar fractions: NFKC would flatten "ω0²" into "ω02" and "s²" into "s2". */
const KEEP_FORM = /[²³¹¼-¾⁰-₟⅐-⅟]/u;
/** Clean what extraction leaves behind: ligatures (ﬁ), soft hyphens, odd spaces; formulas keep their ² and ₀. */
export const clean = (s: string) => s.normalize("NFC").replace(/[^\u0000-\u007F]/gu, (ch) => (KEEP_FORM.test(ch) ? ch : ch.normalize("NFKC"))).replace(/­/g, "").replace(/[   ]/g, " ");

/** File endings read as plain text: notes, LaTeX, code and data that a course hands out. */
export const TEXT_EXTS = new Set(["txt", "md", "markdown", "tex", "rst", "org", "adoc", "csv", "tsv", "json", "yaml", "yml", "xml", "html", "htm", "py", "m", "r", "jl", "c", "h", "cpp", "hpp", "java", "js", "ts", "sql", "log"]);

export async function extractText(bytes: Uint8Array, fileName: string): Promise<{ kind: DocKind; ext: string } & Extracted> {
	const ext = (path.extname(fileName).slice(1) || "txt").toLowerCase();
	const base = path.basename(fileName, path.extname(fileName));
	const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
	const tidy = (x: Extracted): Extracted => ({ ...x, sections: x.sections.map((s) => ({ ...s, title: clean(s.title), text: ext === "pdf" || ext === "pptx" || isPdf ? fenceNumberedCode(clean(s.text)) : clean(s.text) })) });
	if (isPdf) {
		// A plain copy: pdfjs refuses Node Buffers and detaches what it is given.
		const pdf = await convertPdf(new Uint8Array(bytes));
		if (pdf.kind === "unreadable") throw new Error("This PDF could not be opened: it is damaged or password-protected. Save an unprotected copy (print to PDF) and add that.");
		// No page limit: however many pages, they are read one after another.
		// A scanned page is kept as an empty "scanned" section in its place, so it can be transcribed later.
		const texts = pdf.pages.filter((p) => p.kind === "text");
		const cleaned = new Map(dropRunningLines(texts.map((p) => (p as { markdown: string }).markdown)).map((m, i) => [texts[i]!.number, m]));
		const sections = pdf.pages.flatMap((p): DocSection[] => (p.kind === "text" ? [pdfSection(cleaned.get(p.number) ?? p.markdown, p.number)] : p.kind === "image-only" ? [{ id: `s${p.number}`, title: `Page ${p.number}`, page: p.number, text: "", scanned: true }] : []));
		if (!sections.length) throw new Error("This PDF has no pages. Check that the file is the right one and add it again.");
		return { kind: "pdf", ext: "pdf", ...tidy({ sections, ...(scannedNotice(sections) ? { notice: scannedNotice(sections)! } : {}) }) };
	}
	if (ext === "pptx" || ext === "docx") {
		let files: Map<string, Buffer>;
		try {
			files = unzip(Buffer.from(bytes));
		} catch {
			throw new Error(`This ${ext.toUpperCase()} file could not be opened. Re-export it from the original program (or save as PDF) and add that.`);
		}
		const sections = ext === "pptx" ? pptxSections(files) : docxSections(files);
		if (!sections.length) throw new Error(`No text found in this ${ext.toUpperCase()} file. If it holds only pictures, save it as PDF and add that; scanned pages can be read with Claude.`);
		return { kind: ext, ext, ...tidy({ sections }) };
	}
	if (["ppt", "doc", "key", "pages", "odt", "odp"].includes(ext)) throw new Error(`.${ext} files are not supported. Save it as PDF, PPTX or DOCX.`);
	// Anything else is read as text only when its name says it is text (notes, LaTeX, code, data).
	if (!TEXT_EXTS.has(ext)) throw new Error(`.${ext} files cannot be added. Add PDF, PPTX, DOCX, Markdown or text files.`);
	const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
	if (/\u0000/.test(text.slice(0, 2000))) throw new Error("This looks like a binary file, not text. Save it as PDF, DOCX or plain text and add that.");
	if (ext === "html" || ext === "htm") {
		const sections = markdownSections(htmlToMarkdown(text), htmlTitle(text) ?? base);
		if (!sections.some((s) => s.text.trim())) throw new Error("No readable text found in this web page. Open it, select the text, and use Paste text instead.");
		return { kind: "html", ext: "html", ...tidy({ sections }) };
	}
	return { kind: ext === "md" || ext === "markdown" ? "md" : "txt", ext: ext === "markdown" ? "md" : ext === "md" ? "md" : "txt", ...tidy({ sections: markdownSections(text, base) }) };
}

function writeText(id: string, title: string, sections: readonly DocSection[]): void {
	writeAtomic(path.join(TEXT(), `${id}.json`), JSON.stringify({ sections }, null, 1));
	const md = [`# ${title}`, ...sections.map((s) => `## ${s.title || "Untitled"}${s.page && s.title !== `Page ${s.page}` ? ` (page ${s.page})` : ""}\n\n${s.text}`)].join("\n\n");
	writeAtomic(docTextPath(id), md + "\n");
}

const wordCount = (sections: readonly DocSection[]) => sections.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
const newId = () => crypto.randomBytes(6).toString("hex");

/** What "the same file" means everywhere (every door, the Downloads look): the bytes' sha256, and crc32 with the size for zip entries. */
export function contentKey(bytes: Uint8Array): { hash: string; crc: string } {
	return { hash: crypto.createHash("sha256").update(bytes).digest("hex"), crc: `${(zlib.crc32(bytes) >>> 0).toString(16)}:${bytes.length}` };
}

/** The same key for a file on disk, read 1 MB at a time (a course book never sits whole in memory). */
export function fileContentKey(file: string): { hash: string; crc: string } | null {
	let fd: number;
	try { fd = fs.openSync(file, "r"); } catch { return null; }
	try {
		const h = crypto.createHash("sha256");
		const buf = Buffer.alloc(1 << 20);
		let crc = 0, size = 0, n = 0;
		while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
			const piece = buf.subarray(0, n);
			h.update(piece);
			crc = zlib.crc32(piece, crc);
			size += n;
		}
		return { hash: h.digest("hex"), crc: `${(crc >>> 0).toString(16)}:${size}` };
	} catch { return null; } finally { fs.closeSync(fd); }
}

/** What a folder holds, by content: every document's sha256 and "crc:size". */
export function heldContent(folder: string): { hashes: Set<string>; crcs: Set<string> } {
	const docs = readIndex().docs.filter((d) => d.folder === folder);
	return { hashes: new Set(docs.flatMap((d) => (d.hash ? [d.hash] : []))), crcs: new Set(docs.flatMap((d) => (d.crc ? [d.crc] : []))) };
}

/** The first 600 characters of the text, without joining the whole text first (a course book is megabytes). */
function headOf(sections: readonly DocSection[]): string {
	let out = "";
	for (const s of sections) {
		out += [s.title, s.text.slice(0, 600)].filter(Boolean).join("\n") + "\n";
		if (out.length >= 600) break;
	}
	return out.slice(0, 600);
}

/**
 * Adds a file unless the folder already holds the same bytes (whatever its name): then the document already there comes back
 * with `duplicate`, and nothing is read or written. A file that is not material (core/material-noise.ts) is kept but set aside.
 */
export async function addDocumentOnce(input: { folder: string; fileName: string; bytes: Uint8Array; title?: string }): Promise<{ doc: LibraryDoc; duplicate: boolean }> {
	const need = input.bytes.length * 2;
	const free = freeDiskBytes(ROOT());
	if (need > free) throw new Error(`Not enough disk space: this file needs about ${mb(need)} and ${mb(free)} is free. Free some space on the disk and add it again.`);
	const folder = ensureFolderSlug(input.folder);
	const key = contentKey(input.bytes);
	const held = readIndex().docs.find((d) => d.folder === folder && d.hash === key.hash);
	if (held) return { doc: held, duplicate: true };
	const extracted = await extractText(input.bytes, input.fileName);
	const id = newId();
	const title = (input.title?.trim() || path.basename(input.fileName, path.extname(input.fileName))).slice(0, 160);
	fs.mkdirSync(FILES(), { recursive: true });
	writeAtomic(path.join(FILES(), `${id}.${extracted.ext}`), input.bytes);
	writeText(id, title, extracted.sections);
	const now = new Date().toISOString();
	const lang: StudyLang = guessLang(extracted.sections.map((s) => s.text).join("\n").slice(0, 20_000));
	const doc: LibraryDoc = {
		id, folder, title, kind: extracted.kind, ext: extracted.ext, fileName: path.basename(input.fileName), lang,
		sections: extracted.sections.length, words: wordCount(extracted.sections), addedAt: now, updatedAt: now,
		...(extracted.notice ? { notice: extracted.notice } : {}), hash: key.hash, crc: key.crc,
	};
	const noise = noiseOf({ fileName: doc.fileName, kind: doc.kind, words: doc.words, head: headOf(extracted.sections), scanned: extracted.sections.some((s) => s.scanned) });
	if (noise) doc.setAside = noise;
	const guess = guessRole({ title, fileName: input.fileName, kind: extracted.kind, sections: extracted.sections });
	if (guess.role) { doc.role = guess.role; doc.roleBy = guess.by!; doc.roleReason = guess.reason; }
	if (!guess.role || guess.unsure) doc.roleUnsure = true;
	const index = readIndex();
	index.docs.push(doc);
	writeIndex(index);
	return { doc, duplicate: false };
}

export async function addDocument(input: { folder: string; fileName: string; bytes: Uint8Array; title?: string }): Promise<LibraryDoc> {
	return (await addDocumentOnce(input)).doc;
}

/** A folder's documents that are material: what the sort, the skill map, the exams and the learner model read. */
export function studyDocs(folder?: string): LibraryDoc[] {
	return listDocs(folder).filter((d) => !d.setAside);
}

/**
 * The pass every folder gets on its next course-page view (and at start): documents stored before contents were compared get
 * their key from the stored original; then what is not material is set aside: noise (core/material-noise.ts), a second copy of
 * the same bytes (the first one stays), and the LaTeX source of a PDF that is kept. Nothing is deleted; a file the learner
 * chose to keep stays. One write, only when something changed. Returns what it did.
 */
export function sweepFolder(folder: string): { keyed: number; setAside: number } {
	const index = readIndex();
	const docs = index.docs.filter((d) => d.folder === folder && d.kind !== "note");
	let keyed = 0, setAside = 0;
	const mark = (d: LibraryDoc, why: string) => { if (!d.keep && !d.setAside) { d.setAside = why; setAside++; } };
	// Only documents from before this pass are read: a new one was looked at when it was added.
	for (const d of docs) {
		if (d.hash || !d.ext) continue;
		const k = fileContentKey(path.join(FILES(), `${d.id}.${d.ext}`));
		if (!k) continue;
		d.hash = k.hash; d.crc = k.crc; keyed++;
		let sections: DocSection[] = [];
		try { sections = (JSON.parse(fs.readFileSync(path.join(TEXT(), `${d.id}.json`), "utf8")) as { sections: DocSection[] }).sections; } catch { /* no text: judged by its word count */ }
		const why = noiseOf({ fileName: d.fileName, kind: d.kind, words: d.words, head: headOf(sections), scanned: sections.some((s) => s.scanned) || Boolean(d.notice) });
		if (why) mark(d, why);
		// A role a name gave before the rules learnt that a name cannot say whose a file is ("assignment") or what code is ("f1.m"): the model looks again.
		if (d.roleBy === "name" || d.roleBy === "content") {
			const g = guessRole({ title: d.title, fileName: d.fileName, kind: d.kind, sections });
			if (g.unsure || g.role !== d.role) d.roleUnsure = true;
		}
	}
	const first = new Map<string, LibraryDoc>();
	for (const d of [...docs].sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id))) {
		if (!d.hash || d.setAside) continue;
		const was = first.get(d.hash);
		if (was) mark(d, `the same file as "${was.title}", which is kept`);
		else first.set(d.hash, d);
	}
	for (const d of docs) {
		if (d.setAside) continue;
		const pdf = docs.find((p) => p !== d && !p.setAside && isSourceOf(d, p));
		if (pdf) mark(d, `the LaTeX source of "${pdf.title}" (the PDF), which is kept`);
	}
	if (keyed || setAside) writeIndex(index);
	return { keyed, setAside };
}

/** Pasted text (or a pasted page's source) as a document: it goes through the same reader as a file. Not a note: it is not the learner's own writing. */
export async function addPasted(input: { folder: string; title?: string; text: string }): Promise<LibraryDoc> {
	if (!input.text.trim()) throw new Error("Nothing was pasted. Paste the text into the box, then press Add to folder.");
	return addDocument({ folder: input.folder, fileName: pastedFileName(input.title ?? "", input.text), bytes: new TextEncoder().encode(input.text), ...(input.title?.trim() ? { title: input.title.trim() } : {}) });
}

export function saveNote(input: { id?: string; folder: string; title: string; text: string }): LibraryDoc {
	const folder = ensureFolderSlug(input.folder);
	const index = readIndex();
	const existing = input.id ? index.docs.find((d) => d.id === input.id && d.kind === "note") : undefined;
	if (input.id && !existing) throw new Error("No such note.");
	if (!existing && !input.title.trim() && !input.text.trim()) throw new Error("This note is empty: write something (or dictate) first.");
	const id = existing?.id ?? newId();
	const title = input.title.trim().slice(0, 160) || "Untitled note";
	const sections = markdownSections(input.text, title);
	writeText(id, title, sections.length ? sections : [{ id: "s1", title, text: "" }]);
	writeAtomic(path.join(TEXT(), `${id}.note.md`), input.text);
	const now = new Date().toISOString();
	const doc: LibraryDoc = {
		...(existing ?? { addedAt: now }), id, folder, title, kind: "note", lang: guessLang(input.text || title), sections: sections.length,
		words: wordCount(sections), updatedAt: now,
	} as LibraryDoc;
	index.docs = existing ? index.docs.map((d) => (d.id === id ? doc : d)) : [...index.docs, doc];
	writeIndex(index);
	return doc;
}

/** A note's own Markdown, as the learner wrote it. */
export function noteSource(id: string): string | null {
	const doc = getDoc(id);
	if (doc?.kind !== "note") return null;
	try {
		return fs.readFileSync(path.join(TEXT(), `${id}.note.md`), "utf8");
	} catch {
		return "";
	}
}

export function updateDoc(id: string, patch: { title?: string; folder?: string; lang?: StudyLang; role?: DocRole; roleBy?: "model"; roleReason?: string; roleAsked?: number; graded?: LibraryDoc["graded"] | null; keep?: boolean }): LibraryDoc | null {
	const index = readIndex();
	const doc = index.docs.find((d) => d.id === id);
	if (!doc) return null;
	if (patch.keep) { doc.keep = true; delete doc.setAside; }
	if (patch.roleAsked !== undefined) doc.roleAsked = patch.roleAsked;
	if (patch.graded === null) delete doc.graded;
	else if (patch.graded) doc.graded = patch.graded;
	if (patch.title?.trim()) doc.title = patch.title.trim().slice(0, 160);
	if (patch.folder) doc.folder = ensureFolderSlug(patch.folder);
	if (patch.lang === "en" || patch.lang === "sv") doc.lang = patch.lang;
	if (patch.role && (DOC_ROLES as readonly string[]).includes(patch.role)) {
		doc.role = patch.role;
		doc.roleBy = patch.roleBy ?? "you";
		if (doc.roleBy === "you") { delete doc.roleUnsure; delete doc.roleReason; }
		else if (patch.roleReason?.trim()) doc.roleReason = patch.roleReason.trim().slice(0, 200);
	}
	doc.updatedAt = new Date().toISOString();
	writeIndex(index);
	return doc;
}

export function deleteDoc(id: string): boolean {
	const index = readIndex();
	const doc = index.docs.find((d) => d.id === id);
	if (!doc) return false;
	index.docs = index.docs.filter((d) => d.id !== id);
	writeIndex(index);
	for (const f of [path.join(FILES(), `${id}.${doc.ext}`), path.join(TEXT(), `${id}.json`), docTextPath(id), path.join(TEXT(), `${id}.note.md`)]) {
		try { fs.unlinkSync(f); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; /* not every document has every file (no note, no text yet); a file that exists but cannot be removed is a real error */ }
	}
	forgetReading(id);
	return true;
}

/** A folder's documents move with it when the folder goes; they are never deleted silently. */
export function reassignFolder(from: string, to: string): number {
	const index = readIndex();
	let moved = 0;
	for (const d of index.docs) if (d.folder === from) { d.folder = to; moved++; }
	if (moved) writeIndex(index);
	return moved;
}

export function setDeepened(id: string, at: string): void {
	const index = readIndex();
	const doc = index.docs.find((d) => d.id === id);
	if (!doc) return;
	doc.deepenedAt = at;
	doc.updatedAt = at;
	writeIndex(index);
}

/** Terms an answer named for each document (its names and aliases), for the extractor to look for. */
export function deepenedTerms(): Map<string, string[]> {
	const out = new Map<string, string[]>();
	if (!fs.existsSync(DEEPEN_DIR())) return out;
	for (const f of fs.readdirSync(DEEPEN_DIR()).filter((x) => x.endsWith(".json"))) {
		try {
			const s = JSON.parse(fs.readFileSync(path.join(DEEPEN_DIR(), f), "utf8")) as { concepts: { name: string; aliases?: string[] }[] };
			out.set(f.slice(0, -5), s.concepts.flatMap((c) => [c.name, ...(c.aliases ?? [])]));
		} catch (e) { console.warn(`Skipped an unreadable concept answer (${f}); deepen that document again to rebuild it.`, e); }
	}
	return out;
}

// ─── Concepts from the whole library ────────────────────────────────────

// On globalThis: the boot prewarm (instrumentation) and each route are separate bundles with their own copy of this
// module, so module-level caches would be warmed where nobody reads them.
type ConceptCaches = { cache: { key: string; value: LibraryConcepts } | null; curated: { key: string; value: LibraryConcepts } | null };
const G = ((globalThis as { __lhConceptCaches?: ConceptCaches }).__lhConceptCaches ??= { cache: null, curated: null });

/**
 * Concept names that must survive re-extraction: those the learner has evidence on (units of learner/skills.json under
 * "@concept:", the concepts of mind/notes.jsonl) and those curation kept, glossed or placed. Read straight from the files (learner.ts imports this module).
 */
function evidenceNames(): string[] {
	const names = new Set<string>();
	try {
		const skills = JSON.parse(fs.readFileSync(path.join(PATHS.data, "learner", "skills.json"), "utf8")) as Record<string, unknown>;
		for (const k of Object.keys(skills)) if (k.startsWith("@concept:")) names.add(k.slice("@concept:".length));
	} catch { /* no learner data yet */ }
	try {
		for (const line of fs.readFileSync(path.join(PATHS.data, "mind", "notes.jsonl"), "utf8").split(/\r?\n/)) {
			if (!line.trim()) continue;
			try {
				const cs = (JSON.parse(line) as { concepts?: unknown }).concepts;
				if (Array.isArray(cs)) for (const c of cs) if (typeof c === "string") names.add(c);
			} catch { /* a bad line */ }
		}
	} catch { /* no notes yet */ }
	// Curation the model already paid for: a name judged a keeper (or glossed, or placed in the tree) survives
	// re-extraction. A name judged drop or merged away may go (the latest quality verdict decides).
	try {
		const verdict = new Map<string, string>(), glossed = new Set<string>(), placed = new Set<string>();
		for (const line of fs.readFileSync(path.join(PATHS.data, "mind", "curation.jsonl"), "utf8").split(/\r?\n/)) {
			if (!line.trim()) continue;
			try {
				const r = JSON.parse(line) as { kind?: string; name?: string; verdict?: string; text?: string };
				if (typeof r.name !== "string") continue;
				if (r.kind === "quality" && r.verdict) verdict.set(r.name, r.verdict);
				else if (r.kind === "gloss" && typeof r.text === "string" && r.text.trim()) glossed.add(r.name);
			} catch { /* a bad line */ }
		}
		try {
			const home = (JSON.parse(fs.readFileSync(path.join(PATHS.data, "mind", "tree.json"), "utf8")) as { home?: Record<string, unknown> }).home;
			if (home && typeof home === "object") for (const k of Object.keys(home)) placed.add(k);
		} catch { /* no tree yet */ }
		for (const n of new Set([...verdict.keys(), ...glossed, ...placed])) {
			const v = verdict.get(n);
			if (v === "drop" || v === "merge") continue;
			if (v === "keep" || glossed.has(n) || placed.has(n)) names.add(n);
		}
	} catch { /* not curated yet */ }
	return [...names];
}

/** The extractor's output alone: every document's concepts and text links, recomputed when the library changes. */
/** Bump with any change to core/concept-extract.ts (tests/study-library.test.ts pins its hash). The source text is no key: the bundler rewrites it. */
export const EXTRACT_CACHE_VERSION = "2";

export function rawLibraryConcepts(): LibraryConcepts {
	// What was set aside (empty, generated, a second copy) is not material: its words are not concepts.
	const docs = readIndex().docs.filter((d) => !d.setAside);
	const key = docs.map((d) => `${d.id}:${d.updatedAt}:${d.lang}`).join("|");
	if (G.cache?.key === key) return G.cache.value;
	const extra = deepenedTerms();
	// The extraction costs ~6 s of CPU (30+ s on a busy machine). It depends only on the documents and these
	// inputs, so a restart reads the last result from disk instead of recomputing it.
	const keep = evidenceNames();
	const inputs = crypto.createHash("sha1").update(EXTRACT_CACHE_VERSION).update(JSON.stringify([key, [...extra].sort(), [...keep].sort()])).digest("hex");
	const file = path.join(PATHS.data, "mind", "library-concepts.cache.json");
	try {
		const disk = JSON.parse(fs.readFileSync(file, "utf8")) as { inputs?: string; value?: LibraryConcepts };
		if (disk.inputs === inputs && disk.value) { G.cache = { key, value: disk.value }; return disk.value; }
	} catch { /* no cache yet, or unreadable: compute */ }
	const value = extractConcepts(docs.map((d) => ({ id: d.id, folder: d.folder, folderTitle: folderTitle(d.folder), title: d.title, lang: (d.lang === "sv" ? "sv" : "en") as StudyLang,sections: docSections(d.id), ...(extra.get(d.id) ? { extraTerms: extra.get(d.id)! } : {}) })), { general: generalFrequencies(), keep });
	G.cache = { key, value };
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const tmp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ inputs, value }));
		fs.renameSync(tmp, file);
	} catch { /* a cache that cannot be written is only slower */ }
	return value;
}

/** What the rest of the app sees: the extraction with the curation verdicts applied (dropped, merged, homonyms split). */
export function libraryConcepts(): LibraryConcepts {
	const raw = rawLibraryConcepts();
	const key = `${G.cache?.key ?? ""}#${curationStamp()}`;
	if (G.curated?.key === key) return G.curated.value;
	const folderOf = new Map(readIndex().docs.map((d) => [d.id, d.folder]));
	const value = curate(raw, (doc) => folderOf.get(doc), loadCuration());
	G.curated = { key, value };
	return value;
}

export function libraryRevision(): number {
	return revision;
}

export function folderTitle(slug: string): string {
	const f = getFolder(slug);
	return f ? shownCourseName(f) : slug;
}
