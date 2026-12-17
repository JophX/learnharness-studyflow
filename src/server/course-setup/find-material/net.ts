/**
 * Polite web access for "Find course material": robots.txt is honoured (Allow, Disallow, Crawl-delay), requests to one
 * site are spaced out, every redirect hop is checked against the course boundary, and a login wall is recognised
 * instead of being followed. Nothing here throws for a normal failure: each call answers with a reason in plain words.
 * Downloads stream to disk (no size cap) and are hashed on the way.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isPrivateHost, parseHttp } from "./scope.ts";

export const PRODUCT = "StudyHarness";
const DEFAULT_DELAY_MS = 1000;
const MAX_CRAWL_DELAY_MS = 30_000;
const MAX_HOPS = 10;

export type Check = (url: string) => { ok: boolean; why: string };
export type Fail = { ok: false; kind: "login" | "robots" | "scope" | "http" | "network"; why: string; status?: number };
export type Page = { ok: true; finalUrl: string; status: number; contentType: string; text: string | undefined; binary: boolean };
export type Saved = { ok: true; finalUrl: string; contentType: string; bytes: number; sha1: string; fileName: string };
export interface NetOptions {
	fetchImpl?: typeof fetch;
	delayMs?: number;
	sleep?: (ms: number) => Promise<void>;
	timeoutMs?: number;
	now?: () => number;
}
export interface CallOptions {
	/** Course boundary, checked on the first address and on every redirect. */
	check?: Check;
	/** An authenticated request the user made themselves is not crawling: no robots.txt. */
	skipRobots?: boolean;
	/** Sent only to the first address's own site, never to another site a redirect leads to. */
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

// ─── robots.txt ───────────────────────────────────────────────────────────

interface Robots { rules: { allow: boolean; pattern: string }[]; crawlDelayMs: number; denyAll?: string }
const OPEN: Robots = { rules: [], crawlDelayMs: 0 };

export function parseRobots(text: string): Robots {
	const groups: { agents: string[]; rules: Robots["rules"]; delay: number }[] = [];
	let cur: (typeof groups)[number] | undefined;
	let lastWasAgent = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/#.*$/, "").trim();
		const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
		if (!m) continue;
		const key = m[1]!.toLowerCase();
		const value = m[2]!.trim();
		if (key === "user-agent") {
			if (!cur || !lastWasAgent) { cur = { agents: [], rules: [], delay: 0 }; groups.push(cur); }
			cur.agents.push(value.toLowerCase());
			lastWasAgent = true;
			continue;
		}
		lastWasAgent = false;
		if (!cur) continue;
		if (key === "allow" || key === "disallow") { if (value) cur.rules.push({ allow: key === "allow", pattern: value }); }
		else if (key === "crawl-delay") { const n = Number(value); if (Number.isFinite(n) && n > 0) cur.delay = n * 1000; }
	}
	const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && PRODUCT.toLowerCase().includes(a)));
	const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
	return { rules: chosen.flatMap((g) => g.rules), crawlDelayMs: Math.min(MAX_CRAWL_DELAY_MS, Math.max(0, ...chosen.map((g) => g.delay), 0)) };
}

function patternMatches(pattern: string, target: string): boolean {
	const anchored = pattern.endsWith("$");
	const body = anchored ? pattern.slice(0, -1) : pattern;
	const re = new RegExp("^" + body.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
	return re.test(target);
}

/** Longest matching rule wins; Allow wins a tie; no rule means allowed. */
export function robotsAllows(r: Robots, pathAndQuery: string): boolean {
	let best: { allow: boolean; len: number } | undefined;
	for (const rule of r.rules) {
		if (!patternMatches(rule.pattern, pathAndQuery)) continue;
		const len = rule.pattern.length;
		if (!best || len > best.len || (len === best.len && rule.allow)) best = { allow: rule.allow, len };
	}
	return best ? best.allow : true;
}

// ─── text, login walls ────────────────────────────────────────────────────

const LOGIN_URL = /(\/login\b|\/signin\b|\/sso\b|\/saml|shibboleth|\/cas\/login|\/auth\/realms|\/idp\/|\/adfs\/|login\.microsoftonline|accounts\.google|\.okta\.com|\/openid-connect\/auth|\/oauth2?\/authorize)/i;
export const isLoginUrl = (url: string): boolean => LOGIN_URL.test(url);

/** A page whose main content is a sign-in form. */
export function looksLikeLoginPage(html: string): boolean {
	if (!/<input[^>]+type=["']?password/i.test(html)) return false;
	const text = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
	return text.length < 2500 || /(sign in|log ?in|logga in|inloggning)/i.test(html.slice(0, 4000));
}

const TEXTY = /^(text\/|application\/(json|xml|xhtml\+xml|x-yaml|yaml)|application\/[a-z.+-]*\+(xml|json))/i;

export class Net {
	private readonly fetchImpl: typeof fetch;
	private readonly delayMs: number;
	private readonly sleep: (ms: number) => Promise<void>;
	private readonly timeoutMs: number;
	private readonly now: () => number;
	private robotsCache = new Map<string, Robots>();
	private lastAt = new Map<string, number>();
	/** Every request made, for the tests and the polite-rate check. */
	requests = 0;

	constructor(opts: NetOptions = {}) {
		this.fetchImpl = opts.fetchImpl ?? fetch;
		this.delayMs = opts.delayMs ?? DEFAULT_DELAY_MS;
		this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
		this.timeoutMs = opts.timeoutMs ?? 60_000;
		this.now = opts.now ?? Date.now;
	}

	private async pace(host: string, extra = 0): Promise<void> {
		const wait = Math.max(this.delayMs, extra) - (this.now() - (this.lastAt.get(host) ?? -Infinity));
		if (wait > 0) await this.sleep(wait);
		this.lastAt.set(host, this.now());
	}

	private async robots(u: URL, signal?: AbortSignal): Promise<Robots> {
		const cached = this.robotsCache.get(u.origin);
		if (cached) return cached;
		let r: Robots = OPEN;
		try {
			await this.pace(u.host);
			this.requests++;
			const res = await this.fetchImpl(`${u.origin}/robots.txt`, { headers: { "user-agent": PRODUCT }, signal: signal ?? AbortSignal.timeout(this.timeoutMs), redirect: "follow" });
			if (res.status >= 500) r = { rules: [], crawlDelayMs: 0, denyAll: `the site's robots.txt could not be read (server error ${res.status}), so I held back` };
			else if (res.ok) r = parseRobots(await res.text());
		} catch {
			r = OPEN; // the site is unreachable; the page request itself reports that
		}
		this.robotsCache.set(u.origin, r);
		return r;
	}

	/** One request with manual redirects: boundary, robots, pacing and login detection on every hop. */
	private async open(url: string, o: CallOptions): Promise<{ res: Response; finalUrl: string } | Fail> {
		let current = url;
		const firstOrigin = parseHttp(url)?.origin;
		for (let hop = 0; hop <= MAX_HOPS; hop++) {
			const u = parseHttp(current);
			if (!u) return { ok: false, kind: "scope", why: "it is not a web address I can open" };
			if (isPrivateHost(u.hostname)) return { ok: false, kind: "scope", why: "it points at this computer or a private network" };
			if (hop > 0 && isLoginUrl(current)) return { ok: false, kind: "login", why: "the site sent me to a sign-in page" };
			const c = o.check?.(current);
			if (c && !c.ok) return { ok: false, kind: "scope", why: c.why };
			if (!o.skipRobots) {
				const rb = await this.robots(u, o.signal);
				if (rb.denyAll) return { ok: false, kind: "robots", why: rb.denyAll };
				if (!robotsAllows(rb, u.pathname + u.search)) return { ok: false, kind: "robots", why: "the site's robots.txt asks automated tools to stay away from it" };
				await this.pace(u.host, rb.crawlDelayMs);
			} else await this.pace(u.host);
			this.requests++;
			const headers: Record<string, string> = { "user-agent": PRODUCT, accept: "*/*" };
			if (o.headers && u.origin === firstOrigin) Object.assign(headers, o.headers);
			let res: Response;
			try {
				res = await this.fetchImpl(current, { headers, redirect: "manual", signal: o.signal ?? AbortSignal.timeout(this.timeoutMs) });
			} catch (e) {
				return { ok: false, kind: "network", why: `the site did not answer (${e instanceof Error ? e.message : String(e)})` };
			}
			if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
				await res.body?.cancel();
				try { current = new URL(res.headers.get("location")!, current).href; } catch { return { ok: false, kind: "http", why: "the site sent a broken redirect", status: res.status }; }
				continue;
			}
			if (res.status === 401 || res.status === 403) {
				await res.body?.cancel();
				return { ok: false, kind: "login", why: res.status === 401 ? "the site wants a login" : "the site refuses access without a login", status: res.status };
			}
			if (!res.ok) {
				await res.body?.cancel();
				return { ok: false, kind: "http", why: res.status === 404 ? "the page does not exist (404)" : `the site answered with an error (${res.status})`, status: res.status };
			}
			return { res, finalUrl: current };
		}
		return { ok: false, kind: "http", why: "the site redirected too many times" };
	}

	/** A page as text. A binary answer (PDF, image, zip) is reported as binary: use download for it. */
	async get(url: string, o: CallOptions = {}): Promise<Page | Fail> {
		const r = await this.open(url, o);
		if ("ok" in r) return r;
		const contentType = r.res.headers.get("content-type") ?? "";
		const status = r.res.status;
		if (contentType && !TEXTY.test(contentType)) {
			await r.res.body?.cancel();
			return { ok: true, finalUrl: r.finalUrl, status, contentType, text: undefined, binary: true };
		}
		const text = await r.res.text();
		if (/html/i.test(contentType) && looksLikeLoginPage(text)) return { ok: false, kind: "login", why: "the page is a sign-in form" };
		return { ok: true, finalUrl: r.finalUrl, status, contentType, text, binary: false };
	}

	/** A file to disk, streamed, with its content hash. */
	async download(url: string, dest: string, o: CallOptions & { expectFile?: boolean } = {}): Promise<Saved | Fail> {
		const r = await this.open(url, o);
		if ("ok" in r) return r;
		const contentType = r.res.headers.get("content-type") ?? "";
		if (o.expectFile && /html/i.test(contentType)) {
			await r.res.body?.cancel();
			return { ok: false, kind: "login", why: "the link returned a web page instead of the file (usually a sign-in or error page)" };
		}
		if (!r.res.body) return { ok: false, kind: "http", why: "the site sent an empty answer" };
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		const hash = crypto.createHash("sha1");
		let bytes = 0;
		const body = Readable.fromWeb(r.res.body as never);
		body.on("data", (chunk: Buffer) => { hash.update(chunk); bytes += chunk.length; });
		try {
			await pipeline(body, fs.createWriteStream(dest));
		} catch (e) {
			fs.rmSync(dest, { force: true });
			return { ok: false, kind: "network", why: `the download broke off (${e instanceof Error ? e.message : String(e)})` };
		}
		const cd = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(r.res.headers.get("content-disposition") ?? "")?.[1];
		let fileName = "";
		try { fileName = cd ? decodeURIComponent(cd) : ""; } catch { fileName = cd ?? ""; }
		return { ok: true, finalUrl: r.finalUrl, contentType, bytes, sha1: hash.digest("hex"), fileName };
	}
}
