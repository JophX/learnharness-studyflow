/**
 * "Find course material": from one starting point (a course page, a Git repository, a course code) follow the
 * course's own links, collect everything about the course, save it into the course folder, write the plain report and hand
 * over to the course setup (which writes the course plan). The helper model only chooses what to open; the boundary, the
 * polite fetching, the saving and the report are code. State for the page: data/setup/<folder>-find.json.
 */
import { setupPrompt } from "../../../agent/setup-prompts.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../../config.ts";
import type { PiEngine } from "../../../agent/models.ts";
import { runSubagent } from "../../../agent/subagents/pi-run.ts";
import type { DocRole } from "../../../core/doc-role.ts";
import type { SearchProvider } from "../../../core/search.ts";
import { getFolder } from "../../../store/folders.ts";
import { addPasted, deleteDoc, docSections, listDocs, updateDoc } from "../../../store/library.ts";
import { engineForSession } from "../../chat-handler.ts";
import { importUploads } from "../../library-import.ts";
import { searchProvider } from "../../search.ts";
import { Net } from "./net.ts";
import { findCourseCode, normCode, parseHttp, repoCloneUrl, Scope } from "./scope.ts";
import { Finder, libraryHashes, progressLine, Stager, type Problem, type Source } from "./tools.ts";

export const MAX_TURNS = 300;
export const SOURCES_TITLE = "Course material: where everything came from";

export type FindStatus = "running" | "done" | "stopped" | "failed";
export interface FindReport {
	headline: string;
	/** "12 slides, 6 old exams ..." */
	found: string;
	from: string[];
	notes: string[];
	couldNot: Problem[];
}
export interface FindState {
	version: 1;
	folder: string;
	status: FindStatus;
	/** What it is doing right now, in words. */
	doing: string;
	/** The live count: "found 34 files: 12 slides, 6 old exams ...". */
	message: string;
	startedAt: string;
	updatedAt: string;
	/** What the student gave. */
	start: string;
	found: number;
	saved: number;
	duplicates: number;
	/** Links to other parts of the web that were left alone. */
	leftAlone: number;
	unreachable: Problem[];
	sources: Source[];
	report?: FindReport;
	error?: string;
}

export interface FindDeps {
	/** The cheap model; default is the "explorer" session role. */
	engine?: PiEngine | undefined;
	fetchImpl?: typeof fetch | undefined;
	delayMs?: number | undefined;
	sleep?: ((ms: number) => Promise<void>) | undefined;
	search?: (() => SearchProvider | null) | undefined;
	cloneAddress?: ((url: string) => string) | undefined;
	allowLocalClone?: boolean | undefined;
	/** Starts the course setup once the material is saved. */
	handOff?: ((folder: string, roles: (DocRole | undefined)[]) => unknown) | undefined;
	maxTurns?: number | undefined;
}

// ─── The state on disk ────────────────────────────────────────────────────

const stateFile = (folder: string) => path.join(PATHS.data, "setup", `${folder.replace(/[^\p{L}\p{N}_-]+/gu, "-")}-find.json`);
const jobs = new Map<string, { abort: AbortController; done: Promise<FindState> }>();
export const isFinding = (folder: string) => jobs.has(folder);

export function readFind(folder: string): FindState | null {
	try {
		const s = JSON.parse(fs.readFileSync(stateFile(folder), "utf8")) as FindState;
		if (s.version !== 1) return null;
		if (s.status === "running" && !jobs.has(folder)) {
			return { ...s, status: "failed", doing: "", error: "It was interrupted (the app was closed or restarted). What was already saved is in the course folder. Run it again to continue." };
		}
		return s;
	} catch {
		return null;
	}
}
function writeFind(s: FindState): void {
	const file = stateFile(s.folder);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	s.updatedAt = new Date().toISOString();
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(s, null, 1) + "\n");
	fs.renameSync(tmp, file);
}

// ─── What the student gave ────────────────────────────────────────────────

export interface Start { urls: string[]; code?: string | undefined; text: string }
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const trimUrl = (u: string) => u.replace(/[.,;:!?)\]}>]+$/, "");

/** Links and a course code from whatever was typed or pasted (a link, a code, a sentence, the text of a document). */
export function parseStart(input: string, folder: string): Start {
	const urls = [...new Set((input.match(URL_RE) ?? []).map(trimUrl).filter((u) => parseHttp(u)))];
	const rest = input.replace(URL_RE, " ");
	const info = getFolder(folder);
	let code = findCourseCode(rest);
	if (!code) for (const u of urls) { code = findCourseCode(decodeURIComponent(u.replace(/%(?![0-9a-f]{2})/gi, ""))); if (code) break; }
	if (!code && !urls.length && !input.trim()) code = (info?.studyflowCode ? normCode(info.studyflowCode) : undefined) ?? findCourseCode(info?.title ?? "");
	if (!urls.length && !input.trim()) {
		// Nothing typed: the course's own documents may name where the course lives (its PM, a saved web page).
		const picks = listDocs(folder).filter((d) => d.role === "course_pm" || d.role === "web_page").slice(0, 12);
		for (const d of picks) {
			for (const s of docSections(d.id).slice(0, 40)) {
				for (const m of s.text.match(URL_RE) ?? []) {
					const u = trimUrl(m);
					const p = parseHttp(u);
					if (!p || urls.includes(u)) continue;
					if ((code && normCode(u).includes(code)) || repoCloneUrl(u)) urls.push(u);
				}
			}
		}
	}
	return { urls, code, text: input.trim() };
}

// ─── The run ──────────────────────────────────────────────────────────────

class Run {
	readonly state: FindState;
	private lastWrite = 0;
	stage!: Stager;
	finder!: Finder;
	readonly abort: AbortController;
	private readonly fetchLike: Pick<FindDeps, "fetchImpl" | "delayMs" | "sleep">;
	fromLines: string[] = [];
	notes: string[] = [];

	constructor(readonly folder: string, readonly start: Start, readonly deps: FindDeps, abort: AbortController) {
		this.abort = abort;
		const now = new Date().toISOString();
		this.state = {
			version: 1, folder, status: "running", doing: "Starting", message: "", startedAt: now, updatedAt: now, start: start.text || start.code || "(from the course's own documents)",
			found: 0, saved: 0, duplicates: 0, leftAlone: 0, unreachable: [], sources: [],
		};
		this.fetchLike = deps;
	}

	touch(force = false): void {
		const s = this.state;
		const items = this.stage?.items ?? [];
		s.found = items.length;
		s.duplicates = this.stage?.duplicates ?? 0;
		s.message = progressLine(items);
		if (this.finder) { s.unreachable = [...this.finder.unreachable]; s.leftAlone = this.finder.scope.refused; }
		const now = Date.now();
		if (force || now - this.lastWrite > 400) { this.lastWrite = now; writeFind(s); }
	}
	doing(text: string): void { this.state.doing = text; this.touch(true); }

	netOptions() {
		return { ...(this.fetchLike.fetchImpl ? { fetchImpl: this.fetchLike.fetchImpl } : {}), ...(this.fetchLike.delayMs !== undefined ? { delayMs: this.fetchLike.delayMs } : {}), ...(this.fetchLike.sleep ? { sleep: this.fetchLike.sleep } : {}) };
	}
}

const tmpRoot = () => path.join(PATHS.data, "tmp");

export function startFind(folder: string, input: string, deps: FindDeps = {}): FindState {
	const going = jobs.get(folder);
	if (going) return readFind(folder)!;
	const abort = new AbortController();
	const run = new Run(folder, parseStart(input, folder), deps, abort);
	const done = execute(run).catch((e) => {
		run.state.status = "failed";
		run.state.doing = "";
		run.state.error = `Something went wrong: ${e instanceof Error ? e.message : String(e)}. Whatever was saved before this is in the course folder.`;
		run.touch(true);
		return run.state;
	}).finally(() => jobs.delete(folder));
	jobs.set(folder, { abort, done });
	run.touch(true);
	return run.state;
}
export function stopFind(folder: string): boolean {
	const j = jobs.get(folder);
	if (!j) return false;
	j.abort.abort();
	return true;
}
/** Resolves when the run in this folder ends (for tests and shutdown). */
export const findDone = (folder: string): Promise<FindState | null> => jobs.get(folder)?.done ?? Promise.resolve(readFind(folder));

const promptText = (): string => setupPrompt("find-material.md");
const host = (u: string) => parseHttp(u)?.hostname.replace(/^www\./, "") ?? u;

async function execute(run: Run): Promise<FindState> {
	const { state, start, deps, folder } = run;
	const signal = run.abort.signal;
	if (!start.urls.length && !start.code) {
		state.status = "failed";
		state.doing = "";
		state.error = "I need a link, a repository address or a course code (such as DD2424) to know which course to look for. Paste one above.";
		run.touch(true);
		return state;
	}
	const stageDir = path.join(tmpRoot(), `find-${folder.replace(/[^\p{L}\p{N}_-]+/gu, "-")}-${Date.now()}`);
	try {
		fs.mkdirSync(stageDir, { recursive: true });
		run.doing("Checking what the course folder already holds");
		run.stage = new Stager(stageDir, libraryHashes(folder), () => run.touch());
		const webUrls = start.urls;
		const scope = new Scope(webUrls, start.code);
		const finder = new Finder({
			scope, net: new Net(run.netOptions()), stage: run.stage, signal, search: deps.search ?? searchProvider, cloneAddress: deps.cloneAddress, allowLocalClone: deps.allowLocalClone, onChange: () => run.touch(),
		});
		run.finder = finder;

		// 1. Repositories the student gave.
		for (const u of webUrls) {
			const repo = repoCloneUrl(u);
			if (!repo) continue;
			run.doing(`Copying the repository ${host(repo)}${new URL(repo).pathname}`);
			await finder.cloneRepo(repo);
			if (signal.aborted) return await finishRun(run, "stopped");
		}

		// 2. The helper follows the course's own links.
		for (const u of webUrls) if (!repoCloneUrl(u)) finder.seed(u, "the starting point");
		const worthAgent = webUrls.some((u) => !repoCloneUrl(u)) || !!start.code;
		if (worthAgent) await agentPhase(run, finder);
		if (signal.aborted) return await finishRun(run, "stopped");

		// 3. Repositories the course pages named.
		for (const r of [...finder.repos.values()]) {
			if (finder.cloned.has(r.url)) continue;
			run.doing(`Copying the repository ${host(r.url)}${new URL(r.url).pathname}`);
			await finder.cloneRepo(r.url, r.from);
			if (signal.aborted) break;
		}
		return await finishRun(run, signal.aborted ? "stopped" : "done");
	} finally {
		try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* a leftover staging folder under data/tmp is harmless */ }
	}
}

async function agentPhase(run: Run, finder: Finder): Promise<void> {
	const { start, deps } = run;
	const lines: string[] = [];
	if (start.code) lines.push(`Course code: ${start.code}`);
	if (start.text && !start.urls.length) lines.push(`The student typed: ${start.text}`);
	const starts = start.urls.filter((u) => !repoCloneUrl(u));
	if (starts.length) lines.push(`Starting points:\n${starts.map((u) => `- ${u}`).join("\n")}`);
	lines.push(starts.length ? "Begin with open_page on a starting point." : "No address was given: begin with search_course for the course code.");
	run.doing(starts[0] ? `Reading ${host(starts[0])}` : "Searching for the course page");
	const engine = deps.engine ?? engineForSession("explorer");
	try {
		await runSubagent(finder.tools(), {
			role: "extractor",
			...(engine ? { engine } : {}),
			systemPrompt: promptText(),
			prompt: lines.join("\n\n"),
			maxTurns: deps.maxTurns ?? MAX_TURNS,
			abortSignal: run.abort.signal,
			shouldStop: () => finder.finished,
			onToolStart: (name, args) => {
				const a = (args ?? {}) as { url?: string; query?: string };
				run.doing(name === "open_page" ? (a.url ? `Reading ${host(a.url)}${parseHttp(a.url)?.pathname.slice(0, 40) ?? ""}` : "Reading the next course page")
					: name === "download_file" ? `Downloading ${a.url ? decodeURIComponent(a.url.split("/").pop() ?? "a file").slice(0, 50) : "a file"}`
					: name === "clone_repo" ? "Copying a repository"
					: name === "search_course" ? `Searching for ${a.query ?? "the course"}` : "Finishing up");
			},
		});
	} catch (e) {
		if (run.abort.signal.aborted) return;
		run.notes.push(`The helper that follows links stopped early (${e instanceof Error ? e.message : String(e)}). What it had found is saved. Run it again to continue.`);
	}
}

// ─── Saving, the sources list, the report, the hand-over ─────────────────

async function finishRun(run: Run, status: "done" | "stopped"): Promise<FindState> {
	const { state, folder, deps, finder, stage } = run;
	const sources: Source[] = [...finder.sources];
	run.doing(status === "stopped" ? "Stopped: saving what was found" : "Saving into the course folder");
	const problems: Problem[] = [...finder.unreachable];
	const roles: (DocRole | undefined)[] = [];
	let saved = 0;
	const unreadable: string[] = [];
	const items = [...stage.items];
	for (let i = 0; i < items.length; i++) {
		const it = items[i]!;
		state.message = `saving ${i + 1} of ${items.length}: ${path.posix.basename(it.rel)}`;
		run.touch();
		try {
			const r = await importUploads(folder, [{ name: it.rel, file: it.abs }], "find");
			if (r.added.length) { saved += r.added.length; for (const d of r.added) roles.push(d.role); }
			else if (r.skipped > 0) unreadable.push(path.posix.basename(it.rel));
			else if (r.lines.some((l) => l !== "Nothing new to add.")) problems.push({ what: path.posix.basename(it.rel), why: r.lines.join(" "), fix: "Open the original and drop it in by hand." });
		} catch (e) {
			problems.push({ what: path.posix.basename(it.rel), why: e instanceof Error ? e.message : String(e), fix: "Open the original and drop it in by hand." });
		}
	}
	if (unreadable.length) problems.push({ what: `${unreadable.length} file${unreadable.length === 1 ? "" : "s"} the library cannot read (${unreadable.slice(0, 4).join(", ")}${unreadable.length > 4 ? ", ..." : ""})`, why: "the format (for example old .doc, .xls or .ppt files) cannot be turned into text", fix: "Open them and save as PDF, then drop the PDFs here." });
	state.saved = saved;
	state.found = items.length;
	state.duplicates = stage.duplicates;
	state.leftAlone = finder.scope.refused;
	state.unreachable = problems;
	state.sources = sources;
	state.message = progressLine(items);

	const stoppedEarly = finder.unopened().length;
	const from: string[] = [...run.fromLines];
	const sites = [...new Set(sources.map((s) => host(s.url)))].filter((h) => h && !run.fromLines.some((l) => l.includes(h)));
	if (sites.length) from.push(`Web pages and files on: ${sites.slice(0, 6).join(", ")}${sites.length > 6 ? ", ..." : ""}`);
	if (finder.cloned.size) from.push(`Git ${finder.cloned.size === 1 ? "repository" : "repositories"}: ${[...finder.cloned.keys()].map((u) => u.replace(/^https?:\/\//, "")).join(", ")}`);
	const notes = [...run.notes];
	if (stage.duplicates) notes.push(`${stage.duplicates} file${stage.duplicates === 1 ? " was" : "s were"} the same as one already found or already in the folder, so each was kept once.`);
	if (finder.scope.refused) notes.push(`I left ${finder.scope.refused} link${finder.scope.refused === 1 ? "" : "s"} to other parts of the web alone: I only follow links that belong to this course.`);
	if (status === "stopped") notes.push("You stopped it. What was found so far is saved, and the course plan was not started.");
	else if (stoppedEarly && !finder.finished) notes.push(`I stopped before opening ${stoppedEarly} more course page${stoppedEarly === 1 ? "" : "s"}. Run it again to continue.`);
	if (!items.length && !problems.length) notes.push("I did not find any course material from this starting point. Try the address of the course's own page, or the course code.");

	const src = sourcesDocument(run, sources, problems, items.length, saved);
	try {
		for (const d of listDocs(folder).filter((x) => x.title === SOURCES_TITLE)) deleteDoc(d.id);
		const doc = await addPasted({ folder, title: SOURCES_TITLE, text: src });
		updateDoc(doc.id, { role: "web_page", roleBy: "model" });
	} catch (e) {
		notes.push(`The list of sources could not be saved as a document (${e instanceof Error ? e.message : String(e)}); it is still shown here.`);
	}

	state.report = {
		headline: items.length ? `Found ${items.length} file${items.length === 1 ? "" : "s"} and saved ${saved} into this course.` : "Nothing was found to save.",
		found: progressLine(items).replace(/^found \d+ files?: /, ""),
		from,
		notes,
		couldNot: problems,
	};
	state.status = status;
	state.doing = status === "done" && saved ? "Reading the course" : "";
	run.touch(true);
	if (status === "done" && saved > 0) {
		try {
			const hand = deps.handOff ?? defaultHandOff;
			const going = hand(folder, roles);
			if (going && typeof (going as Promise<unknown>).catch === "function") (going as Promise<unknown>).catch((e: unknown) => { state.error = `The course plan could not be started (${e instanceof Error ? e.message : String(e)}).`; run.touch(true); });
		} catch (e) {
			state.error = `The course plan could not be started (${e instanceof Error ? e.message : String(e)}).`;
			run.touch(true);
		}
	}
	return state;
}

/** The import already handed what came to the material pipeline (library-import.ts: sort, understand, connect, and the receipt); the plan waits for the learner. */
async function defaultHandOff(_folder: string, _roles: (DocRole | undefined)[]): Promise<unknown> {
	return undefined;
}

function sourcesDocument(run: Run, sources: readonly Source[], problems: readonly Problem[], found: number, saved: number): string {
	const out: string[] = [`# ${SOURCES_TITLE}`, "", `Started from: ${run.state.start}`, `Date: ${new Date().toISOString().slice(0, 10)}`, `Found ${found} files; ${saved} saved into this folder.`, ""];
	out.push("## Where each thing came from", "");
	for (const s of sources) out.push(`- ${s.what}: ${s.url}${s.foundOn ? ` (found on ${s.foundOn})` : ""}${s.saved ? ` -> saved as ${s.saved}` : ""}`);
	if (problems.length) {
		out.push("", "## What could not be reached", "");
		for (const p of problems) out.push(`- ${p.what}: ${p.why}. What to do: ${p.fix}`);
	}
	return out.join("\n");
}
