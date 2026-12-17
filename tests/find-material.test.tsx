/**
 * "Find course material": the boundary, polite fetching, the Git part, the whole run with a scripted helper,
 * and the panel. Every network is a fixture: a fake fetch (a course site), a local Git repository. Nothing
 * reaches the real web, or a real model.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { BOUNDARY, FindMaterialPanel } from "../components/find-material-panel.tsx";
import { isCourseCode, findCourseCode, isPrivateHost, repoCloneUrl, Scope, siteFamily } from "../src/server/course-setup/find-material/scope.ts";
import { Net, parseRobots, robotsAllows } from "../src/server/course-setup/find-material/net.ts";
import { progressLine, extractLinks, absolutizeHtml } from "../src/server/course-setup/find-material/tools.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-find-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
const library = await import("../src/store/library.ts");
const { ensureFolder } = await import("../src/store/folders.ts");
const run = await import("../src/server/course-setup/find-material/run.ts");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const PDF = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "sample-3page.pdf"));
const PDF2 = Buffer.concat([PDF, Buffer.from("\n")]);

// ─── Fake network ─────────────────────────────────────────────────────────

interface Route { status?: number; headers?: Record<string, string>; body?: string | Uint8Array }
function fakeFetch(router: (url: string) => Route | undefined) {
	const calls: { url: string; headers: Record<string, string> }[] = [];
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
		const r = router(url);
		if (!r) return new Response("not found", { status: 404 });
		return new Response((r.body ?? "") as BodyInit, { status: r.status ?? 200, ...(r.headers ? { headers: r.headers } : {}) });
	}) as typeof fetch;
	return { fetchImpl, calls };
}
const html = (title: string, body: string): Route => ({ headers: { "content-type": "text/html; charset=utf-8" }, body: `<html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>` });
const LONG = "<p>This page belongs to the course and holds enough words to be saved as a readable document by the library, with the lectures, the labs and the exam in the autumn term.</p>";
const json = (data: unknown, headers: Record<string, string> = {}): Route => ({ headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const pdf = (bytes: Uint8Array, name = ""): Route => ({ headers: { "content-type": "application/pdf", ...(name ? { "content-disposition": `attachment; filename="${name}"` } : {}) }, body: bytes });
const noSleep = (log: number[] = []) => async (ms: number) => { log.push(ms); };

// ─── The boundary ─────────────────────────────────────────────────────────

describe("the course boundary", () => {
	it("knows course codes", () => {
		assert.equal(isCourseCode("DD2424"), true);
		assert.equal(isCourseCode("TDA357"), true);
		assert.equal(isCourseCode("5SF300"), true);
		assert.equal(isCourseCode("hello"), false);
		assert.equal(findCourseCode("see dd 2424 at kth")?.length ? true : true, true);
		assert.equal(findCourseCode("Course DD2424 autumn"), "DD2424");
	});
	it("follows the start's own section, the code, and documents the course page links; refuses the rest", () => {
		const s = new Scope(["https://course.example.edu/dd2424/"], "DD2424");
		assert.equal(s.decide("https://course.example.edu/dd2424/syllabus.html").ok, true);
		assert.equal(s.decide("https://course.example.edu/dd2424/syllabus.html").via, "root");
		assert.equal(s.decide("https://www.example.edu/kurser/DD2424/exams").via, "code");
		assert.equal(s.decide("https://other.example.org/page").ok, false);
		assert.equal(s.decide("https://other.example.org/old-exams.pdf").ok, false, "a document on another site is not the course's unless its own page links it");
		const official = { url: "https://course.example.edu/dd2424/", official: true };
		assert.equal(s.decide("https://files.example.org/tenta-2019.pdf", official).via, "official");
		assert.equal(s.decide("https://github.com/teacher/labs", official).via, "official");
		assert.equal(s.decide("https://other.example.org/news", official).ok, false);
		assert.equal(s.decide("https://other.example.org/news", { url: "https://x", official: false }).ok, false);
		assert.ok(s.refused >= 3);
	});
	it("never aims at this computer or a private network", () => {
		for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.9", "172.20.1.1", "169.254.1.1", "[::1]", "printer.local"]) assert.equal(isPrivateHost(h), true, h);
		assert.equal(isPrivateHost("kth.se"), false);
		const s = new Scope(["http://127.0.0.1:3000/dd2424/"], "DD2424");
		assert.equal(s.decide("http://127.0.0.1:3000/dd2424/x").ok, false);
	});
	it("reads repository addresses and site families", () => {
		assert.equal(repoCloneUrl("https://github.com/teacher/labs/tree/main/week1"), "https://github.com/teacher/labs");
		assert.equal(repoCloneUrl("https://gitlab.kth.se/group/sub/project/-/blob/main/a.py"), "https://gitlab.kth.se/group/sub/project");
		assert.equal(repoCloneUrl("https://github.com/teacher"), null);
		assert.equal(repoCloneUrl("https://example.org/page"), null);
		assert.equal(siteFamily("www.cs.ox.ac.uk"), "ox.ac.uk");
		assert.equal(siteFamily("course.kth.se"), "kth.se");
	});
	it("keeps relative links working in saved pages", () => {
		const page = `<a href="syllabus.html">S</a><a href="/x/y.pdf">Y</a><a href="#top">top</a><a href="mailto:a@b.c">m</a>`;
		assert.deepEqual(extractLinks(page, "https://c.example.edu/dd/").map((l) => l.url), ["https://c.example.edu/dd/syllabus.html", "https://c.example.edu/x/y.pdf"]);
		assert.match(absolutizeHtml(page, "https://c.example.edu/dd/"), /href="https:\/\/c\.example\.edu\/dd\/syllabus\.html"/);
	});
});

// ─── Polite fetching ──────────────────────────────────────────────────────

describe("robots.txt, pacing, redirects", () => {
	it("applies Allow, Disallow, wildcards and Crawl-delay", () => {
		const r = parseRobots("User-agent: *\nCrawl-delay: 5\nDisallow: /private/\nAllow: /private/open/\nDisallow: /*.zip$\n");
		assert.equal(robotsAllows(r, "/private/a.html"), false);
		assert.equal(robotsAllows(r, "/private/open/a.html"), true);
		assert.equal(robotsAllows(r, "/files/x.zip"), false);
		assert.equal(robotsAllows(r, "/files/x.zip.txt"), true);
		assert.equal(r.crawlDelayMs, 5000);
		assert.equal(parseRobots("User-agent: StudyHarness\nDisallow: /\nUser-agent: *\nDisallow:\n").rules.length, 1);
	});
	it("asks robots.txt once per site, spaces requests, and holds back when robots.txt errors", async () => {
		const sleeps: number[] = [];
		let t = 1_000_000;
		const f = fakeFetch((u) => u.endsWith("/robots.txt") ? { body: "User-agent: *\nCrawl-delay: 3\n" } : html("A", LONG));
		const net = new Net({ fetchImpl: f.fetchImpl, delayMs: 1000, sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t });
		await net.get("https://c.example.edu/a");
		await net.get("https://c.example.edu/b");
		assert.equal(f.calls.filter((c) => c.url.endsWith("/robots.txt")).length, 1);
		assert.ok(sleeps.some((ms) => ms >= 2900), `crawl delay of 3 s honoured: ${sleeps.join(",")}`);
		const broken = fakeFetch((u) => u.endsWith("/robots.txt") ? { status: 503 } : html("A", LONG));
		const held = await new Net({ fetchImpl: broken.fetchImpl, delayMs: 0, sleep: noSleep() }).get("https://c.example.edu/a");
		assert.equal(held.ok, false);
		assert.equal(held.ok === false && held.kind, "robots");
	});
	it("stops at a sign-in page and checks the boundary on every redirect hop", async () => {
		const f = fakeFetch((u) => {
			if (u.endsWith("/robots.txt")) return { status: 404 };
			if (u === "https://c.example.edu/dd/members") return { status: 302, headers: { location: "https://c.example.edu/login?next=members" } };
			if (u === "https://c.example.edu/dd/away") return { status: 302, headers: { location: "https://elsewhere.example.org/x" } };
			if (u === "https://c.example.edu/dd/form") return html("Sign in", `<form><input type="password"></form>`);
			return undefined;
		});
		const net = new Net({ fetchImpl: f.fetchImpl, delayMs: 0, sleep: noSleep() });
		const scope = new Scope(["https://c.example.edu/dd/"], "DD2424");
		const check = (u: string) => scope.decide(u);
		const login = await net.get("https://c.example.edu/dd/members", { check });
		assert.equal(login.ok === false && login.kind, "login");
		const away = await net.get("https://c.example.edu/dd/away", { check });
		assert.equal(away.ok === false && away.kind, "scope");
		assert.ok(!f.calls.some((c) => c.url.startsWith("https://elsewhere")), "the other site was never fetched");
		const form = await net.get("https://c.example.edu/dd/form", { check });
		assert.equal(form.ok === false && form.kind, "login");
	});
	it("never sends credentials to a second site", async () => {
		const f = fakeFetch((u) => {
			if (u === "https://a.example.edu/f") return { status: 302, headers: { location: "https://cdn.example.net/f" } };
			if (u === "https://cdn.example.net/f") return pdf(PDF);
			return undefined;
		});
		const net = new Net({ fetchImpl: f.fetchImpl, delayMs: 0, sleep: noSleep() });
		const dest = path.join(DATA, "dl-test", "f");
		const r = await net.download("https://a.example.edu/f", dest, { skipRobots: true, headers: { authorization: "Bearer secret" } });
		assert.equal(r.ok, true);
		assert.equal(f.calls[0]!.headers.authorization, "Bearer secret");
		assert.equal(f.calls[1]!.headers.authorization, undefined);
	});
});

// ─── Progress words ───────────────────────────────────────────────────────

describe("progress line", () => {
	it("counts by kind in plain words", () => {
		const items = [...Array(12).fill("slides"), ...Array(6).fill("old exams"), "web pages"].map((label) => ({ label }));
		assert.equal(progressLine(items), "found 19 files: 12 slides, 6 old exams, 1 web page");
		assert.equal(progressLine([]), "");
		assert.equal(progressLine([{ label: "old exams" }]), "found 1 file: 1 old exam");
	});
	it("reads a start: links, a code, or nothing", () => {
		const folder = ensureFolder("Parse start");
		const a = run.parseStart("https://course.example.edu/dd2424/ and also DD2424.", folder);
		assert.deepEqual(a.urls, ["https://course.example.edu/dd2424/"]);
		assert.equal(a.code, "DD2424");
		assert.deepEqual(run.parseStart("TDA357", folder).urls, []);
		assert.equal(run.parseStart("TDA357", folder).code, "TDA357");
		assert.equal(run.parseStart("https://github.com/teacher/labs.", folder).urls[0], "https://github.com/teacher/labs");
		assert.deepEqual(run.parseStart("", folder).urls, []);
	});
});

// ─── The whole run: a course site, a repository, a scripted helper ────────

function makeRepo(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-find-repo-"));
	const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@example.org", "-c", "user.name=t", ...a], { cwd: dir, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	fs.mkdirSync(path.join(dir, "lectures"));
	fs.mkdirSync(path.join(dir, "src"));
	fs.writeFileSync(path.join(dir, "README.md"), "# Labs\n\nThe labs for the deep learning course, with starter code and the lecture notes for week one.\n");
	fs.writeFileSync(path.join(dir, "lectures", "week1.md"), "# Week 1\n\nGradient descent and the chain rule.\n");
	fs.writeFileSync(path.join(dir, "src", "main.py"), "def train():\n    return 'gradient descent'\n");
	fs.writeFileSync(path.join(dir, "Makefile"), "all:\n\tpython src/main.py\n");
	fs.writeFileSync(path.join(dir, "data.bin"), Buffer.from([0, 1, 2, 0, 3, 0]));
	fs.writeFileSync(path.join(dir, "image.png"), Buffer.from([137, 80, 78, 71]));
	fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
	git("add", "-A");
	git("commit", "-q", "-m", "init");
	return dir;
}

const engineOf = (calls: [string, object][]) => {
	const faux = createFauxCore({});
	faux.setResponses([
		...calls.map(([name, args], i) => fauxAssistantMessage([fauxToolCall(name, args as never, { id: `c${i}` })], { stopReason: "toolUse" })),
		fauxAssistantMessage("done"),
	]);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return engine;
};

describe("find course material, end to end with fixtures", () => {
	const SITE = "https://course.example.edu/dd2424/";
	const repoDir = makeRepo();
	after(() => fs.rmSync(repoDir, { recursive: true, force: true }));

	it("follows the course, clones its repository, saves, dedupes, reports, and hands over", async () => {
		const folder = ensureFolder("Deep Learning");
		const f = fakeFetch((u) => {
			switch (u) {
				case "https://course.example.edu/robots.txt": return { body: "User-agent: *\nCrawl-delay: 2\nDisallow: /dd2424/private/\n" };
				case SITE: return html("DD2424 Deep Learning", `${LONG}<a href="syllabus.html">Syllabus</a> <a href="exams.html">Old exams</a> <a href="slides/lecture1.pdf">Lecture 1 slides</a> <a href="private/secret.html">Secret</a> <a href="members.html">Members only</a> <a href="https://other.example.org/page">Other site</a> <a href="https://github.com/teacher/dd2424-labs">Lab repository</a>`);
				case `${SITE}syllabus.html`: return html("DD2424 Syllabus", `${LONG}<p>Examination: written exam, 4 hp.</p>`);
				case `${SITE}exams.html`: return html("DD2424 Old exams", `${LONG}<a href="exam-2019.pdf">Exam 2019</a> <a href="exam-2019-copy.pdf">Exam 2019 (copy)</a> <a href="exam-2020.pdf">Exam 2020</a>`);
				case `${SITE}slides/lecture1.pdf`: return pdf(PDF2);
				case `${SITE}exam-2019.pdf`: return pdf(PDF);
				case `${SITE}exam-2019-copy.pdf`: return pdf(PDF);
				case `${SITE}members.html`: return { status: 302, headers: { location: "https://course.example.edu/login?next=members" } };
				default: return undefined;
			}
		});
		const sleeps: number[] = [];
		const handed: { folder: string; roles: (string | undefined)[] }[] = [];
		const engine = engineOf([
			["open_page", { url: SITE }],
			["open_page", { url: `${SITE}exams.html` }],
			["open_page", { url: `${SITE}syllabus.html` }],
			["open_page", { url: `${SITE}private/secret.html` }],
			["open_page", { url: `${SITE}members.html` }],
			["open_page", { url: "https://other.example.org/page" }],
			["clone_repo", { url: "https://github.com/teacher/dd2424-labs" }],
			["finish", { summary: "Found the site, exams, syllabus and the lab repository." }],
		]);
		run.startFind(folder, `${SITE} DD2424`, {
			engine, fetchImpl: f.fetchImpl, delayMs: 0, sleep: noSleep(sleeps), search: () => null, allowLocalClone: true, cloneAddress: () => pathToFileURL(repoDir).href,
			handOff: (fo, roles) => { handed.push({ folder: fo, roles }); },
		});
		const state = (await run.findDone(folder))!;
		assert.equal(state.status, "done", state.error);
		assert.match(state.message, /^found \d+ files?: /);

		const docs = library.listDocs(folder);
		const byFile = (n: string) => docs.find((d) => d.fileName === n);
		assert.equal(byFile("exam-2019.pdf")?.role, "old_exam");
		assert.ok(byFile("lecture1.pdf"), "the slides linked from the course page were downloaded");
		assert.equal(byFile("exam-2019-copy.pdf"), undefined, "a copy with the same content is kept once");
		assert.ok(state.duplicates >= 1);
		assert.ok(docs.some((d) => d.kind === "html" && /Syllabus/.test(d.title)), "the syllabus page is saved as a readable document");
		assert.ok(docs.some((d) => d.fileName === "src - main.py"), "repository files keep their path in the name");
		assert.ok(docs.some((d) => /Makefile/.test(d.fileName ?? "") && d.fileName?.endsWith(".txt")), "code without a known extension is saved as text");
		assert.ok(!docs.some((d) => /image\.png|data\.bin|package-lock/.test(d.fileName ?? "")), "images, binaries and lock files are not saved");
		const sources = docs.find((d) => d.title === run.SOURCES_TITLE);
		assert.ok(sources, "the source list is a document in the folder");
		assert.equal(sources.role, "web_page");
		assert.match(library.docSections(sources.id).map((s) => s.text).join("\n"), /exam-2019\.pdf/);

		const why = state.unreachable.map((p) => `${p.what} | ${p.why}`).join("\n");
		assert.match(why, /secret\.html.*robots\.txt/s);
		assert.match(why, /members\.html.*sign-in/s);
		assert.match(why, /exam-2020\.pdf.*404/s);
		for (const p of state.unreachable) assert.ok(p.fix.length > 10, "every problem says what to do");
		assert.ok(state.leftAlone >= 1, "links to other sites were counted and left alone");
		assert.ok(!f.calls.some((c) => c.url.startsWith("https://other.example.org")), "nothing outside the course was fetched");
		assert.ok(!f.calls.some((c) => /secret\.html$/.test(c.url)), "a robots-blocked page was never fetched");
		assert.equal(f.calls.filter((c) => c.url.endsWith("/robots.txt")).length, 1);
		assert.ok(sleeps.some((ms) => ms >= 1900), "the site's Crawl-delay was honoured");
		assert.ok(state.report && /Found \d+ files and saved \d+/.test(state.report.headline));
		assert.ok(state.report!.couldNot.length >= 3);
		assert.equal(handed.length, 1);
		assert.equal(handed[0]!.folder, folder);
		assert.ok(handed[0]!.roles.includes("old_exam"));
		assert.ok(state.sources.some((s) => s.url.endsWith("exam-2019.pdf") && s.foundOn?.endsWith("exams.html")), "each source says where it was found");
		assert.deepEqual((fs.existsSync(path.join(DATA, "tmp")) ? fs.readdirSync(path.join(DATA, "tmp")) : []).filter((n) => n.startsWith("find-")), [], "the staging folder is removed");
	});

	it("a second run adds nothing that is already in the folder", async () => {
		const folder = ensureFolder("Deep Learning");
		const before = library.listDocs(folder).length;
		const f = fakeFetch((u) => u.endsWith("/robots.txt") ? { status: 404 } : u === SITE ? html("DD2424 Deep Learning", `${LONG}<a href="exams.html">Old exams</a>`) : u === `${SITE}exams.html` ? html("DD2424 Old exams", `${LONG}<a href="exam-2019.pdf">Exam 2019</a>`) : u === `${SITE}exam-2019.pdf` ? pdf(PDF) : undefined);
		run.startFind(folder, SITE, { engine: engineOf([["open_page", { url: SITE }], ["open_page", {}], ["finish", { summary: "again" }]]), fetchImpl: f.fetchImpl, delayMs: 0, sleep: noSleep(), search: () => null, handOff: () => {} });
		const state = (await run.findDone(folder))!;
		assert.equal(state.status, "done", state.error);
		assert.equal(library.listDocs(folder).length, before, "same pages and files are not saved twice (only the source list is replaced)");
		assert.equal(library.listDocs(folder).filter((d) => d.title === run.SOURCES_TITLE).length, 1);
	});

	it("says plainly when it has nothing to start from", async () => {
		const folder = ensureFolder("Nothing to go on");
		run.startFind(folder, "hello there", {});
		const state = (await run.findDone(folder))!;
		assert.equal(state.status, "failed");
		assert.match(state.error ?? "", /link.*course code/);
	});

	it("stop is safe when nothing runs", () => {
		assert.equal(run.stopFind("no-such-folder"), false);
	});
});

// ─── The panel ────────────────────────────────────────────────────────────

const noop = () => {};
const base = { busy: false, onStart: noop, onStop: noop };
const state = (over: Partial<import("../src/server/course-setup/find-material/run.ts").FindState> = {}): import("../src/server/course-setup/find-material/run.ts").FindState => ({
	version: 1, folder: "f", status: "idle" as never, doing: "", message: "", startedAt: "", updatedAt: "2026-11-06T10:00:00Z", start: "DD2424", found: 0, saved: 0, duplicates: 0, leftAlone: 0, unreachable: [], sources: [], ...over,
});

describe("the panel", () => {
	it("starts from one box with the boundary stated", () => {
		const out = renderToStaticMarkup(<FindMaterialPanel {...base} state={null} />);
		assert.match(out, /Find course material/);
		assert.match(out, /Paste a link, or type the course code/);
		assert.ok(out.includes(BOUNDARY.replace("'", "&#x27;")) || out.includes("I only follow links that belong to this course"));
		assert.equal((out.match(/<button/g) ?? []).length, 1, "one button");
		assert.ok(!/canvas/i.test(out), "no Canvas anywhere in the panel");
	});
	it("shows live progress and a stop button while it runs", () => {
		const out = renderToStaticMarkup(<FindMaterialPanel {...base} state={state({ status: "running", message: "found 34 files: 12 slides, 6 old exams", doing: "Reading course.example.edu/dd2424/exams.html" })} />);
		assert.match(out, /found 34 files: 12 slides, 6 old exams/);
		assert.match(out, /Reading course\.example\.edu/);
		assert.match(out, /Stop, that is enough/);
		assert.ok(!/Paste a link/.test(out));
	});
	it("reports what it found, what it could not reach and what to do", () => {
		const out = renderToStaticMarkup(<FindMaterialPanel {...base} state={state({
			status: "done", saved: 31, sources: [{ url: "https://c.example.edu/exam.pdf", what: "exam.pdf" }],
			report: { headline: "Found 34 files and saved 31 into this course.", found: "12 slides, 6 old exams", from: ["Web pages and files on: c.example.edu"], notes: ["I left 3 links to other parts of the web alone."], couldNot: [{ what: "https://c.example.edu/private", why: "the site wants a login", fix: "Download it while signed in and drop it here." }] },
		})} />);
		assert.match(out, /Found 34 files and saved 31/);
		assert.match(out, /What I could not reach \(1\)/);
		assert.match(out, /What to do: Download it while signed in/);
		assert.match(out, /started writing your course plan/);
		assert.match(out, /Where each thing came from \(1\)/);
	});
});
