/**
 * The one boundary of "Find course material": only links that belong to this course are ever followed, and nothing else
 * on the web is. Code enforces it on every fetch, download and clone, whatever the helper model asks for.
 * A link belongs to the course when
 *   1. it sits under a course root (the starting page's own path, a repository the course gave, a page a search found for the course code),
 *   2. its address holds the course code and is on the same website family as the start (kth.se, ox.ac.uk ...),
 *   3. or the course's own index page (syllabus, schedule, reading list, exams ...) links to a document, a Git repository or
 *      something named like course material.
 * Inside the course there is no cap on how many pages or how many bytes. Pure: no network.
 */

export interface Decision { ok: boolean; why: string; via?: "root" | "code" | "official" }
export interface FromPage { url: string; /** The page is itself on a course root or has the course code: its links may be material. */ official: boolean; text?: string }

/** Documents a course hands out. */
export const DOC_EXT = /\.(pdf|pptx?|docx?|odt|odp|xlsx?|zip|tex|md|txt|ipynb|csv|rst)$/i;
const MATERIAL_WORDS = /\b(exams?|tentor?|tentamen|omtenta|old exams?|exercises?|övningar|ovningar|slides|bilder|lectures?|föreläsningar?|forelasningar?|notes|anteckningar|labs?|laborationer?|assignments?|uppgifter|handouts?|syllabus|kurs-?pm|kursplan|schedule|schema|reading|literature|litteratur|course (?:page|site|material|plan)|materials?|repository|repo|problem ?sets?|solutions|lösningar|formula|formelsamling|kursmaterial)\b/i;
const GIT_HOST = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|git\.sr\.ht)$|^(gitlab|git)\./i;
const INDEX_PAGE = /(syllabus|kurs-?pm|kursplan|schedule|schema|reading|literatur|course(?:-|\s)?(?:page|material|plan|info)|exams?|tentor|materials?|lectures?|labs?|assignments?)/i;

/** decodeURIComponent that never throws on a broken % sequence. */
export function dec(s: string): string { try { return decodeURIComponent(s); } catch { return s; } }

export function normCode(s: string): string { return s.toUpperCase().replace(/[^A-Z0-9]/g, ""); }

/** A course code such as DD2424, TDA357, CS 101, 5SF300, 1DT003, MVE-045, EDA040. */
const CODE = /(?<![A-Za-z0-9])(?:[A-Za-z]{2,4}[ -]?\d{3,4}[A-Za-z]?|\d[A-Za-z]{2}\d{3})(?![A-Za-z0-9])/;
export const isCourseCode = (s: string): boolean => { const t = s.trim(); return !!t && new RegExp(`^${CODE.source}$`).test(t); };
export function findCourseCode(text: string): string | undefined { const m = CODE.exec(text); return m ? normCode(m[0]) : undefined; }

/** Last two labels of a host, three for ac.uk and similar. */
export function siteFamily(host: string): string {
	const parts = host.toLowerCase().split(".");
	if (parts.length <= 2) return parts.join(".");
	const [a, b] = parts.slice(-2) as [string, string];
	return b.length === 2 && ["ac", "co", "edu", "com", "org", "gov"].includes(a) ? parts.slice(-3).join(".") : parts.slice(-2).join(".");
}

/** Addresses that point at this computer or a private network are never fetched (a page must not be able to aim the app at them). */
export function isPrivateHost(host: string): boolean {
	const h = host.toLowerCase().replace(/^\[|\]$/g, "");
	if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h === "::1" || h === "::") return true;
	if (/^(fc|fd|fe80)/i.test(h) && h.includes(":")) return true;
	const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
	if (!m) return false;
	const [a, b] = [Number(m[1]), Number(m[2])];
	return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function parseHttp(url: string): URL | null {
	try {
		const u = new URL(url);
		if (u.protocol !== "http:" && u.protocol !== "https:") return null;
		u.hash = "";
		u.username = "";
		u.password = "";
		return u;
	} catch {
		return null;
	}
}

/** The same page under one spelling, so it is visited once. */
export function canonicalUrl(url: string): string {
	const u = parseHttp(url);
	if (!u) return url;
	return u.href.replace(/\/$/, "");
}

/** A Git repository's clone address when the link is to one (GitHub, GitLab, a university GitLab, or a .git address). */
export function repoCloneUrl(url: string): string | null {
	const u = parseHttp(url);
	if (!u) return null;
	const looksGit = GIT_HOST.test(u.hostname) || /\.git$/i.test(u.pathname);
	if (!looksGit) return null;
	const cut = u.pathname.search(/\/(-\/|tree\/|blob\/|raw\/|issues|pulls?|merge_requests|wiki|releases|commits?|archive\/)/);
	const p = (cut >= 0 ? u.pathname.slice(0, cut) : u.pathname).replace(/\/+$/, "").replace(/\.git$/i, "");
	const segs = p.split("/").filter(Boolean);
	if (segs.length < 2) return null; // a user or a group page, not one repository
	if (/(^|\.)github\.com$/i.test(u.hostname) && segs.length > 2) segs.length = 2;
	return `${u.origin}/${segs.join("/")}`;
}

export const isDocUrl = (url: string): boolean => { const u = parseHttp(url); return !!u && DOC_EXT.test(dec(u.pathname)); };

/** Where a start address's own section of the site begins. */
function rootOf(u: URL): { origin: string; prefix: string } {
	let p = u.pathname;
	if (!p.endsWith("/")) {
		const last = p.split("/").pop() ?? "";
		p = /\.[a-z0-9]{2,5}$/i.test(last) ? p.slice(0, p.lastIndexOf("/") + 1) : p + "/";
	}
	return { origin: u.origin, prefix: p };
}

export class Scope {
	private roots: { origin: string; prefix: string; why: string }[] = [];
	/** Single pages that belong to the course (found by a search for its code). */
	private exact = new Set<string>();
	readonly code: string | undefined;
	private family: string | undefined;
	/** How many links were refused as outside the course. */
	refused = 0;

	constructor(starts: readonly string[], code?: string) {
		this.code = code ? normCode(code) : undefined;
		for (const s of starts) this.adopt(s, "the starting point you gave");
		const first = starts.map(parseHttp).find(Boolean);
		if (first) this.family = siteFamily(first.hostname);
	}

	/** Makes a section of a site part of the course (a repository, a catalogue page a search found for the code). */
	adopt(url: string, why: string): void {
		const u = parseHttp(url);
		if (!u || isPrivateHost(u.hostname)) return;
		const r = rootOf(repoCloneUrl(url) ? new URL(repoCloneUrl(url)!) : u);
		if (!this.roots.some((x) => x.origin === r.origin && x.prefix === r.prefix)) this.roots.push({ ...r, why });
		if (!this.family) this.family = siteFamily(u.hostname);
	}

	/** Makes one page (not its whole section of the site) part of the course. */
	allowExact(url: string): void {
		const u = parseHttp(url);
		if (u && !isPrivateHost(u.hostname)) this.exact.add(canonicalUrl(url));
		if (u && !this.family) this.family = siteFamily(u.hostname);
	}

	isExact(url: string): boolean { return this.exact.has(canonicalUrl(url)); }

	hasRoots(): boolean { return this.roots.length > 0; }

	/** Is this address part of the course? `from` is the page the link was found on. */
	decide(url: string, from?: FromPage): Decision {
		const u = parseHttp(url);
		if (!u) return { ok: false, why: "it is not a web address I can open" };
		if (isPrivateHost(u.hostname)) return { ok: false, why: "it points at this computer or a private network" };
		if (this.exact.has(canonicalUrl(url))) return { ok: true, via: "root", why: "it is a page of this course" };
		const path = dec(u.pathname);
		for (const r of this.roots) {
			if (u.origin === r.origin && (path.startsWith(r.prefix) || path + "/" === r.prefix)) return { ok: true, via: "root", why: "it is part of the course's own pages" };
		}
		if (this.code && this.family && siteFamily(u.hostname) === this.family && normCode(dec(u.href)).includes(this.code)) {
			return { ok: true, via: "code", why: `its address holds the course code ${this.code}` };
		}
		if (from?.official) {
			const text = `${from.text ?? ""} ${path}`;
			if (isDocUrl(url)) return { ok: true, via: "official", why: "it is a document linked from the course's own page" };
			if (repoCloneUrl(url)) return { ok: true, via: "official", why: "it is a Git repository linked from the course's own page" };
			if (MATERIAL_WORDS.test(text)) return { ok: true, via: "official", why: "the course's own page links to it as course material" };
		}
		this.refused++;
		return { ok: false, why: "it is outside this course (I only follow links that belong to the course)" };
	}

	/** A page that is a course index (syllabus, schedule, reading list, exams ...) or has the code in its title. */
	isIndexPage(url: string, title: string): boolean { return INDEX_PAGE.test(`${dec(url)} ${title}`); }
}

/** Higher is sooner: course structure and old exams first. */
export function rankLink(text: string, url: string): number {
	const t = `${text} ${dec(url)}`;
	if (/\b(exams?|tent(or|a|amen)|old exams?)\b/i.test(t)) return 100;
	if (/\b(syllabus|kurs-?pm|kursplan|schedule|schema|reading|literatur)/i.test(t)) return 90;
	if (/\b(lectures?|slides|föreläsning|notes|exercises?|övning|labs?|assignments?|materials?)/i.test(t)) return 80;
	if (/\b(login|logout|signin|register|contact|search|print|rss|feed|privacy|cookies?)\b/i.test(t)) return 0;
	return 40;
}
