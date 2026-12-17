/** C02: a saved web page and pasted text become documents; the menus, scripts and footer are dropped. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-html-"));
process.env.LH_DATA_DIR = DATA;
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const { htmlToMarkdown } = await import("../src/core/html-doc.ts");

const gold = JSON.parse(fs.readFileSync("tests/fixtures/semester-gold/reglerteknik-gold.json", "utf8"));
const FILE = "Canvas - Uppgifter och examination.html";
const bytes = fs.readFileSync(path.join("tests", "fixtures", "semester-extra", "Reglerteknik", FILE));
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe("a saved web page", () => {
	it("keeps assignments, dates and links, and drops the menus, sidebar, footer and scripts", async () => {
		const folder = ensureFolder("Reglerteknik");
		const doc = await library.addDocument({ folder, fileName: FILE, bytes });
		assert.equal(doc.kind, "html");
		const sections = library.docSections(doc.id);
		const titles = sections.map((s) => s.title);
		for (const t of ["Laboration 1: Stabilitet och stegsvar", "Laboration 2", "Bonusuppgift", "Tentamen"]) assert.ok(titles.some((x) => x.startsWith(t)), t);
		const all = sections.map((s) => `${s.title}\n${s.text}`).join("\n");
		for (const f of gold.facts) assert.ok(all.replace(/\s+/g, " ").includes(f.quote), f.id);
		for (const l of gold.canvasLinks) assert.ok(all.includes(l), l);
		for (const m of gold.canvasMenuText) assert.ok(!all.includes(m), `menu text kept: ${m}`);
		assert.ok(!/addEventListener|console\.log/.test(all));
	});
	it("reads a role saved as canvas_page by an older version as web_page", async () => {
		const folder = ensureFolder("Old role");
		const doc = await library.addDocument({ folder, fileName: "page.html", bytes: Buffer.from("<html><body><h1>Kurs</h1><p>Text</p></body></html>") });
		const index = path.join(DATA, "library", "index.json");
		const file = fs.existsSync(index) ? index : (fs.readdirSync(DATA, { recursive: true, encoding: "utf8" }).map((p) => path.join(DATA, p)).find((p) => p.endsWith("index.json")) ?? index);
		const j = JSON.parse(fs.readFileSync(file, "utf8"));
		for (const d of j.docs) if (d.id === doc.id) d.role = "canvas_page";
		fs.writeFileSync(file, JSON.stringify(j));
		assert.equal(library.getDoc(doc.id)?.role, "web_page");
	});
	it("converts nested drops and entities", () => {
		const md = htmlToMarkdown("<body><nav><nav>x</nav>menu</nav><h2>Del&nbsp;1 &amp; 2</h2><p>Hej <a href=\"https://a.se/x\">l&auml;nk</a></p></body>");
		assert.equal(md, "## Del 1 & 2\n\nHej [länk](https://a.se/x)");
	});
});

describe("pasted text", () => {
	it("becomes a document, with a pasted page read like a file", async () => {
		const folder = ensureFolder("Reglerteknik");
		const t = await library.addPasted({ folder, title: "Anteckning från mejl", text: "Tentan flyttas till 16 januari.\n\nTa med räknare." });
		assert.equal(t.kind, "txt");
		const h = await library.addPasted({ folder, title: "Canvas inklistrad", text: "<html><body><nav>Meny</nav><h1>Uppgift</h1><p>Inlämning fredag 2 oktober</p></body></html>" });
		assert.equal(h.kind, "html");
		assert.ok(!library.docSections(h.id).map((s) => s.text).join(" ").includes("Meny"));
		await assert.rejects(library.addPasted({ folder, text: "   " }), /Nothing was pasted/);
	});
});
