/**
 * Guided Canvas walk (rule 44): the learner only pastes; the app does the digging. One page at a time, a cheap model
 * (session role "explorer") reads it and names the links, files and dated deadlines on it. Code keeps the map, ranks the
 * links, asks for the next page BY NAME until nothing useful is left, and decides when to stop. Every page is saved into
 * the course folder as a document (the roles stage gives it its role); the dates and work found go INTO STUDYFLOW at the
 * end (canvas-to-studyflow.ts: deduplicated, never kept here as dates). No Canvas token and no Canvas links.
 * One "Canvas map" document is written and control goes back to the course setup pipeline.
 * Map: data/setup/<folder>-canvas.json.
 */
import { setupPrompt } from "../../agent/setup-prompts.ts";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type, type Static } from "typebox";
import { PATHS } from "../../../config.ts";
import type { PiEngine } from "../../agent/models.ts";
import { runSubmitAgent } from "../../agent/subagents/submit-agent.ts";
import { htmlTitle, htmlToMarkdown, looksLikeHtml } from "../../core/html-doc.ts";
import { addPasted, deleteDoc } from "../../store/library.ts";
import { engineForSession } from "../chat-handler.ts";
import { pushWork, type FoundWork, type PushResult, type StudyflowSide } from "./canvas-to-studyflow.ts";

export const MAX_PAGES = 30;
const MAX_PAGE_CHARS = 30_000;
const DONE_TEXT = "Done, I have everything I need.";

export interface MapLink { name: string }
export interface Pending extends MapLink { rank: number }
export interface MapFile { name: string; looksLike: string; page: string }
export interface Deadline { what: string; quote: string; page: string; date: string; kind: "exam" | "deadline" }
export interface MapPage { docId: string; title: string; at: string }
export type Instruction = { kind: "open" | "download" | "done"; text: string; target?: string };
export interface CanvasMap {
	version: 1;
	folder: string;
	status: "exploring" | "done" | "stopped";
	startedAt: string;
	updatedAt: string;
	pages: MapPage[];
	/** Links and tabs found but not yet visited, best first. */
	pending: Pending[];
	/** Names visited or skipped as noise, normalised. */
	seen: string[];
	files: MapFile[];
	/** The download request has been given. */
	filesAsked?: boolean;
	deadlines: Deadline[];
	current: Instruction;
	/** Hashes of the pages read, so a repeated paste adds nothing. */
	hash: string[];
	summaryDocId?: string;
	/** What happened to each dated item when it was sent to StudyFlow. */
	sent?: PushResult[];
}
export interface ExploreInput { html?: string; text?: string; stop?: boolean }
export interface ExploreDeps {
	/** The cheap model; default is the "explorer" session role. */
	engine?: PiEngine | undefined;
	/** Hands back to the course setup pipeline once, when the exploration ends. */
	handOff?: (folder: string) => unknown;
	/** StudyFlow, for the dates and work found; default is the real bridge. */
	studyflow?: StudyflowSide | undefined;
}

// ─── Ranking: code decides ────────────────────────────────────────────────

const STRUCTURE = /\b(modules?|moduler|assignments?|uppgifter|syllabus|kurs-?pm|course pm|schedule|schema|planning|planering|kursplanering)\b/i;
const USEFUL = /\b(files?|filer|exams?|tentor|tentamen|examination|labs?|laborationer?|lectures?|föreläsningar|course plan|kursplan)\b/i;
const NOISE = /\b(discussions?|diskussioner|people|personer|chat|conferences?|collaborations?|inbox|account|settings|help|logout|log out|profile|dashboard)\b/i;
const LOW = /\b(announcements?|nyheter|calendar|kalender|grades?|betyg|home|hem)\b/i;

/** Higher is sooner; null is noise that is never opened. */
export function rankLink(name: string): number | null {
	if (NOISE.test(name)) return null;
	if (STRUCTURE.test(name)) return 100;
	if (USEFUL.test(name)) return 90;
	if (LOW.test(name)) return 10;
	return 40;
}
export const keyOf = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Adds the links worth opening, skipping noise, names already seen and duplicates; best first, ties in order found. */
export function addPending(pending: readonly Pending[], links: readonly MapLink[], seen: ReadonlySet<string>): Pending[] {
	const out = [...pending];
	const have = new Set([...seen, ...out.map((p) => keyOf(p.name))]);
	for (const l of links) {
		const k = keyOf(l.name);
		const rank = rankLink(l.name);
		if (!k || have.has(k) || rank === null) continue;
		have.add(k);
		out.push({ name: l.name.trim(), rank });
	}
	return out.map((p, i) => ({ p, i })).sort((a, b) => b.p.rank - a.p.rank || a.i - b.i).map((x) => x.p);
}
export const nextPending = (pending: readonly Pending[]): Pending | undefined => pending[0];

// ─── The map on disk ──────────────────────────────────────────────────────

const mapFile = (folder: string) => path.join(PATHS.data, "setup", `${folder.replace(/[^\p{L}\p{N}_-]+/gu, "-")}-canvas.json`);
export function readCanvasMap(folder: string): CanvasMap | null {
	try {
		const m = JSON.parse(fs.readFileSync(mapFile(folder), "utf8")) as CanvasMap;
		return m.version === 1 ? m : null;
	} catch {
		return null;
	}
}
function writeCanvasMap(m: CanvasMap): void {
	const file = mapFile(m.folder);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	m.updatedAt = new Date().toISOString();
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(m, null, 1) + "\n");
	fs.renameSync(tmp, file);
}

export const progressOf = (m: CanvasMap) => ({ pagesRead: m.pages.length, toGo: m.pending.length, filesToDownload: m.files.length });

/** Starts (or restarts) the exploration of a folder: asks for the first page. */
export function startExplore(folder: string): CanvasMap {
	const now = new Date().toISOString();
	const m: CanvasMap = {
		version: 1, folder, status: "exploring", startedAt: now, updatedAt: now, pages: [], pending: [], seen: [], files: [], deadlines: [], hash: [],
		current: { kind: "open", text: "Next: open the course home page in Canvas and paste everything.", target: "home" },
	};
	writeCanvasMap(m);
	return m;
}

// ─── The model's part: read the page ──────────────────────────────────────

const schema = Type.Object({
	title: Type.String(),
	links: Type.Array(Type.Object({ name: Type.String({ minLength: 1 }) })),
	files: Type.Array(Type.Object({ name: Type.String({ minLength: 1 }), looksLike: Type.String() })),
	deadlines: Type.Array(Type.Object({ what: Type.String(), quote: Type.String(), date: Type.String(), kind: Type.String() })),
});
type Notes = Static<typeof schema>;
const prompt = (): string => setupPrompt("canvas-explore.md");
const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

function readPage(markdown: string, engine: PiEngine): Promise<Notes> {
	return runSubmitAgent<Notes>({
		role: "extractor",
		toolName: "submit_page_notes",
		toolDescription: "Submit the title, links, files and deadlines of the pasted page, once.",
		parameters: schema,
		fill: (i) => ({ title: i.title ?? "", links: i.links ?? [], files: i.files ?? [], deadlines: i.deadlines ?? [] }),
		systemPrompt: prompt(),
		prompt: markdown,
		engine,
		signal: undefined,
		onStep: () => {},
		neverSubmitted: "The model did not report the page.",
		maxTurns: 3,
	});
}

// ─── One turn ─────────────────────────────────────────────────────────────

/** The next instruction, by rank; the download request once the links are used up; else done. */
function decide(m: CanvasMap): void {
	const next = nextPending(m.pending);
	if (next && m.pages.length < MAX_PAGES) {
		m.current = { kind: "open", text: `Next: open "${next.name}" and paste everything.`, target: next.name };
		return;
	}
	if (m.files.length && !m.filesAsked) {
		const kinds = [...new Set(m.files.map((f) => f.looksLike))].join(" / ");
		m.current = { kind: "download", text: `Download ${m.files.map((f) => f.name).join(", ")} (they look like ${kinds}) and drop them here.` };
		return;
	}
	m.status = "done";
	m.current = { kind: "done", text: DONE_TEXT };
}

async function finish(m: CanvasMap, status: "done" | "stopped", deps: ExploreDeps): Promise<void> {
	m.status = status;
	m.current = { kind: "done", text: DONE_TEXT };
	if (m.summaryDocId) deleteDoc(m.summaryDocId);
	const lines = [
		"# Canvas map", "",
		"## Pages read", ...m.pages.map((p) => `- ${p.title}`), "",
		"## Deadlines", ...(m.deadlines.length ? m.deadlines.map((d) => `- ${d.what} (${d.page}): "${d.quote}"`) : ["- none found"]), "",
		"## Files to download", ...(m.files.length ? m.files.map((f) => `- ${f.name} (${f.looksLike}, on ${f.page})`) : ["- none"]), "",
		...(m.pending.length ? ["## Not visited", ...m.pending.map((p) => `- ${p.name}`), ""] : []),
	];
	const work: FoundWork[] = m.deadlines.map((d) => ({ what: d.what, date: d.date, kind: d.kind, quote: d.quote }));
	m.sent = work.length ? await pushWork(m.folder, work, deps.studyflow) : [];
	const doc = await addPasted({ folder: m.folder, title: "Canvas map", text: lines.join("\n") });
	m.summaryDocId = doc.id;
	writeCanvasMap(m);
	await deps.handOff?.(m.folder);
}

/** One user message: a pasted page, nothing (moves on after the download request), or stop. Returns the new map. */
export async function exploreTurn(folder: string, input: ExploreInput, deps: ExploreDeps = {}): Promise<CanvasMap> {
	const m = readCanvasMap(folder) ?? startExplore(folder);
	if (m.status !== "exploring") return m;
	if (input.stop) { await finish(m, "stopped", deps); return m; }
	let raw = (input.html ?? input.text ?? "").trim();
	// A first line that is only an address is dropped: addresses are not kept.
	const firstLine = /^(https?:\/\/\S+)[ \t]*\r?\n/.exec(raw);
	if (firstLine && input.html === undefined) raw = raw.slice(firstLine[0].length).trim();
	if (!raw) {
		if (m.current.kind === "download") m.filesAsked = true;
		decide(m);
		if ((m.status as string) === "done") await finish(m, "done", deps); else writeCanvasMap(m);
		return m;
	}
	const isHtml = input.html !== undefined || looksLikeHtml(raw);
	const markdown = (isHtml ? htmlToMarkdown(raw) : raw).slice(0, MAX_PAGE_CHARS);
	const hash = crypto.createHash("sha1").update(squash(markdown)).digest("hex");
	if (m.hash.includes(hash)) return m;
	const engine = deps.engine ?? engineForSession("explorer");
	if (!engine) throw new Error("No model is set up. Choose one in Settings → Agent → Models.");
	const notes = await readPage(markdown, engine);
	const title = (notes.title.trim() || (isHtml ? htmlTitle(raw) : undefined) || m.current.target || "Canvas page").slice(0, 120);

	const doc = await addPasted({ folder, title: `Canvas: ${title}`, text: isHtml ? raw : markdown });
	m.pages.push({ docId: doc.id, title, at: new Date().toISOString() });
	m.hash.push(hash);

	// This page is visited: its title and the instruction's target leave the queue.
	const visited = [keyOf(title), m.current.target ? keyOf(m.current.target) : ""].filter(Boolean);
	for (const k of visited) if (!m.seen.includes(k)) m.seen.push(k);
	m.pending = m.pending.filter((p) => !visited.includes(keyOf(p.name)));
	for (const l of notes.links) if (rankLink(l.name) === null && !m.seen.includes(keyOf(l.name))) m.seen.push(keyOf(l.name));
	m.pending = addPending(m.pending, notes.links, new Set(m.seen));

	const have = new Set(m.files.map((f) => keyOf(f.name)));
	for (const f of notes.files) {
		if (/^other$/i.test(f.looksLike.trim()) || have.has(keyOf(f.name))) continue;
		have.add(keyOf(f.name));
		m.files.push({ name: f.name, looksLike: f.looksLike, page: title });
	}
	// A deadline is kept only if its words are on the page.
	const page = squash(markdown);
	for (const d of notes.deadlines) {
		if (!d.quote.trim() || !page.includes(squash(d.quote))) continue;
		const date = /^\d{4}-\d{2}-\d{2}$/.test(d.date.trim()) ? d.date.trim() : "";
		if (!m.deadlines.some((x) => x.quote === d.quote && x.what === d.what)) m.deadlines.push({ what: d.what, quote: d.quote, page: title, date, kind: /exam|tenta|omtenta|salsskrivning/i.test(`${d.kind} ${d.what}`) ? "exam" : "deadline" });
	}

	decide(m);
	if ((m.status as string) === "done") await finish(m, "done", deps); else writeCanvasMap(m);
	return m;
}
