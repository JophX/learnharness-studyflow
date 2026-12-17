// Sandbox coverage guards (docs/UI_TEST_PLAN.md section 7): node scripts/ui-guards.mjs <guard>
// Needs a running sandbox (node scripts/sandbox.mjs start) and the installed Chrome. No model calls.
// Skeleton: G15 (duplicates) works now; the browser guards share open() and are filled in by the class fixers.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";
import { jsonl, need } from "./ui-test/lib.mjs";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const ROUTES = ["/today", "/folder/mb", "/folder/cg", "/concepts", "/settings"];

async function open(size = { width: 1400, height: 900 }) {
	const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, defaultViewport: size });
	return { browser, page: await browser.newPage() };
}
const fail = (msgs) => { for (const m of msgs) console.log(`FAIL ${m}`); return msgs.length; };

const guards = {
	/** G15: no duplicate writes in the mock log (the sandbox's own `dups`). */
	async g15() {
		const st = need();
		const out = JSON.parse(execFileSync(process.execPath, [path.join(import.meta.dirname, "sandbox.mjs"), "dups"], { encoding: "utf8" }));
		return fail(out.items.map((d) => `duplicate ${d.action} ${JSON.stringify(d.params).slice(0, 80)} (first at ${d.firstAt})`)) + (jsonl(st.mockLog).length ? 0 : fail(["the mock log is empty"]));
	},
	/** G07: every same-origin href on the routes returns 200 and is not "This page is not here". */
	async g07() {
		const st = need(), { browser, page } = await open(), bad = [], seen = new Set();
		for (const r of ROUTES) {
			await page.goto(st.url + r, { waitUntil: "networkidle2" }).catch(() => {});
			for (const h of await page.$$eval("a[href]", (as) => as.map((a) => a.href))) {
				const u = new URL(h);
				if (u.origin !== new URL(st.url).origin || seen.has(u.pathname)) continue;
				seen.add(u.pathname);
				const res = await fetch(u, { redirect: "follow" });
				if (res.status !== 200 || /This page is not here/.test((await res.text()).replace(/<script[\s\S]*?<\/script>/g, ""))) bad.push(`${u.pathname} (${res.status}) linked from ${r}`);
			}
		}
		await browser.close();
		return fail(bad);
	},
	/** G06 (skeleton): no horizontal scroll at the two layouts. */
	async g06() {
		const st = need(), bad = [];
		for (const size of [{ width: 1400, height: 900 }, { width: 2560, height: 1392 }]) {
			const { browser, page } = await open(size);
			for (const r of ROUTES) {
				await page.goto(st.url + r, { waitUntil: "networkidle2" }).catch(() => {});
				if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) bad.push(`horizontal scroll on ${r} at ${size.width}x${size.height}`);
			}
			await browser.close();
		}
		return fail(bad);
	},
	/**
	 * G06b (C4/C5): every visible control can be hit. "Visible" means what a learner sees: own size, effective opacity
	 * (ancestors too), and not clipped away by a scrolling or overflow-hidden ancestor. Its centre must hit it or its content.
	 * Routes: the chat (first copied one), Today, a folder, and Settings sections.
	 */
	async g06hit() {
		const st = need(), { browser, page } = await open(), bad = [];
		const chatId = process.env.LH_GUARD_CHAT || (await (await fetch(st.url + "/api/chats")).json()).chats?.[0]?.id;
		const probe = (rootSel) => page.evaluate((rootSel) => {
			const root = rootSel ? document.querySelector(rootSel) : document;
			const effOpacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
			const clipped = (el, r) => { for (let e = el.parentElement; e; e = e.parentElement) { const s = getComputedStyle(e); if (/(hidden|auto|scroll|clip)/.test(s.overflowX + s.overflowY)) { const b = e.getBoundingClientRect(); if (r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom) return true; } } return false; };
			const out = [];
			for (const el of (root ?? document).querySelectorAll("button, a[href], input, textarea, select, [role=button], [role=tab], [role=menuitem]")) {
				const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
				if (r.width < 1 || r.height < 1 || cs.visibility === "hidden" || cs.display === "none" || effOpacity(el) < 0.05 || clipped(el, r)) continue;
				const x = r.left + r.width / 2, y = r.top + r.height / 2;
				if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
				const hit = document.elementFromPoint(x, y);
				if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) out.push(`${el.closest("[data-testid]")?.getAttribute("data-testid") || el.textContent.trim().slice(0, 30)} is covered by ${hit.closest("[data-testid]")?.getAttribute("data-testid") || hit.tagName}`);
			}
			return out;
		}, rootSel);
		for (const r of ["/today", "/folder/mb", ...(chatId ? [`/chat/${chatId}`] : [])]) {
			await page.goto(st.url + r, { waitUntil: "networkidle2" }).catch(() => {});
			await new Promise((res) => setTimeout(res, 1500));
			for (const m of await probe()) bad.push(`${r}: ${m}`);
		}
		await page.goto(st.url + "/today", { waitUntil: "networkidle2" }).catch(() => {});
		await page.keyboard.down("Control"); await page.keyboard.press(","); await page.keyboard.up("Control");
		await page.waitForSelector("[data-testid=settings-dialog]", { timeout: 5000 }).catch(() => {});
		for (const id of await page.$$eval("[data-testid^=settings-nav-]", (ns) => ns.map((n) => n.getAttribute("data-testid")))) {
			await page.click(`[data-testid=${id}]`).catch(() => {});
			await new Promise((res) => setTimeout(res, 400));
			for (const m of await probe("[data-testid=settings-dialog]")) bad.push(`settings ${id}: ${m}`);
		}
		await browser.close();
		return fail(bad);
	},
	/**
	 * G11 idle (C16): loading every page (no click, no typing) makes no model call. Compares the sandbox ledger line count
	 * before and after; a fresh server with no learner action must show zero new lines.
	 */
	async g11idle() {
		const st = need(), { browser, page } = await open();
		const ledger = () => jsonl(path.join(st.dataDir ?? "", "usage", "model-calls.jsonl")).length;
		const before = ledger();
		const chats = (await (await fetch(st.url + "/api/chats")).json()).chats ?? [];
		const routes = [...ROUTES, "/profile", "/search", "/review", ...chats.slice(0, 4).map((c) => `/chat/${c.id}`)];
		for (const r of routes) { await page.goto(st.url + r, { waitUntil: "networkidle2" }).catch(() => {}); await new Promise((res) => setTimeout(res, 2500)); }
		await browser.close();
		const added = ledger() - before;
		return fail(added > 0 ? [`${added} model call(s) after only loading ${routes.length} pages`] : []);
	},
	/** G14 tab (C14): Tab moves focus to a new control each press on /today (an unclaimed Tab is the browser's). */
	async g14tab() {
		const st = need(), { browser, page } = await open(), bad = [];
		await page.goto(st.url + "/today", { waitUntil: "networkidle2" }).catch(() => {});
		await page.focus("a, button");
		const seen = [await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))];
		for (let i = 0; i < 3; i++) {
			await page.keyboard.press("Tab");
			const now = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80));
			if (seen.includes(now)) bad.push(`Tab ${i + 1} did not move focus (still ${now})`);
			seen.push(now);
		}
		await browser.close();
		return fail(bad);
	},
	/** G02 (C6): Settings shows no file path, storage key or "Coming soon" in any section; no disabled control without a reason. */
	async g02settings() {
		const st = need(), { browser, page } = await open(), bad = [];
		await page.goto(st.url + "/today", { waitUntil: "networkidle2" }).catch(() => {});
		await page.keyboard.down("Control"); await page.keyboard.press(","); await page.keyboard.up("Control");
		await page.waitForSelector("[data-testid=settings-dialog]", { timeout: 5000 }).catch(() => {});
		const INTERNAL = [[/(?:teacher|prober|shared|reviewer)\/[\w.-]+\.md|system-prompt\.md/, "prompt file path"], [/lh:[a-z-]+/, "storage key"], [/[A-Z]:\\[\w\\. -]+/, "disk path"], [/coming soon/i, "coming soon"]];
		for (const id of await page.$$eval("[data-testid^=settings-nav-]", (ns) => ns.map((n) => n.getAttribute("data-testid")))) {
			await page.click(`[data-testid=${id}]`).catch(() => {});
			await new Promise((res) => setTimeout(res, 400));
			const text = await page.$eval("[data-testid=settings-dialog]", (d) => d.innerText);
			for (const [re, what] of INTERNAL) { const m = re.exec(text); if (m) bad.push(`${id}: ${what} "${m[0]}"`); }
			const dead = await page.$$eval("[data-testid=settings-dialog] button:disabled, [data-testid=settings-dialog] select:disabled, [data-testid=settings-dialog] input:disabled", (els) => els.filter((e) => !e.title && !e.closest("[title]") && !/because|needs|until|first|add a|set up/i.test(e.parentElement?.textContent ?? "")).map((e) => (e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 40)));
			for (const d of dead) bad.push(`${id}: disabled control without a reason: ${d}`);
		}
		await browser.close();
		return fail(bad);
	},
};

const name = (process.argv[2] ?? "").toLowerCase();
if (!guards[name]) { console.error(`usage: node scripts/ui-guards.mjs <${Object.keys(guards).join(" | ")}>`); process.exit(2); }
const n = await guards[name]();
console.log(n ? `${name}: ${n} failure(s)` : `${name}: ok`);
process.exitCode = n ? 1 : 0;
