/**
 * C02: a saved web page (a course site, a department page) read as a document. The menus, scripts, styles,
 * sidebars and footers are dropped, headings become sections, and links are kept as [text](address). Pure.
 */

const DROP_BLOCKS = ["script", "style", "noscript", "template", "svg", "iframe", "canvas", "head", "nav", "header", "footer", "aside", "form", "button", "select", "dialog"];
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "...", aring: "å", auml: "ä", ouml: "ö", Aring: "Å", Auml: "Ä", Ouml: "Ö", eacute: "é" };

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
		if (e[0] === "#") {
			const code = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
		}
		return ENTITIES[e] ?? m;
	});
}

/** The title of the page, if it has one. */
export function htmlTitle(html: string): string | undefined {
	const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
	return t ? decodeEntities(t).replace(/\s+/g, " ").trim() || undefined : undefined;
}

/** Drop whole elements by name, nested ones included (the same tag inside itself is counted). */
function dropBlocks(html: string, name: string): string {
	const open = new RegExp(`<${name}(\s[^>]*)?>`, "gi");
	const tag = new RegExp(`<(/?)${name}(?:\s[^>]*)?>`, "gi");
	let out = "", from = 0, m: RegExpExecArray | null;
	while ((m = open.exec(html))) {
		if (m.index < from) continue;
		out += html.slice(from, m.index);
		let depth = 0, end = html.length;
		tag.lastIndex = m.index;
		let t: RegExpExecArray | null;
		while ((t = tag.exec(html))) {
			depth += t[1] ? -1 : 1;
			if (depth === 0) { end = t.index + t[0].length; break; }
		}
		from = end;
		open.lastIndex = end;
	}
	return out + html.slice(from);
}

/** The page as Markdown: headings as #, list items as -, links as [text](url). The main content when the page marks one. */
export function htmlToMarkdown(html: string): string {
	let h = html.replace(/<!--[\s\S]*?-->/g, " ");
	const main = /<main[\s>][\s\S]*<\/main>/i.exec(h) ?? /<article[\s>][\s\S]*<\/article>/i.exec(h);
	if (main) h = main[0];
	else h = /<body[\s>][\s\S]*/i.exec(h)?.[0] ?? h;
	for (const name of DROP_BLOCKS) h = dropBlocks(h, name);
	// Anything labelled as navigation, a banner or a menu that is not a tag of its own.
	h = h.replace(/<(div|section|ul|ol)\b[^>]*\b(?:role|aria-label)="[^"]*(?:navigation|menu|banner|kursmeny|breadcrumb)[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, " ");
	h = h.replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
		const text = decodeEntities(inner.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
		if (!text) return " ";
		if (!/^(https?:|\/|mailto:)/i.test(href) || /^javascript:/i.test(href)) return text;
		return `[${text}](${decodeEntities(href)})`;
	});
	h = h.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, inner: string) => `\n\n${"#".repeat(Math.min(3, Number(n)))} ${inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}\n\n`);
	h = h.replace(/<li\b[^>]*>/gi, "\n- ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|section|tr|ul|ol|table|blockquote|pre)>/gi, "\n\n").replace(/<\/t[dh]>/gi, " | ");
	h = h.replace(/<[^>]+>/g, " ");
	return decodeEntities(h).split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const looksLikeHtml = (text: string): boolean => /^\s*(<!doctype html|<html[\s>])/i.test(text) || (/<(body|main|h[1-6]|p|div)[\s>]/i.test(text) && /<\/(body|main|h[1-6]|p|div)>/i.test(text));

/** A file name for pasted text, so it goes through the same reader as a file: .html when it is a page, else .txt. */
export function pastedFileName(title: string, text: string): string {
	const base = title.trim().replace(/[\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").slice(0, 100) || "Pasted text";
	return `${base}.${looksLikeHtml(text) ? "html" : "txt"}`;
}
