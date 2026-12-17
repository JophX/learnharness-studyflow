/**
 * Guided Canvas exploration: the cheap model reads each pasted page and names links and files; code ranks the links,
 * decides the next instruction and when to stop, saves each page as a "canvas page" document, and writes the map.
 * Faux models only.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { SESSION_ROLES } from "../src/core/settings.ts";
import { resolveSessionRole } from "../src/core/settings-resolution.ts";
import { CanvasExplorePanel, pastedPayload } from "../components/canvas-explore-panel.tsx";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const ex = await import("../src/server/course-setup/canvas-explore.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const engineOf = (...answers: object[]) => {
	const faux = createFauxCore({});
	const requests: string[] = [];
	faux.setResponses([
		...answers.map((a, i) => (ctx: { messages: unknown[] }) => {
			requests.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage([fauxToolCall("submit_page_notes", a as never, { id: `n${i}` })], { stopReason: "toolUse" });
		}),
		fauxAssistantMessage("done"),
	]);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, requests };
};

const HOME = `<html><head><title>RT1101 Home</title></head><body><nav>menu</nav><main><h1>Welcome to Reglerteknik</h1><p>Course starts in week 36.</p></main></body></html>`;
const MODULES = `<html><head><title>Modules</title></head><body><main><h1>Modules</h1><ul><li>Lecture 1 slides</li><li>Lab 1 hand-in: fredag 2 oktober 2099 kl 17:00</li></ul></main></body></html>`;

describe("the explorer role", () => {
	it("is a session role and runs on the cheapest Claude alias", () => {
		assert.ok((SESSION_ROLES as readonly string[]).includes("explorer"));
		const cli = { version: 1 as const, models: { strong: { model: { provider: "claude-code", id: "opus" }, thinkingLevel: "high" as const } } };
		assert.equal(resolveSessionRole("explorer", cli)?.model?.id, "haiku");
	});
});

describe("which link comes next (code, not the model)", () => {
	it("ranks course-structure pages above noise and drops the noise", () => {
		const r = (name: string) => ex.rankLink(name);
		for (const top of ["Modules", "Files", "Assignments", "Schedule", "Planning", "Syllabus", "Kurs-PM", "Exams", "Tentor"]) assert.ok((r(top) ?? 0) >= 80, top);
		for (const noise of ["Discussions", "People", "Personer", "Diskussioner"]) assert.equal(r(noise), null, noise);
		assert.ok((r("Some other page") ?? 0) > 0 && (r("Some other page") ?? 0) < 80);
	});
	it("takes the highest rank first, once, and never a visited one", () => {
		const links = [{ name: "Home" }, { name: "Discussions" }, { name: "Files" }, { name: "Modules" }, { name: "modules" }, { name: "Random" }];
		const pending = ex.addPending([], links, new Set(["home"]));
		assert.deepEqual(pending.map((p) => p.name), ["Files", "Modules", "Random"].sort((a, b) => (ex.rankLink(b) ?? 0) - (ex.rankLink(a) ?? 0)));
		assert.equal(ex.nextPending(pending)?.name, ex.nextPending(pending)?.name);
		assert.ok((ex.rankLink(ex.nextPending(pending)!.name) ?? 0) >= (ex.rankLink("Random") ?? 0));
	});
});

describe("a guided exploration", () => {
	const folder = ensureFolder("Reglerteknik");

	it("walks home, modules, files, then done, saving every page and the map", async () => {
		let handedOff = 0;
		const started = ex.startExplore(folder);
		assert.equal(started.current.kind, "open");
		assert.match(started.current.text, /^Next: open .*home.* and paste everything/i);

		const home = engineOf({ title: "RT1101 Home", links: [{ name: "People" }, { name: "Discussions" }, { name: "Modules" }, { name: "Files" }, { name: "Announcements" }], files: [], deadlines: [] });
		const s1 = await ex.exploreTurn(folder, { html: HOME }, { engine: home.engine, handOff: () => { handedOff++; } });
		assert.equal(s1.pages.length, 1);
		assert.match(home.requests[0]!, /Welcome to Reglerteknik/);
		assert.doesNotMatch(home.requests[0]!, /<main|<nav|<html/, "the page is cleaned before the model reads it");
		assert.ok(s1.pending.every((p) => !/people|discussions/i.test(p.name)), "noise is never queued");
		assert.equal(s1.current.kind, "open");
		assert.match(s1.current.text, /Modules|Files/);
		const doc = library.getDoc(s1.pages[0]!.docId)!;
		assert.notEqual(doc.role, "canvas_page", "no Canvas page role: the roles stage decides");
		assert.equal(doc.folder, folder);

		const mods = engineOf({
			title: "Modules", links: [],
			files: [{ name: "Lecture 1 slides.pdf", looksLike: "lecture slides" }, { name: "Tentamen 2023.pdf", looksLike: "old exam" }, { name: "Banner.png", looksLike: "other" }],
			deadlines: [{ what: "Lab 1 hand-in", quote: "fredag 2 oktober 2099 kl 17:00", date: "2099-10-02", kind: "deadline" }, { what: "Invented", quote: "tisdag 9 mars", date: "2099-03-09", kind: "deadline" }],
		});
		const s2 = await ex.exploreTurn(folder, { html: MODULES }, { engine: mods.engine, handOff: () => { handedOff++; } });
		assert.deepEqual(s2.deadlines.map((d) => d.what), ["Lab 1 hand-in"], "a deadline whose words are not on the page is dropped");
		assert.deepEqual(s2.files.map((f) => f.name), ["Lecture 1 slides.pdf", "Tentamen 2023.pdf"], "only useful files");
		assert.equal(ex.progressOf(s2).filesToDownload, 2);
		// Files was still pending, so it comes next, then the download request.
		assert.match(s2.current.text, /Files|Announcements/);

		const files = engineOf({ title: "Files", links: [], files: [], deadlines: [] });
		const s3 = await ex.exploreTurn(folder, { text: "Files\nLecture 1 slides.pdf\nTentamen 2023.pdf" }, { engine: files.engine, handOff: () => { handedOff++; } });
		assert.ok(!JSON.stringify(s3).includes("instructure.com"), "no Canvas address is kept");
		let s = s3;
		if (s.current.kind === "open") {
			const rest = engineOf({ title: "Announcements", links: [], files: [], deadlines: [] });
			s = await ex.exploreTurn(folder, { text: "Announcements\nWelcome" }, { engine: rest.engine, handOff: () => { handedOff++; } });
		}
		assert.equal(s.current.kind, "download");
		assert.match(s.current.text, /^Download Lecture 1 slides\.pdf, Tentamen 2023\.pdf \(they look like .*\) and drop them here/);

		const none = engineOf();
		const sentToSf: { code: string; what: string; date: string }[] = [];
		const fin = await ex.exploreTurn(folder, {}, { engine: none.engine, handOff: () => { handedOff++; }, studyflow: { existing: async () => [], add: async (code, i) => { sentToSf.push({ code, what: i.what, date: i.date }); return "ok"; } } });
		assert.equal(fin.status, "done");
		assert.equal(fin.current.kind, "done");
		assert.match(fin.current.text, /^Done, I have everything I need/);
		assert.equal(handedOff, 1, "hands back to the setup pipeline once");

		const summary = library.getDoc(fin.summaryDocId!)!;
		assert.equal(summary.title, "Canvas map");
		assert.equal(summary.folder, folder);
		const text = library.docSections(summary.id).map((x) => x.text).join("\n");
		assert.match(text, /fredag 2 oktober 2099 kl 17:00/);
		assert.match(text, /Lecture 1 slides\.pdf/);

		const onDisk = JSON.parse(fs.readFileSync(path.join(DATA, "setup", `${folder}-canvas.json`), "utf8"));
		assert.equal(onDisk.status, "done");
		assert.ok(onDisk.pages.length >= 3 && Array.isArray(onDisk.pending) && Array.isArray(onDisk.files) && onDisk.deadlines[0].quote);
		assert.equal(library.listDocs(folder).filter((d) => d.title !== "Canvas map").length, fin.pages.length);
		assert.ok(Array.isArray(fin.sent), "the dated work was sent");
	});

	it("stops when the user says stop, and does not read the same page twice", async () => {
		const f2 = ensureFolder("Andra kursen");
		ex.startExplore(f2);
		const a = engineOf({ title: "Home", links: [{ name: "Modules" }], files: [], deadlines: [] });
		const s1 = await ex.exploreTurn(f2, { html: HOME }, { engine: a.engine });
		const again = await ex.exploreTurn(f2, { html: HOME }, { engine: engineOf().engine });
		assert.equal(again.pages.length, s1.pages.length, "a repeated paste adds nothing");
		let stopped = 0;
		const fin = await ex.exploreTurn(f2, { stop: true }, { engine: engineOf().engine, handOff: () => { stopped++; } });
		assert.equal(fin.status, "stopped");
		assert.equal(fin.current.kind, "done");
		assert.equal(stopped, 1);
	});

	it("stops by itself when nothing useful is left", async () => {
		const f3 = ensureFolder("Tredje kursen");
		ex.startExplore(f3);
		const a = engineOf({ title: "Home", links: [{ name: "People" }, { name: "Discussions" }], files: [], deadlines: [] });
		const s = await ex.exploreTurn(f3, { html: HOME }, { engine: a.engine, handOff: () => {} });
		assert.equal(s.status, "done");
	});
});

describe("the panel", () => {
	const map = (over: object = {}) => ({
		version: 1, folder: "f", status: "exploring", startedAt: "t", updatedAt: "t",
		pages: Array.from({ length: 8 }, (_, i) => ({ docId: `d${i}`, title: `P${i}` })),
		pending: [{ name: "Files", rank: 90 }, { name: "Exams", rank: 90 }, { name: "Misc", rank: 40 }],
		files: Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.pdf`, looksLike: "lecture slides" })),
		deadlines: [], current: { kind: "open", text: 'Next: open "Files" and paste everything.' }, ...over,
	}) as never;
	it("shows progress, the instruction and a big paste box", () => {
		const out = renderToStaticMarkup(<CanvasExplorePanel map={map()} busy={false} onSend={() => {}} onStop={() => {}} />);
		assert.match(out, /8 pages read, 3 to go, 5 files to download/);
		assert.match(out, /Next: open &quot;Files&quot; and paste everything/);
		assert.match(out, /<textarea/);
	});
	it("keeps the HTML when the clipboard has it", () => {
		const data = { getData: (t: string) => (t === "text/html" ? "<h1>Hi</h1><a href='/x'>x</a>" : "Hi x") };
		assert.deepEqual(pastedPayload(data), { html: "<h1>Hi</h1><a href='/x'>x</a>" });
		assert.deepEqual(pastedPayload({ getData: (t: string) => (t === "text/plain" ? "just text" : "") }), { text: "just text" });
	});
});
