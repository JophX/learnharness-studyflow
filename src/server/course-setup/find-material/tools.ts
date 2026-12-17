/**
 * The helper's hands for "Find course material": open a course page, download a file, clone a repository, search for the
 * course code, finish. Every tool goes through the code's own boundary (scope.ts) and polite fetcher (net.ts), so the
 * cheap model chooses WHAT to look at, never WHETHER something is in the course. Everything it finds is staged on disk
 * (hash-deduplicated, with a source list), and run.ts imports the stage into the course folder.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { toToolResult } from "../../../agent/tool-execute.ts";
import { guessRole, type DocRole } from "../../../core/doc-role.ts";
import { decodeEntities, htmlTitle, htmlToMarkdown, looksLikeHtml } from "../../../core/html-doc.ts";
import type { SearchProvider } from "../../../core/search.ts";
import { docFile, listDocs, TEXT_EXTS } from "../../../store/library.ts";
export interface Problem { what: string; why: string; fix: string }
import { cloneShallow, type RepoFile } from "./git.ts";
import type { Net } from "./net.ts";
import { canonicalUrl, dec, isDocUrl, normCode, parseHttp, rankLink, repoCloneUrl, type FromPage, type Scope } from "./scope.ts";

// ─── What was found ───────────────────────────────────────────────────────

export interface Staged { rel: string; abs: string; sha1: string; size: number; from: string; label: string }
export interface Source { url: string; foundOn?: string; what: string; saved?: string }

export const LABEL_OF: Record<DocRole, string> = {
	course_pm: "course plans", lecture_notes: "lecture notes", lecture_slides: "slides", exercise: "exercise sets", formula_sheet: "formula sheets",
	old_exam: "old exams", exam_solutions: "exam solutions", assignment_instructions: "labs and assignments", web_page: "web pages", reading: "articles", course_code: "code files", own_work: "pieces of your own work", feedback: "feedback on your work", other: "other files",
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const SINGULAR: Record<string, string> = { "old exams": "old exam", slides: "slide", "web pages": "web page", "code files": "code file", "other files": "other file" };

const DOC_FORMATS = new Set(["pdf", "pptx", "docx"]);
const BINARY_EXT = /\.(png|jpe?g|gif|bmp|webp|svg|ico|tiff?|mp[34]|m4a|wav|ogg|flac|mov|avi|mkv|webm|woff2?|ttf|otf|eot|exe|dll|so|dylib|class|jar|o|a|obj|pyc|bin|dat|iso|dmg|apk|7z|rar|gz|tgz|bz2|xz|ds_store)$/i;
const NOISE_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|composer\.lock)$|\.min\.(js|css)$|\.map$/i;
/** A text/data file bigger than this cannot be read as a document (it would fill memory), so it is reported instead. */
const MAX_TEXT_BYTES = 25 * 1024 * 1024;

export const safeName = (s: string, max = 110): string => {
	const t = s.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").replace(/^[.\s-]+|[\s.]+$/g, "");
	return (t.slice(0, max).trim() || "untitled");
};
const extOf = (name: string): string => path.posix.extname(name).slice(1).toLowerCase();
const kindOfExt = (ext: string): string => (ext === "html" || ext === "htm" ? "html" : ext);

export function labelFor(name: string, code = false): string {
	const base = path.posix.basename(name);
	const ext = extOf(base);
	const r = guessRole({ title: base.replace(/\.[^.]+$/, ""), fileName: base, kind: kindOfExt(ext), sections: [] });
	if (r.role) return LABEL_OF[r.role];
	return code ? "code files" : "other files";
}

/** "found 34 files: 12 slides, 6 old exams, 4 web pages and 12 other" */
export function progressLine(items: readonly { label: string }[]): string {
	if (!items.length) return "";
	const counts = new Map<string, number>();
	for (const i of items) counts.set(i.label, (counts.get(i.label) ?? 0) + 1);
	const rows = [...counts].sort((a, b) => b[1] - a[1]);
	const head = rows.slice(0, 5).map(([l, n]) => `${n} ${n === 1 ? SINGULAR[l] ?? l.replace(/s$/, "") : l}`);
	const rest = rows.slice(5).reduce((n, r) => n + r[1], 0);
	return `found ${items.length} file${items.length === 1 ? "" : "s"}: ${head.join(", ")}${rest ? ` and ${rest} more` : ""}`;
}

/** Content hashes of what the course folder already holds, so a rerun or a duplicate download adds nothing. */
export function libraryHashes(folder: string): Set<string> {
	const out = new Set<string>();
	for (const d of listDocs(folder)) {
		try {
			const f = docFile(d.id);
			if (f) out.add(crypto.createHash("sha1").update(fs.readFileSync(f.file)).digest("hex"));
		} catch { /* a document whose original is gone cannot match anything: skip it */ }
	}
	return out;
}

export class Stager {
	readonly items: Staged[] = [];
	duplicates = 0;
	private readonly hashes: Set<string>;
	private readonly rels = new Set<string>();
	private n = 0;
	constructor(readonly dir: string, existing: ReadonlySet<string> = new Set(), private readonly onChange: () => void = () => {}) {
		this.hashes = new Set(existing);
		fs.mkdirSync(path.join(dir, "files"), { recursive: true });
	}
	/** A new scratch path in the stage. */
	scratch(): string { return path.join(this.dir, "files", String(++this.n)); }
	isDuplicate(sha1: string): boolean { return this.hashes.has(sha1); }
	noteDuplicate(abs: string): void { this.duplicates++; fs.rmSync(abs, { force: true }); }
	/** A name nobody has used yet (the library silently skips a repeated title+file name). */
	uniqueRel(rel: string): string {
		const ext = path.posix.extname(rel);
		const stem = rel.slice(0, rel.length - ext.length);
		let out = rel;
		for (let i = 2; this.rels.has(out.toLowerCase()); i++) out = `${stem} (${i})${ext}`;
		this.rels.add(out.toLowerCase());
		return out;
	}
	add(item: Staged): void {
		this.hashes.add(item.sha1);
		this.items.push(item);
		this.onChange();
	}
}

// ─── Reading a page ───────────────────────────────────────────────────────

export interface PageLink { url: string; text: string }

/** Every http(s) link on a page, made absolute, without fragments. */
export function extractLinks(html: string, base: string): PageLink[] {
	const out = new Map<string, PageLink>();
	const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(html))) {
		const raw = decodeEntities((m[1] ?? m[2] ?? m[3] ?? "").trim());
		if (!raw || /^(#|mailto:|tel:|javascript:|data:)/i.test(raw)) continue;
		let abs: string;
		try { abs = new URL(raw, base).href; } catch { continue; }
		const u = parseHttp(abs);
		if (!u) continue;
		const key = canonicalUrl(u.href);
		const text = decodeEntities((m[4] ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
		const had = out.get(key);
		if (!had) out.set(key, { url: u.href, text });
		else if (!had.text && text) had.text = text;
	}
	return [...out.values()];
}

/** The page with every link made absolute, so the library keeps working links when it reads the saved page. */
export function absolutizeHtml(html: string, base: string): string {
	return html.replace(/(\bhref\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (whole, pre: string, a?: string, b?: string) => {
		const raw = decodeEntities((a ?? b ?? "").trim());
		if (!raw || /^(#|mailto:|tel:|javascript:|data:)/i.test(raw)) return whole;
		try { return `${pre}"${new URL(raw, base).href.replace(/"/g, "%22")}"`; } catch { return whole; }
	});
}

const TYPE_EXT: [RegExp, string][] = [
	[/application\/pdf/i, "pdf"], [/presentationml/i, "pptx"], [/wordprocessingml/i, "docx"], [/msword/i, "doc"], [/ms-powerpoint/i, "ppt"],
	[/text\/plain/i, "txt"], [/text\/markdown/i, "md"], [/text\/html/i, "html"], [/\/zip/i, "zip"],
];
export function nameFromDownload(url: string, fileName: string, contentType: string): string {
	const u = parseHttp(url);
	let name = fileName || (u ? dec(u.pathname.split("/").filter(Boolean).pop() ?? "") : "") || "file";
	name = safeName(name);
	if (!extOf(name)) {
		const ext = TYPE_EXT.find(([re]) => re.test(contentType))?.[1];
		if (ext) name += `.${ext}`;
	}
	return name;
}

const hashFile = (file: string): string => crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");

// ─── The finder ───────────────────────────────────────────────────────────

export interface FinderOptions {
	scope: Scope;
	net: Net;
	stage: Stager;
	signal?: AbortSignal | undefined;
	search?: (() => SearchProvider | null) | undefined;
	/** Tests clone a local folder (file://) instead of the real address. */
	cloneAddress?: ((url: string) => string) | undefined;
	allowLocalClone?: boolean | undefined;
	/** Called after anything changes, for the live progress line. */
	onChange?: (() => void) | undefined;
}
interface Queued { url: string; text: string; from: string }

export class Finder {
	readonly scope: Scope;
	readonly net: Net;
	readonly stage: Stager;
	readonly sources: Source[] = [];
	readonly unreachable: Problem[] = [];
	readonly visited = new Set<string>();
	readonly downloaded = new Set<string>();
	readonly repos = new Map<string, { url: string; from: string }>();
	readonly cloned = new Map<string, number>();
	readonly queue = new Map<string, Queued>();
	pagesRead = 0;
	skippedBinary = 0;
	summary = "";
	private finishAsked = false;
	private readonly officialPages = new Set<string>();
	/** Links a course page (or a course search) gave and the boundary accepted: later calls may open them without the page at hand. */
	private readonly approved = new Set<string>();
	finished = false;

	constructor(private readonly o: FinderOptions) {
		this.scope = o.scope;
		this.net = o.net;
		this.stage = o.stage;
	}

	private changed(): void { this.o.onChange?.(); }
	private get signal(): AbortSignal | undefined { return this.o.signal; }

	private problem(what: string, why: string, fix: string): void {
		if (!this.unreachable.some((p) => p.what === what)) this.unreachable.push({ what, why, fix });
		this.changed();
	}
	private failed(url: string, f: { kind: string; why: string }): string {
		const fixes: Record<string, string> = {
			login: "Open it in your browser while signed in, then download the page or its files and drop them here (or download the whole folder).",
			robots: "The site asks tools not to read it. Open it yourself and download the files, then drop them here.",
			http: "Check that the link still works. If it should, download the file yourself and drop it here.",
			network: "Try again later, or download it yourself and drop it here.",
			scope: "",
		};
		if (f.kind !== "scope") this.problem(url, f.why, fixes[f.kind] ?? fixes.http!);
		return f.why;
	}
	private check(from?: FromPage): (u: string) => { ok: boolean; why: string } {
		return (u) => (this.approved.has(canonicalUrl(u)) ? { ok: true, why: "a link the course gave" } : this.scope.decide(u, from));
	}
	private decide(url: string, from?: FromPage) {
		return this.approved.has(canonicalUrl(url)) ? { ok: true, why: "a link the course gave", via: "official" as const } : this.scope.decide(url, from);
	}

	/** A link the course owns: remember it for later unless it was already seen. */
	private enqueue(link: PageLink, from: string): void {
		const key = canonicalUrl(link.url);
		if (this.visited.has(key) || this.queue.has(key)) return;
		this.queue.set(key, { url: link.url, text: link.text, from });
	}

	/** A starting point, or a link the course itself gave: it can be opened. */
	seed(url: string, text: string): void {
		const repo = repoCloneUrl(url);
		if (repo) {
			this.scope.adopt(repo, "a repository the course gave");
			if (!this.repos.has(repo)) this.repos.set(repo, { url: repo, from: "" });
			return;
		}
		if (!parseHttp(url)) return;
		this.scope.allowExact(url);
		this.approved.add(canonicalUrl(url));
		this.enqueue({ url, text }, "");
	}

	private bestQueued(): Queued | undefined {
		let best: Queued | undefined;
		let score = -1;
		for (const q of this.queue.values()) {
			const s = rankLink(q.text, q.url);
			if (s > score) { best = q; score = s; }
		}
		return score > 0 ? best : undefined;
	}

	// ── open_page ────────────────────────────────────────────────────────

	async openPage(url?: string): Promise<Record<string, unknown>> {
		let target = url ? { url, text: "", from: "" } : this.bestQueued();
		if (!target) return { ok: false, reason: this.queue.size ? "Only links that look unrelated are left in the queue." : "There is nothing left to open." };
		const fromUrl = target.from;
		const from: FromPage | undefined = fromUrl ? { url: fromUrl, official: this.officialPages.has(canonicalUrl(fromUrl)), text: target.text } : undefined;
		const d = this.decide(target.url, from);
		const key = canonicalUrl(target.url);
		this.queue.delete(key);
		if (!d.ok) return { ok: false, url: target.url, reason: `Not opened: ${d.why}.` };
		if (this.visited.has(key)) return { ok: true, url: target.url, already: true, note: "Already read." };
		this.visited.add(key);
		const r = await this.net.get(target.url, { check: this.check(from), ...(this.signal ? { signal: this.signal } : {}) });
		if (!r.ok) return { ok: false, url: target.url, reason: `Could not open it: ${this.failed(target.url, r)}.` };
		if (r.binary || r.text === undefined) {
			const res = await this.downloadFile(r.finalUrl, fromUrl || undefined, true);
			return { ok: true, url: target.url, ...res };
		}
		const final = r.finalUrl;
		this.visited.add(canonicalUrl(final));
		const html = looksLikeHtml(r.text) || /html/i.test(r.contentType);
		// A page the student pointed at, or that sits in the course's own section, is official even when it was also approved earlier.
		const own = this.scope.decide(final);
		const official = own.ok && (own.via === "root" || own.via === "code");
		if (official) this.officialPages.add(canonicalUrl(final));
		const lastSeg = dec(path.posix.basename(new URL(final).pathname));
		const title = (html ? htmlTitle(r.text) : undefined) || lastSeg || final;
		const links = html ? extractLinks(r.text, final) : [];
		const md = html ? htmlToMarkdown(absolutizeHtml(r.text, final)) : r.text;
		this.pagesRead++;

		let saved: string | undefined;
		if (md.trim().length >= 150 || (!html && md.trim().length > 0)) saved = this.savePage(final, title, html ? absolutizeHtml(r.text, final) : r.text, html, fromUrl);
		this.sources.push({ url: final, ...(fromUrl ? { foundOn: fromUrl } : {}), what: title || final, ...(saved ? { saved } : {}) });

		const newFiles: string[] = [];
		const repoLeads: string[] = [];
		const candidates: PageLink[] = [];
		for (const l of links) {
			const lk = canonicalUrl(l.url);
			if (lk === canonicalUrl(final)) continue;
			const ld = this.scope.decide(l.url, { url: final, official, text: l.text });
			if (!ld.ok) continue;
			this.approved.add(lk);
			const repo = repoCloneUrl(l.url);
			if (repo) { if (!this.repos.has(repo)) this.repos.set(repo, { url: repo, from: final }); repoLeads.push(repo); continue; }
			if (isDocUrl(l.url) && !/\.(md|txt|html?)$/i.test(l.url)) {
				const got = await this.downloadFile(l.url, final, false);
				if (typeof got.saved === "string") newFiles.push(got.saved);
				continue;
			}
			if (!this.visited.has(lk)) { this.enqueue(l, final); candidates.push(l); }
		}
		const top = candidates.sort((a, b) => rankLink(b.text, b.url) - rankLink(a.text, a.url)).slice(0, 8).map((l) => ({ text: l.text.slice(0, 80), url: l.url }));
		this.changed();
		return {
			ok: true, url: final, title, savedAsDocument: !!saved, excerpt: md.replace(/\s+/g, " ").trim().slice(0, 700),
			filesDownloaded: newFiles.slice(0, 12), moreFilesDownloaded: Math.max(0, newFiles.length - 12),
			repositoriesFound: [...new Set(repoLeads)].slice(0, 6), nextLinks: top, linksWaiting: this.queue.size,
		};
	}

	private savePage(url: string, title: string, body: string, html: boolean, from: string): string | undefined {
		const sha1 = crypto.createHash("sha1").update(body).digest("hex");
		if (this.stage.isDuplicate(sha1)) { this.stage.duplicates++; return undefined; }
		const abs = this.stage.scratch();
		fs.writeFileSync(abs, body);
		const ext = html ? "html" : extOf(parseHttp(url)?.pathname ?? "") || "txt";
		const label = html ? LABEL_OF.web_page : labelFor(`${title}.${ext}`);
		const rel = this.stage.uniqueRel(`${cap(label)}/${safeName(title)}.${ext}`);
		this.stage.add({ rel, abs, sha1, size: Buffer.byteLength(body), from: from || url, label });
		return rel;
	}

	// ── download_file ────────────────────────────────────────────────────

	async downloadFile(url: string, foundOn?: string, alreadyAsked = false): Promise<Record<string, unknown>> {
		const from: FromPage | undefined = foundOn ? { url: foundOn, official: this.officialPages.has(canonicalUrl(foundOn)) } : undefined;
		const d = this.decide(url, from);
		if (!d.ok) return { ok: false, url, reason: `Not downloaded: ${d.why}.` };
		const key = canonicalUrl(url);
		if (this.downloaded.has(key)) return { ok: true, url, already: true };
		if (BINARY_EXT.test(dec(parseHttp(url)?.pathname ?? ""))) { this.skippedBinary++; return { ok: true, url, skipped: "an image, video or program file: not course text" }; }
		this.downloaded.add(key);
		const tmp = this.stage.scratch();
		const r = await this.net.download(url, tmp, { check: this.check(from), expectFile: true, ...(this.signal ? { signal: this.signal } : {}) });
		if (!r.ok) {
			if (alreadyAsked && r.kind === "login") this.problem(url, r.why, "Download it while signed in and drop it here.");
			return { ok: false, url, reason: `Could not download: ${this.failed(url, r)}.` };
		}
		if (/^(image|video|audio|font)\//i.test(r.contentType)) { fs.rmSync(tmp, { force: true }); this.skippedBinary++; return { ok: true, url, skipped: `${r.contentType.split("/")[0]} file` }; }
		if (this.stage.isDuplicate(r.sha1)) { this.stage.noteDuplicate(tmp); this.changed(); return { ok: true, url, duplicate: true, note: "Same content as a file already found." }; }
		const name = nameFromDownload(r.finalUrl, r.fileName, r.contentType);
		const label = labelFor(name);
		const rel = this.stage.uniqueRel(`${cap(label)}/${name}`);
		this.stage.add({ rel, abs: tmp, sha1: r.sha1, size: r.bytes, from: url, label });
		this.sources.push({ url, ...(foundOn ? { foundOn } : {}), what: name, saved: rel });
		return { ok: true, url, saved: name, kind: label, kb: Math.round(r.bytes / 1024) };
	}

	// ── clone_repo ───────────────────────────────────────────────────────

	async cloneRepo(url: string, foundOn?: string): Promise<Record<string, unknown>> {
		const clone = repoCloneUrl(url);
		if (!clone) return { ok: false, url, reason: "That is not the address of one Git repository." };
		const d = this.repos.has(clone) ? { ok: true, why: "" } : this.scope.decide(clone);
		if (!d.ok) return { ok: false, url, reason: `Not cloned: ${d.why}.` };
		if (this.cloned.has(clone)) return { ok: true, url: clone, already: true };
		this.cloned.set(clone, 0);
		const name = safeName(clone.split("/").slice(-2).join("-"));
		const dest = path.join(this.stage.dir, "repos", name);
		const res = await cloneShallow(this.o.cloneAddress ? this.o.cloneAddress(clone) : clone, dest, { allowLocal: !!this.o.allowLocalClone, ...(this.signal ? { signal: this.signal } : {}) });
		if (!res.ok) { this.problem(clone, res.why, res.fix); return { ok: false, url: clone, reason: `Could not clone: ${res.why}.` }; }
		let staged = 0;
		let skipped = 0;
		for (const f of res.files) {
			const got = this.stageRepoFile(name, clone, f);
			if (got === "ok") staged++; else if (got === "skip") skipped++;
		}
		this.cloned.set(clone, staged);
		this.sources.push({ url: clone, ...(foundOn ? { foundOn } : {}), what: `Git repository ${name}`, saved: `${staged} files` });
		this.changed();
		return { ok: true, url: clone, filesSaved: staged, filesSkipped: skipped, note: "Images, programs and lock files are not course text, so they are skipped." };
	}

	private stageRepoFile(repo: string, repoUrl: string, f: RepoFile): "ok" | "skip" | "dup" | "big" {
		const rel = f.rel;
		if (rel.split("/").some((s) => s.startsWith(".") || s === "node_modules") || BINARY_EXT.test(rel) || NOISE_FILE.test(rel)) return "skip";
		const ext = extOf(rel);
		const isDoc = DOC_FORMATS.has(ext);
		const isText = TEXT_EXTS.has(ext);
		let asText = false;
		if (!isDoc && !isText) {
			const fd = fs.openSync(f.abs, "r");
			try {
				const head = Buffer.alloc(Math.min(4096, f.size));
				fs.readSync(fd, head, 0, head.length, 0);
				if (head.includes(0)) return "skip";
			} finally { fs.closeSync(fd); }
			asText = true;
		}
		if (!isDoc && f.size > MAX_TEXT_BYTES) {
			this.problem(`${repo}: ${rel}`, `it is ${Math.round(f.size / 1048576)} MB of text, too big to read as a document`, "It is in the repository if you want it; leave it, or open it yourself.");
			return "big";
		}
		const sha1 = hashFile(f.abs);
		if (this.stage.isDuplicate(sha1)) { this.stage.duplicates++; return "dup"; }
		const flat = rel.split("/").join(" - ");
		const label = isDoc || ext === "md" || ext === "txt" ? labelFor(rel) : labelFor(rel, true);
		const staged = this.stage.uniqueRel(`${safeName(repo)} (repository)/${safeName(flat, 150)}${asText ? ".txt" : ""}`);
		this.stage.add({ rel: staged, abs: f.abs, sha1, size: f.size, from: `${repoUrl} (${rel})`, label: label === "other files" && isText && ext !== "md" && ext !== "txt" ? "code files" : label });
		return "ok";
	}

	// ── search_course ────────────────────────────────────────────────────

	async search(query: string): Promise<Record<string, unknown>> {
		const provider = this.o.search?.() ?? null;
		if (!provider) return { ok: false, reason: "Web search is not set up here (a search key can be added in Settings). Follow the links on the pages you have instead." };
		const code = this.scope.code;
		const q = code && !normCode(query).includes(code) ? `${code} ${query}` : query;
		let hits: Awaited<ReturnType<SearchProvider["search"]>>;
		try { hits = await provider.search(q, 8); } catch (e) { return { ok: false, reason: `The search did not work (${e instanceof Error ? e.message : String(e)}).` }; }
		const results: { title: string; url: string; snippet: string; course: boolean }[] = [];
		for (const h of hits) {
			let ok = this.scope.decide(h.url).ok;
			if (!ok && code && normCode(`${h.title} ${h.snippet} ${h.url}`).includes(code)) { this.scope.allowExact(h.url); ok = true; }
			results.push({ title: h.title, url: h.url, snippet: h.snippet.slice(0, 160), course: ok });
		}
		const usable = results.filter((r) => r.course);
		for (const r of usable) this.approved.add(canonicalUrl(r.url));
		for (const r of usable) this.enqueue({ url: r.url, text: r.title }, "");
		this.changed();
		return { ok: true, usable: usable.length, results: usable.slice(0, 8), ignored: results.length - usable.length, note: usable.length ? "These can be opened with open_page." : "None of the results belong to the course, so none can be opened." };
	}

	// ── finish ───────────────────────────────────────────────────────────

	finish(summary: string): Record<string, unknown> {
		const waiting = [...this.queue.values()].filter((q) => rankLink(q.text, q.url) > 0);
		if (waiting.length && !this.finishAsked) {
			this.finishAsked = true;
			return { ok: false, reason: `${waiting.length} course pages are still unopened. Open the useful ones (call open_page with no address to take the best one), or call finish again to stop.`, waiting: waiting.slice(0, 8).map((q) => ({ text: q.text.slice(0, 60), url: q.url })) };
		}
		this.finished = true;
		this.summary = summary;
		return { ok: true };
	}

	/** Pages the course linked that nobody opened (the run stopped first), best first. */
	unopened(): Queued[] {
		return [...this.queue.values()].filter((q) => rankLink(q.text, q.url) > 0).sort((a, b) => rankLink(b.text, b.url) - rankLink(a.text, a.url));
	}

	tools(): AgentTool<any, any>[] {
		const wrap = (fn: (p: any) => Promise<unknown> | unknown): AgentTool<any>["execute"] => async (_id, params) => {
			try { return toToolResult(await fn(params)); } catch (e) {
				if (this.signal?.aborted) throw e;
				return toToolResult({ ok: false, reason: `That did not work (${e instanceof Error ? e.message : String(e)}).` });
			}
		};
		return [
			{
				name: "open_page", label: "Open a course page",
				description: "Open one page of the course and read it. Leave url empty to open the best page waiting in the queue. The page is saved, files it links to are downloaded automatically, and the course links on it are queued.",
				parameters: Type.Object({ url: Type.Optional(Type.String({ description: "A page address; leave out to take the next best waiting page" })) }),
				execute: wrap((p: { url?: string }) => this.openPage(p.url?.trim() || undefined)),
			},
			{
				name: "download_file", label: "Download a file",
				description: "Download one file (PDF, slides, exam, notes, zip) that belongs to the course and save it with the course material.",
				parameters: Type.Object({ url: Type.String({ description: "The file address" }) }),
				execute: wrap((p: { url: string }) => this.downloadFile(p.url.trim(), undefined, true)),
			},
			{
				name: "clone_repo", label: "Copy a Git repository",
				description: "Copy a public Git repository that belongs to the course (GitHub, GitLab, a university GitLab): its documents and code are saved with the course material.",
				parameters: Type.Object({ url: Type.String({ description: "The repository address" }) }),
				execute: wrap((p: { url: string }) => this.cloneRepo(p.url.trim())),
			},
			{
				name: "search_course", label: "Search for the course",
				description: "Search the web for the course code to find its catalogue page, syllabus or course site. Only results that belong to the course can be opened.",
				parameters: Type.Object({ query: Type.String({ description: "What to look for, for example 'syllabus' or 'old exams'" }) }),
				execute: wrap((p: { query: string }) => this.search(p.query)),
			},
			{
				name: "finish", label: "Finish",
				description: "Call when there is nothing more to find. Give a one-line summary of what was found.",
				parameters: Type.Object({ summary: Type.String({ description: "One line: what was found" }) }),
				execute: wrap((p: { summary: string }) => this.finish(p.summary ?? "")),
			},
		];
	}
}
