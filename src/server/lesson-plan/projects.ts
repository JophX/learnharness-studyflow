/**
 * The learner's own projects, as planner evidence (12 Nov core audit, finding 2: "what is payoff matrix, i am training a bot to
 * play zero hour" got a generic table, while the topic is item 4.1a of their own War Room tracker, and the memory note says
 * "read it there and quote file and line"). Read only: nothing here writes to a project, runs it, or follows a link out of it.
 *
 * Where the app learns of a project, explicitly and in one place:
 *   - data/learner/projects.json: [{ "name", "path", "about"? }], the explicit list (the learner's or the tutor's);
 *   - any absolute folder path named in what the app remembers of them (their notes, remembered facts and memory card, read through
 *     the learner model),
 *     widened to the repository that holds it (the nearest folder with .git), with the note's words as what it is about.
 * Then the topic's words are looked up in each project's tracked text files (git ls-files, else a bounded walk), and the
 * files that carry the topic are listed with their matching lines, so the planner reads THEIR file and line, not a guess.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import { remembered } from "../learner-model.ts";

export interface ProjectSource { name: string; root: string; about: string }
export interface ProjectHitFile { path: string; score: number; lines: { n: number; text: string }[] }
export interface ProjectHit extends ProjectSource { touched: boolean; files: ProjectHitFile[]; scanned: number }

const STOP = new Set(("a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours "
	+ "want wanted wants like really kind sort thing things something stuff course courses learn learning study studying understand understanding know make create deep deeper dive topic topics about please help explain tell lets let get got going go im ive dont doesnt cant u ur pls actually just maybe also new one two way ways use using used").split(" "));
const TEXT_EXT = new Set(["md", "txt", "py", "ts", "tsx", "js", "mjs", "json", "yaml", "yml", "toml", "cfg", "ini", "cpp", "cc", "c", "h", "hpp", "cs", "java", "rs", "go", "lua", "ps1", "sh", "bat", "tex", "rst", "ipynb", "glsl", "csv"]);
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|build|dist|out|__pycache__|\.venv|venv|env|checkpoints?|runs|logs?|data|third_party|vendor|\.next|cache)([\\/]|$)/i;
const MAX_FILES = 4000;
const MAX_FILE_BYTES = 300 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_MS = 2500;
const TOP_FILES = 12;
const LINES_PER_FILE = 2;
const PATH_RE = /\b[A-Za-z]:[\\/][^\s"'`<>|*?,;()[\]]*/g;
/** A path as written in a sentence, without the full stop or colon after it. */
const tidyPath = (p: string) => p.replace(/[.:]+$/, "");

const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);
const tokens = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter(Boolean);

/** The words and two-word phrases of a topic that can name something in a file: no filler, no short words. */
export function topicTerms(text: string): { words: string[]; phrases: string[] } {
	const all = tokens(text);
	const keep = (w: string) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w);
	const words = [...new Set(all.filter(keep))];
	const phrases = new Set<string>();
	for (let i = 0; i + 1 < all.length; i++) {
		const a = all[i]!, b = all[i + 1]!;
		if (STOP.has(a) || STOP.has(b) || a.length < 3 || b.length < 3) continue;
		if (!keep(a) && !keep(b)) continue;
		phrases.add(`${a} ${b}`);
	}
	return { words, phrases: [...phrases] };
}

/** The repository a path belongs to: the nearest folder (the path itself or up to four above) that holds .git; else the folder. */
export function projectRoot(p: string): string | undefined {
	let dir = path.resolve(p.replace(/[\\/]+$/, ""));
	try { if (fs.statSync(dir).isFile()) dir = path.dirname(dir); } catch { return undefined; }
	let at = dir;
	for (let i = 0; i < 5; i++) {
		if (fs.existsSync(path.join(at, ".git"))) return at;
		const up = path.dirname(at);
		if (up === at) break;
		at = up;
	}
	return dir;
}

const readText = (file: string) => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };

/** Every project the app knows of for this learner, deduplicated by root. Never throws. */
export function projectSources(dataDir: string = PATHS.data): ProjectSource[] {
	const out = new Map<string, ProjectSource>();
	const add = (p: string, about: string, name?: string) => {
		const root = projectRoot(tidyPath(p));
		if (!root || root === path.parse(root).root || SKIP_DIR.test(root)) return;
		const key = root.toLowerCase();
		const had = out.get(key);
		if (had) { if (about && !had.about.includes(about)) had.about = clip(`${had.about} ${about}`.trim(), 600); return; }
		out.set(key, { name: name?.trim() || path.basename(root), root, about: clip(about.replace(/\s+/g, " ").trim(), 600) });
	};
	try {
		const raw = JSON.parse(readText(path.join(dataDir, "learner", "projects.json")) || "[]") as unknown;
		for (const e of Array.isArray(raw) ? raw : []) {
			const o = e as { name?: unknown; path?: unknown; about?: unknown };
			if (typeof o?.path === "string" && path.isAbsolute(o.path)) add(o.path, typeof o.about === "string" ? o.about : "", typeof o.name === "string" ? o.name : undefined);
		}
	} catch { /* an unreadable list is no list */ }
	// What they told the app, in their words, through the learner model: notes, remembered facts, the memory card.
	const mem = remembered(dataDir);
	for (const n of mem.notes) {
		const text = [n.said, n.means].filter((v) => typeof v === "string").join(" ");
		for (const m of text.match(PATH_RE) ?? []) add(m, [n.said, n.means, n.concepts.join(", ")].filter((v) => typeof v === "string" && v).join(" | "));
	}
	for (const f of mem.facts) for (const m of f.text.match(PATH_RE) ?? []) add(m, "");
	for (const line of mem.card) for (const m of line.match(PATH_RE) ?? []) add(m, "");
	return [...out.values()];
}

/** A project's text files, relative to its root: the tracked ones (git ls-files), else a bounded walk. */
function projectFiles(root: string): string[] {
	const isText = (f: string) => TEXT_EXT.has(f.split(".").pop()?.toLowerCase() ?? "") && !SKIP_DIR.test(path.dirname(f));
	try {
		const out = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", timeout: 4000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
		const files = out.split("\0").filter(Boolean).filter(isText);
		if (files.length) return files.slice(0, MAX_FILES);
	} catch { /* not a repository, or no git: walk */ }
	const found: string[] = [];
	const walk = (dir: string, depth: number) => {
		if (depth > 5 || found.length >= MAX_FILES) return;
		let names: fs.Dirent[];
		try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const d of names) {
			if (found.length >= MAX_FILES) return;
			const abs = path.join(dir, d.name);
			const rel = path.relative(root, abs);
			if (d.isDirectory()) { if (!SKIP_DIR.test(`${rel}${path.sep}`) && !d.name.startsWith(".")) walk(abs, depth + 1); }
			else if (d.isFile() && isText(rel)) found.push(rel);
		}
	};
	walk(root, 0);
	return found;
}

/**
 * Looks the topic up in every project: the files that carry its phrases or its rarer words (in their text or their path),
 * best first, with the lines that match. A project the topic names (its about-words share a phrase with the topic) counts as
 * touched even when no file matches. Bounded in files, bytes and time. Never throws.
 */
export function projectHits(sources: readonly ProjectSource[], topicText: string, opts: { maxMs?: number } = {}): ProjectHit[] {
	const { words, phrases } = topicTerms(topicText);
	const started = Date.now();
	const maxMs = opts.maxMs ?? MAX_MS;
	return sources.map((src): ProjectHit => {
		const aboutTerms = topicTerms(`${src.name} ${src.about}`);
		const named = phrases.some((p) => aboutTerms.phrases.includes(p)) || words.some((w) => w === src.name.toLowerCase());
		if (!words.length) return { ...src, touched: named, files: [], scanned: 0 };
		const files = projectFiles(src.root);
		const texts: { rel: string; low: string; raw: string }[] = [];
		const seen = new Set<string>();
		let bytes = 0;
		for (const rel of files) {
			if (Date.now() - started > maxMs || bytes > MAX_TOTAL_BYTES) break;
			const abs = path.join(src.root, rel);
			let size = 0;
			try { size = fs.statSync(abs).size; } catch { continue; }
			if (size > MAX_FILE_BYTES) continue;
			const raw = readText(abs);
			bytes += raw.length;
			// A copy of a file met before (a mirrored folder, a vendored copy) adds nothing: the first one stands for it.
			const sig = `${raw.length}:${raw.slice(0, 400)}`;
			if (seen.has(sig)) continue;
			seen.add(sig);
			texts.push({ rel, low: raw.toLowerCase(), raw });
		}
		// A word in a quarter of the project's files names nothing in particular there ("model", "train" in a training repo).
		const df = new Map(words.map((w) => [w, texts.filter((t) => t.low.includes(w)).length]));
		// Words that only name the project itself ("zero hour" for a Zero Hour bot) say nothing about where the topic is in it.
		const own = new Set([...aboutTerms.words, ...aboutTerms.phrases]);
		const topicPhrases = phrases.filter((p) => !own.has(p));
		const rare = words.filter((w) => !own.has(w) && (df.get(w) ?? 0) > 0 && (df.get(w) ?? 0) <= Math.max(2, texts.length * 0.25));
		const scored: ProjectHitFile[] = [];
		for (const t of texts) {
			const relLow = t.rel.toLowerCase().replace(/[_\-./\\]+/g, " ");
			const phraseIn = topicPhrases.filter((p) => t.low.includes(p) || relLow.includes(p)).length;
			const pathWords = rare.filter((w) => relLow.includes(w)).length;
			const wordIn = rare.filter((w) => t.low.includes(w)).length;
			const score = phraseIn * 5 + pathWords * 3 + wordIn;
			if (score < 5) continue;
			const lines: { n: number; text: string }[] = [];
			const all = t.raw.split(/\r?\n/);
			const hit = (l: string, set: readonly string[]) => set.some((p) => l.toLowerCase().includes(p));
			for (const set of [topicPhrases, rare]) {
				for (let i = 0; i < all.length && lines.length < LINES_PER_FILE; i++) if (hit(all[i]!, set) && !lines.some((x) => x.n === i + 1)) lines.push({ n: i + 1, text: clip(all[i]!.trim(), 200) });
			}
			scored.push({ path: path.join(src.root, t.rel), score, lines });
		}
		scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
		const top = scored.slice(0, TOP_FILES);
		return { ...src, touched: named || top.length > 0, files: top, scanned: texts.length };
	});
}

/** projects.md for the evidence folder, and the paths a plan may then cite (V9). */
export function projectsEvidence(topicText: string, sources: readonly ProjectSource[] = projectSources()): { md: string; paths: string[]; touched: string[]; key: string[] } {
	if (!sources.length) return { md: "# Their own projects\nThe app knows of no project of theirs on this machine.", paths: [], touched: [], key: [] };
	const hits = projectHits(sources, topicText);
	const touched = hits.filter((h) => h.touched);
	const md = [
		"# Their own projects (read only: never write, never run them)",
		"Read the files listed under a project with `read` (the line numbers are where the topic is) and `grep` the project's root for more. When the topic touches a project, the lesson is built on it: their file and line, their numbers, their names, never a generic example.",
		"",
		...hits.flatMap((h) => [
			`## ${h.name}: ${h.root}`,
			...(h.about ? [`What it is (from what they told the app): ${h.about}`] : []),
			h.touched
				? (h.files.length ? `The topic is in these files (${h.scanned} text files looked at):` : "The topic names this project, but no file of it carries the topic's words: grep it for the idea under other names.")
				: `This topic does not seem to touch it (${h.scanned} text files looked at). Grep it if you think it does.`,
			...h.files.flatMap((f) => [`- ${f.path}`, ...f.lines.map((l) => `  - line ${l.n}: ${l.text}`)]),
			"",
		]),
	].join("\n");
	return {
		md,
		paths: [...new Set([...hits.map((h) => h.root), ...touched.flatMap((h) => h.files.map((f) => f.path))])],
		touched: touched.map((h) => h.name),
		key: touched.flatMap((h) => h.files.map((f) => f.path)).sort(),
	};
}
