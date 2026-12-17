/**
 * Concepts: what connects everything. A folder is where the learner comes back
 * to; a concept can belong to many folders at once. The index is derived fresh
 * from what is already recorded (course plans, session tags, notes, the
 * documents in the library, review grades), so it can never drift from them.
 * Only links written by someone have a file of their own:
 *   mind/links.jsonl   one connection between two concepts, per line:
 *                      { a, b, how, type?, source?, at }
 * Links found in the documents' text (store/library.ts) are derived, never stored.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import { keysOf } from "../core/study-text.ts";
import { prerequisiteCycle } from "../core/concept-cycles.ts";
import { roleFor, type ConceptDocRef, type ConceptLinkSource, type LinkEvidence, type ConceptLinkType, type ConceptLinkView, type ConceptSummary } from "../core/contracts.ts";
import { allSkills } from "../core/contracts/course-plan.ts";
import { shownCourseName } from "../core/course-name.ts";
import { levelTag } from "../core/learner-model.ts";
import { getPlan, listFolders } from "./folders.ts";
import { loadCuration } from "./concept-curation.ts";
import { setOwn } from "../core/own.ts";
import { joinUnits, unitNames } from "./learner.ts";
import { docSections, libraryConcepts, listDocs } from "./library.ts";
import { allReviews } from "./review.ts";
import { statMemo } from "./stat-memo.ts";

const NOTES = () => path.join(PATHS.data, "mind", "notes.jsonl");
const LINKS = () => path.join(PATHS.data, "mind", "links.jsonl");

export interface ConceptSession {
	id: string;
	title: string;
	folder?: string;
	concepts?: string[];
	atLesson?: string;
	planner?: boolean;
}

/** One plain name per idea: lowercase, no leading article. */
export function conceptName(raw: string): string {
	return raw.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").replace(/^(the|a|an) /, "");
}

/**
 * The exam weight each concept of a course carries, from its plan: the heaviest skill that names it. Undefined when the
 * plan's skills do not differ in weight (no exam blueprint behind them), so nothing is ranked by a made-up number.
 */
export function conceptWeights(folder: string): Map<string, number> | undefined {
	const plan = getPlan(folder);
	const skills = plan ? allSkills(plan) : [];
	if (new Set(skills.map((s) => s.examWeight)).size < 2) return undefined;
	const out = new Map<string, number>();
	for (const s of skills) for (const raw of s.concepts) { const n = conceptName(raw); out.set(n, Math.max(out.get(n) ?? 0, s.examWeight)); }
	return out;
}

export function conceptList(raw: string | readonly string[]): string[] {
	const parts = typeof raw === "string" ? raw.split(",") : raw;
	return [...new Set(parts.map(conceptName).filter(Boolean))];
}

/**
 * The ONE resolver for a concept name that comes from the model or a plan (mind_note, probe credits, lesson reports,
 * anything that writes an @concept unit): the library concept's canonical name when the name is its name, one of its
 * aliases (acronyms such as "TLB") or an inflection of either ("caches" is "cache"); else the name the meaning match
 * settled on (settleNames in server/name-settle.ts, remembered in mind/resolved-names.json); else the plain name, which
 * stays a free concept (outside requirements like "c++" enter the graph that way) in the same form every time.
 * Never by shared words alone (gap 12 of docs/design/one-learner-model.md, live 12 Nov: "scaling matrix" and "translation
 * matrix" were merged onto "matrix", CG's "materials" onto MATRIS's "material (matris)"):
 *   - a name that only ends in a concept's words is a kind of it, a concept of its own ("scaling matrix" is not "matrix");
 *     the head match (headMatch) only proposes, and the meaning match decides;
 *   - a course's own copy of a split name ("material (matris)") is reached only by its exact name or, inside that course,
 *     by the bare name: never from another course, never by its words.
 */
export function conceptResolver(folder?: string): (raw: string) => string {
	const lib = libraryConcepts();
	const key = `${folder ?? ""}`;
	if (resolverMemo?.lib === lib && resolverMemo.by.has(key)) return resolverMemo.by.get(key)!;
	const docFolder = new Map(listDocs().map((d) => [d.id, d.folder]));
	const concepts = lib.concepts.map((c) => ({ name: c.name, keys: c.keys, aliases: c.aliases, folders: [...new Set(c.occurrences.map((o) => docFolder.get(o.doc)).filter((f): f is string => !!f))] }));
	const base = resolverFor(concepts, { ...(folder ? { folder } : {}), decided: decidedName });
	if (resolverMemo?.lib !== lib) resolverMemo = { lib, by: new Map() };
	resolverMemo.by.set(key, base);
	return base;
}
let resolverMemo: { lib: unknown; by: Map<string, (raw: string) => string> } | undefined;

const RESOLVED = () => path.join(PATHS.data, "mind", "resolved-names.json");
interface ResolvedFile { names: Record<string, string> }
let resolvedMemo: { mtime: number; file: ResolvedFile } | undefined;
function readResolved(): ResolvedFile {
	try {
		const m = fs.statSync(RESOLVED()).mtimeMs;
		if (resolvedMemo?.mtime !== m) resolvedMemo = { mtime: m, file: JSON.parse(fs.readFileSync(RESOLVED(), "utf8")) as ResolvedFile };
		return resolvedMemo.file;
	} catch {
		return { names: {} };
	}
}
/** The name the meaning match settled on for this free name (itself when it settled on "stays free"); undefined when never asked. */
export function decidedName(name: string): string | undefined {
	const n = readResolved().names;
	return Object.hasOwn(n, name) ? n[name] : undefined;
}
/** Remembers settled names (name -> concept name, or itself for a free concept), once each. */
export function saveDecided(entries: Record<string, string>): void {
	const file = readResolved();
	const names = { ...file.names, ...entries };
	fs.mkdirSync(path.dirname(RESOLVED()), { recursive: true });
	fs.writeFileSync(`${RESOLVED()}.tmp`, JSON.stringify({ names }, null, 1));
	fs.renameSync(`${RESOLVED()}.tmp`, RESOLVED());
	resolvedMemo = undefined;
	resolverMemo = undefined;
}

/**
 * The meaning match needs an embedding call, which the store layer does not own: the server registers it
 * (server/name-settle.ts) and a writer of free names calls settleLater() after writing. Nothing waits, nothing throws;
 * with no settler registered (tests, a headless script) free names simply stay free until someone settles them.
 */
let settler: ((names: readonly string[], folder?: string) => Promise<unknown>) | undefined;
export function registerNameSettler(fn: typeof settler): void { settler = fn; }
export function settleLater(names: readonly string[], folder?: string): void {
	if (!settler || process.env.NODE_ENV === "test") return;
	void settler(names, folder).catch(() => { /* offline or no key: tried again with the next note */ });
}

/**
 * Concept units whose name the resolver now maps to another concept ("loop tiling" -> "tiling", an alias a merge made) are
 * joined onto it in skills.json (a fold of the ledger, which is never rewritten). Looked at once per resolver, so a read
 * path may call it every time. Returns the units moved.
 */
let joinedFor: unknown;
export function joinFreeUnits(): number {
	const resolve = conceptResolver();
	if (joinedFor === resolve) return 0;
	const to: Record<string, string> = {};
	for (const name of unitNames("@concept")) { const r = resolve(name); if (r !== name) to[name] = r; }
	joinedFor = resolve;
	return joinUnits("@concept", to);
}

export interface ResolvableConcept { name: string; keys?: readonly string[]; aliases?: readonly string[]; folders?: readonly string[] }

// The singular folds "caches" to "cach" but leaves "cache": dropping a final e on every word makes them meet.
const foldWord = (w: string) => (w.length > 4 ? w.replace(/e$/, "") : w);
const wordKeys = (w: string) => keysOf(w, "en").map((k) => foldWord(k));

/**
 * The concept a free name is a kind of: the concept's words are a full-token run at the END of the name (its head:
 * "loop tiling" -> "tiling", "set associative cache" -> "associative cache"). The longest run wins; two different
 * concepts of the same length make it ambiguous (none). With a folder, only that course's concepts count. A proposal only:
 * the resolver never merges on it ("scaling matrix" is a concept of its own, not "matrix"); the meaning match decides.
 */
export function headMatch(raw: string, concepts: readonly ResolvableConcept[], folder?: string): string | undefined {
	// "struct of arrays" is headed by "struct": the head is the last word before a preposition or conjunction.
	const all = conceptName(raw).split(" ").filter(Boolean);
	const cut = all.findIndex((w, i) => i > 0 && /^(of|for|in|on|with|by|to|and|or|vs|per|from|as|at)$/.test(w));
	const words = cut > 0 ? all.slice(0, cut) : all;
	if (words.length < 2) return undefined;
	const wk = words.map((w) => new Set(wordKeys(w)));
	let best: { len: number; names: Set<string> } | undefined;
	for (const c of concepts) {
		if (folder && !(c.folders ?? []).includes(folder)) continue;
		for (const phrase of [c.name, ...(c.aliases ?? [])]) {
			const cw = conceptName(phrase).split(" ").filter(Boolean);
			if (!cw.length || cw.length >= words.length) continue;
			const off = words.length - cw.length;
			if (!cw.every((w, i) => wordKeys(w).some((k) => wk[off + i]!.has(k)))) continue;
			if (!best || cw.length > best.len) best = { len: cw.length, names: new Set([c.name]) };
			else if (cw.length === best.len) best.names.add(c.name);
		}
	}
	return best && best.names.size === 1 ? [...best.names][0] : undefined;
}

/** A name that is a kind of the concept: the concept's words end it, with words before them ("scaling matrix" of "matrix"). A
 *  concept of its own, never merged onto the concept it ends in (by the resolver or the meaning match). */
export function isKindOf(name: string, concept: string): boolean {
	const nw = conceptName(name).split(" ").filter(Boolean);
	const cw = conceptName(concept).split(" ").filter(Boolean);
	if (!cw.length || cw.length >= nw.length) return false;
	const off = nw.length - cw.length;
	return cw.every((w, i) => wordKeys(w).some((k) => wordKeys(nw[off + i]!).includes(k)));
}

/** The resolver over a given set of concepts (conceptResolver over the library's; a pure function for tests). */
export function resolverFor(concepts: readonly ResolvableConcept[], opts: { folder?: string; decided?: (name: string) => string | undefined } = {}): (raw: string) => string {
	const byKey = new Map<string, string>();
	const fold = (k: string) => k.split(" ").map(foldWord).join(" ");
	const put = (phrase: string, name: string) => {
		for (const k of keysOf(conceptName(phrase), "en").map(fold)) if (k && !byKey.has(k)) byKey.set(k, name);
	};
	// A course's own copy of a split name: reached by its exact name, or by the bare name inside that course (`local`), never by its words.
	const splitCopy = (c: ResolvableConcept) => (c.folders ?? []).length === 1 && c.name.endsWith(` (${c.folders![0]})`);
	// Names and their keys win over aliases; the first concept to claim an alias keeps it.
	for (const c of concepts) { if (splitCopy(c)) continue; for (const k of (c.keys ?? []).map(fold)) if (!byKey.has(k)) byKey.set(k, c.name); put(c.name, c.name); }
	for (const c of concepts) if (!splitCopy(c)) for (const a of c.aliases ?? []) put(a, c.name);
	const names = new Set(concepts.map((c) => c.name));
	// A course-split copy ("vector (cg)"): inside its course the bare name (and its word forms) means the copy.
	const local = new Map<string, string>();
	if (opts.folder) {
		for (const c of concepts) {
			const suffix = ` (${opts.folder})`;
			if ((c.folders ?? []).length !== 1 || c.folders![0] !== opts.folder || !c.name.endsWith(suffix)) continue;
			const base = c.name.slice(0, -suffix.length);
			for (const k of [base, ...keysOf(base, "en")].map(fold)) if (k && !local.has(k)) local.set(k, c.name);
		}
	}
	return (raw) => {
		const name = conceptName(raw);
		if (names.has(name)) return name;
		for (const k of [name, ...keysOf(name, "en")].map(fold)) { const hit = local.get(k); if (hit) return hit; }
		for (const k of keysOf(name, "en").map(fold)) {
			const hit = byKey.get(k);
			if (hit) return hit;
		}
		const settled = opts.decided?.(name);
		// An old decision that put a kind of a concept onto it is read as never made ("scaling matrix" stays its own).
		if (settled && names.has(settled) && !isKindOf(name, settled) && (!opts.folder || (concepts.find((c) => c.name === settled)?.folders ?? [opts.folder]).includes(opts.folder))) return settled;
		return name;
	};
}

export type Held = "solid" | "shaky";

/**
 * A note's verdict per concept. New notes carry `solid` and `shaky` lists; an old note carries one `held` for all its
 * concepts. A concept named shaky is never solid, whatever else the note says.
 */
export function noteVerdicts(n: { concepts?: string | readonly string[]; held?: Held; solid?: string | readonly string[]; shaky?: string | readonly string[] }): Map<string, Held | undefined> {
	const out = new Map<string, Held | undefined>();
	const shaky = new Set(conceptList(n.shaky ?? []));
	const solid = new Set(conceptList(n.solid ?? []).filter((x) => !shaky.has(x)));
	const split = shaky.size > 0 || solid.size > 0;
	for (const name of conceptList(n.concepts ?? [])) out.set(name, shaky.has(name) ? "shaky" : solid.has(name) ? "solid" : split ? undefined : n.held);
	for (const name of shaky) out.set(name, "shaky");
	for (const name of solid) out.set(name, "solid");
	return out;
}

function readLines<T>(file: string): T[] {
	if (!fs.existsSync(file)) return [];
	return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
		try {
			return [JSON.parse(line) as T];
		} catch {
			return [];
		}
	});
}

export const LINK_TYPES: readonly ConceptLinkType[] = ["prerequisite", "same-as", "contrast", "application", "part-of", "related"];

export interface StoredLink {
	a: string;
	b: string;
	how: string;
	type?: ConceptLinkType;
	source?: ConceptLinkSource;
	/** "suggested": a model proposed it across courses; the learner's own answers confirm or drop it. */
	evidence?: LinkEvidence;
	at?: string;
	removed?: boolean;
}

/**
 * Record a link. For prerequisite, a comes first; for application, a is used for b; for part-of, a is part of b.
 * A prerequisite that closes a loop with the ones already written (b already needs a, directly or further back) is still
 * stored, but reported: it returns the loop (from b to a) and logs it, so a cycle is never made silently.
 */
export function addLink(a: string, b: string, how: string, type?: ConceptLinkType, source: ConceptLinkSource = "teacher", evidence?: LinkEvidence): string[] | null {
	fs.mkdirSync(path.dirname(LINKS()), { recursive: true });
	const cycle = type === "prerequisite" ? prerequisiteCycle(storedLinks().filter((l) => l.type === "prerequisite" && !l.removed), conceptName(a), conceptName(b)) : null;
	if (cycle) console.warn(`[concepts] prerequisite loop: ${conceptName(a)} before ${conceptName(b)} closes ${cycle.join(" -> ")} -> ${conceptName(b)}`);
	const line: StoredLink = { a: conceptName(a), b: conceptName(b), how, ...(type && LINK_TYPES.includes(type) ? { type } : {}), source, ...(evidence ? { evidence } : {}), at: new Date().toISOString() };
	fs.appendFileSync(LINKS(), JSON.stringify(line) + "\n");
	emit("chats-changed", {});
	return cycle;
}

/** Hide a link (written or found in the text): appended, so the history stays. */
export function removeLink(a: string, b: string, type?: ConceptLinkType): void {
	fs.mkdirSync(path.dirname(LINKS()), { recursive: true });
	fs.appendFileSync(LINKS(), JSON.stringify({ a: conceptName(a), b: conceptName(b), how: "", ...(type ? { type } : {}), removed: true, at: new Date().toISOString() }) + "\n");
	emit("chats-changed", {});
}

const SYMMETRIC_TYPES = (type: ConceptLinkType | undefined) => !type || type === "same-as" || type === "contrast" || type === "related";
const pairOnly = (a: string, b: string) => [a, b].sort().join("\u0000");

/**
 * The ONE reader of mind/links.jsonl: written links, newest decision per pair and type, with tombstones applied.
 * A tombstone with a type hides that type of that pair; a tombstone without one ("remove this connection") hides every
 * older row of the pair, whatever its type or direction. A link written after a tombstone stands again. Tombstones that
 * stay in the result (`removed: true`) are there for the text's own links, which the log does not hold.
 */
export function storedLinks(): StoredLink[] {
	return [...statMemo(LINKS(), foldStoredLinks)]; // parsed once per change of the file (conceptIndex asks on every request)
}

function foldStoredLinks(): StoredLink[] {
	const latest = new Map<string, StoredLink>();
	for (const l of readLines<StoredLink>(LINKS())) {
		if (!l || typeof l.a !== "string" || typeof l.b !== "string") continue;
		const pair = pairOnly(l.a, l.b);
		const key = `${SYMMETRIC_TYPES(l.type) ? pair : `${l.a}\u0000${l.b}`}\u0000${l.type ?? ""}`;
		if (l.removed && !l.type) {
			for (const [k, v] of [...latest]) if (pairOnly(v.a, v.b) === pair) latest.delete(k);
		} else if (!l.removed) {
			// A new link answers an older "remove this connection" for the pair.
			const k0 = `${pair}\u0000`;
			if (latest.get(k0)?.removed) latest.delete(k0);
			// ...and a typed tombstone of the same pair and type, whichever direction it was written in.
			for (const [k, v] of [...latest]) if (v.removed && v.type === l.type && pairOnly(v.a, v.b) === pair) latest.delete(k);
		}
		// Re-inserted, so the map's order is the order of the newest decisions.
		latest.delete(key);
		latest.set(key, l);
	}
	return [...latest.values()];
}

/** Does a tombstone in `written` hide this pair (and type) from the derived links too? */
export function isRemoved(written: readonly StoredLink[], a: string, b: string, type?: ConceptLinkType): boolean {
	const pair = pairOnly(a, b);
	return written.some((w) => w.removed && pairOnly(w.a, w.b) === pair && (!w.type || w.type === type));
}

/** The library's concepts with their document places, for the index and the reader. */
function libraryRefs(): { refs: Map<string, ConceptDocRef[]>; aliases: Map<string, string[]>; docFolders: Map<string, string[]>; byKey: Map<string, string>; textLinks: ReturnType<typeof libraryConcepts>["links"] } {
	const lib = libraryConcepts();
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const titles = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	const sectionTitle = new Map<string, { title: string; page?: number }>();
	const refs = new Map<string, ConceptDocRef[]>();
	const aliases = new Map<string, string[]>();
	const docFolders = new Map<string, string[]>();
	const byKey = new Map<string, string>();
	for (const c of lib.concepts) {
		for (const k of c.keys) if (!byKey.has(k)) byKey.set(k, c.name);
		const list: ConceptDocRef[] = [];
		for (const o of c.occurrences) {
			const d = docs.get(o.doc);
			if (!d) continue;
			const key = `${o.doc}#${o.section}`;
			if (!sectionTitle.has(key)) for (const s of docSections(o.doc)) sectionTitle.set(`${o.doc}#${s.id}`, { title: s.title, ...(s.page ? { page: s.page } : {}) });
			const st = sectionTitle.get(key);
			list.push({ doc: o.doc, docTitle: d.title, folder: d.folder, folderTitle: titles.get(d.folder) ?? d.folder, section: o.section, sectionTitle: st?.title ?? "", ...(st?.page ? { page: st.page } : {}), snippet: o.snippet, count: o.count, defines: o.defines });
		}
		// Definitions first, then where it is talked about most.
		list.sort((x, y) => Number(y.defines) - Number(x.defines) || y.count - x.count);
		refs.set(c.name, list);
		if (c.aliases.length) aliases.set(c.name, c.aliases);
		// A concept belongs to the courses where it is a real term of a document, not to every page that mentions it.
		docFolders.set(c.name, [...new Set(c.docs.map((d) => docs.get(d.doc)?.folder).filter((f): f is string => Boolean(f)))]);
	}
	return { refs, aliases, docFolders, byKey, textLinks: lib.links };
}

/** Size and mtime of every file the index is built from, plus the sessions it is given. A change anywhere changes the key. */
export function indexInputsKey(sessions: readonly ConceptSession[]): string {
	const parts: string[] = [JSON.stringify(sessions.map((s) => [s.id, s.title, s.folder, s.concepts, s.atLesson, s.planner]))];
	const walk = (p: string, depth: number) => {
		let entries: fs.Dirent[];
		try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			const f = path.join(p, e.name);
			if (e.isDirectory()) { if (depth < 3) walk(f, depth + 1); continue; }
			try { const st = fs.statSync(f); parts.push(`${f}:${st.size}:${st.mtimeMs}`); } catch { /* gone */ }
		}
	};
	for (const d of ["mind", "review", "learner", "courses", "study", "studyflow", "summaries", "chats"]) walk(path.join(PATHS.data, d), 0);
	for (const f of ["library/index.json"]) try { const st = fs.statSync(path.join(PATHS.data, f)); parts.push(`${f}:${st.size}:${st.mtimeMs}`); } catch { /* none */ }
	return parts.join("\n");
}
type IndexMemo = { key: string; at: number; value: Map<string, ConceptSummary> } | null;
/** On globalThis, shared by the prewarm bundle and every route bundle. */
const memo = ((globalThis as { __lhIndexMemo?: { m: IndexMemo | null; refreshing?: boolean } }).__lhIndexMemo ??= { m: null });
/** Longest a built index is reused: review and unit states depend on the clock. */
const INDEX_MAX_AGE_MS = 30_000;

/**
 * The concept catalog, built once per set of inputs: every idea and where it lives (lessons, sessions, documents, notes, links, its
 * review card). Its `state` only says whether anything started ("planned" or "learning"); every reader goes through the learner
 * model's conceptIndex (server/learner-model.ts), which adds what the learner holds. Callers must not mutate the result.
 */
export function conceptCatalog(sessions: readonly ConceptSession[]): Map<string, ConceptSummary> {
	const key = indexInputsKey(sessions), now = Date.now();
	if (memo.m && memo.m.key === key) {
		if (now - memo.m.at < INDEX_MAX_AGE_MS) return memo.m.value;
		// Same inputs, only old: answer from the last build now and refresh it after the response, so a page visit never waits the 0.6 s rebuild.
		if (!memo.refreshing && process.env.NODE_ENV !== "test") {
			memo.refreshing = true;
			const stale = memo.m;
			setTimeout(() => {
				try { if (memo.m === stale) memo.m = { key, at: Date.now(), value: buildConceptIndex(sessions) }; } finally { memo.refreshing = false; }
			}, 50).unref?.();
			return stale.value;
		}
		if (memo.refreshing) return memo.m.value;
	}
	const value = buildConceptIndex(sessions);
	memo.m = { key, at: now, value };
	return value;
}

function buildConceptIndex(sessions: readonly ConceptSession[]): Map<string, ConceptSummary> {
	const index = new Map<string, ConceptSummary>();
	// A name a teacher or a plan wrote ("eigenvalues") joins the library's concept with the same key ("eigenvalue").
	const lib = libraryRefs();
	joinFreeUnits();
	const canon = conceptResolver();
	// A course's lessons and sessions resolve their names in that course: its own copy of a split name, never another course's.
	const canonIn = (folder: string | undefined) => (folder ? conceptResolver(folder) : canon);
	const folderSet = new Map<string, Set<string>>();
	const entry = (name: string): ConceptSummary => {
		let c = index.get(name);
		if (!c) {
			c = { name, state: "planned", lessons: [], sessions: [], notes: [], links: [] };
			index.set(name, c);
		}
		return c;
	};
	const inFolder = (name: string, folder: string | undefined) => {
		if (!folder) return;
		const set = folderSet.get(name) ?? new Set<string>();
		set.add(folder);
		folderSet.set(name, set);
	};
	const folders = listFolders();
	for (const f of folders) {
		const canonHere = canonIn(f.slug);
		for (const l of f.lessons) {
			for (const raw of l.concepts) {
				const name = canonHere(raw);
				const c = entry(name);
				c.lessons.push({ folder: f.slug, folderTitle: shownCourseName(f), id: l.id, title: l.title, status: l.status, ...(l.chatId ? { chatId: l.chatId } : {}) });
				inFolder(name, f.slug);
				if (l.status !== "todo" && c.state === "planned") c.state = "learning";
			}
		}
	}
	const titleOf = new Map(folders.map((f) => [f.slug, shownCourseName(f)]));
	// A course-design session only names what will be taught; nothing has been learned yet.
	for (const s of sessions.filter((session) => !session.planner)) {
		for (const name of conceptList(s.concepts ?? []).map(canonIn(s.folder))) {
			const c = entry(name);
			c.sessions.push({ id: s.id, title: s.title, ...(s.folder ? { folder: s.folder, folderTitle: titleOf.get(s.folder) ?? s.folder } : {}), ...(s.atLesson ? { atLesson: s.atLesson } : {}) });
			inFolder(name, s.folder);
			if (c.state === "planned") c.state = "learning";
		}
	}
	// The library: every concept found in the learner's documents.
	for (const [name, refs] of lib.refs) {
		const c = entry(name);
		c.docs = refs;
		const aliases = lib.aliases.get(name);
		if (aliases) c.aliases = aliases;
		for (const f of lib.docFolders.get(name) ?? []) inFolder(name, f);
	}
	// The learner's notes (their words, in sessions) and review cards: where the idea came up. How well it is known is the learner
	// model's (server/learner-model.ts conceptIndex): a note's verdict, a self-graded card or a unit's p never sets a state here.
	for (const n of readLines<{ kind: string; said: string; means?: string; concepts?: string | string[]; topic?: string; held?: Held; solid?: string | string[]; shaky?: string | string[]; at?: string }>(NOTES())) {
		for (const [raw, held] of noteVerdicts(n)) {
			const name = canon(raw);
			const c = entry(name);
			c.notes.push({ kind: n.kind, said: n.said, ...(n.topic ? { topic: n.topic } : {}), ...(held ? { held } : {}) });
			if (c.state === "planned") c.state = "learning";
			if (n.at && (!c.lastSeen || c.lastSeen < n.at)) c.lastSeen = n.at;
		}
	}
	for (const [name, r] of allReviews()) {
		const c = entry(name);
		c.review = r;
		if (c.state === "planned") c.state = "learning";
		const at = r.lastReview;
		if (at && (!c.lastSeen || c.lastSeen < at)) c.lastSeen = at;
	}

	// Links: written ones, then the text's own, unless someone removed them.
	// Symmetric types are one link per pair; directed ones (prerequisite, application, part-of) have a direction,
	// and of two opposite directions only the newer stands (a corrected direction replaces the old one).
	const pairOf = (a: string, b: string, type: ConceptLinkType | undefined) => `${[a, b].sort().join("\u0000")}\u0000${type ?? ""}`;
	const seen = new Set<string>();
	const written = storedLinks().map((l) => ({ ...l, a: canon(l.a), b: canon(l.b) }));
	const push = (a: string, b: string, how: string, type: ConceptLinkType | undefined, source: ConceptLinkSource | undefined, strength?: number, evidence?: LinkEvidence) => {
		if (isRemoved(written, a, b, type) || seen.has(pairOf(a, b, type))) return;
		seen.add(pairOf(a, b, type));
		const view = (other: string, selfIsA: boolean): ConceptLinkView => ({
			other, how, ...(type ? { type } : {}), role: roleFor(type, selfIsA), ...(source ? { source } : {}), ...(strength !== undefined ? { strength } : {}), ...(evidence ? { evidence } : {}),
		});
		entry(a).links.push(view(b, true));
		entry(b).links.push(view(a, false));
	};
	// Newest first (storedLinks is in decision order), so the newer of two opposite directions is the one shown.
	for (const l of [...written].filter((x) => !x.removed).reverse()) push(canon(l.a), canon(l.b), l.how, l.type, l.source, undefined, l.evidence);
	for (const l of lib.textLinks) {
		// A written link of any type between the pair says more than the text's guess.
		if (l.type === "related" && written.some((w) => !w.removed && ((w.a === l.a && w.b === l.b) || (w.a === l.b && w.b === l.a)))) continue;
		push(l.a, l.b, l.how, l.type, "text", l.strength, l.evidence);
	}
	// Written links first (you, the teacher, Claude), then the text's, strongest first.
	const rank = (l: ConceptLinkView) => (l.source === "you" ? 0 : l.source === "teacher" ? 1 : l.source === "claude" ? 2 : 3);
	for (const c of index.values()) c.links.sort((x, y) => rank(x) - rank(y) || (y.strength ?? 0) - (x.strength ?? 0));
	for (const [name, set] of folderSet) {
		const c = index.get(name);
		if (c) c.folders = [...set];
	}
	// Exam weight per course: the heaviest skill of the course's plan that names the concept (only where the skills differ in weight).
	for (const f of folders) {
		const w = conceptWeights(f.slug);
		if (!w) continue;
		for (const [name, weight] of w) { const c = index.get(canon(name)); if (c) setOwn((c.weights ??= {}), f.slug, weight); }
	}
	// A name in several courses whose meaning was judged the same (the homonym pass said "same"): a bridge may stand on it.
	const cur = loadCuration();
	for (const c of index.values()) if ((c.folders?.length ?? 0) >= 2 && cur.judged.homonym.has(c.name) && !cur.homonyms.has(c.name)) c.sameMeaning = true;
	return index;
}

/** Everywhere these concepts already live, as text for a teacher, over the learner model's index (server/learner-model.ts conceptIndex). */
export function connectionsFor(names: readonly string[], here: { folder?: string; lessonId?: string }, index: ReadonlyMap<string, ConceptSummary>): string[] {
	const lines: string[] = [];
	for (const name of conceptList(names)) {
		const c = index.get(name);
		if (!c) continue;
		const places = [
			...c.lessons.filter((l) => !(l.folder === here.folder && l.id === here.lessonId)).map((l) => `lesson "${l.title}" in "${l.folderTitle}" (${l.status})`),
			...c.sessions.map((s) => `their question "${s.title}"${s.folderTitle ? ` in "${s.folderTitle}"` : ""}`),
			...(c.docs ?? []).filter((d) => d.folder !== here.folder || d.defines).slice(0, 3).map((d) => `their document "${d.docTitle}" in "${d.folderTitle}"${d.page ? ` p. ${d.page}` : ""}: "${d.snippet}"`),
		];
		const said = c.notes.slice(-3).map((n) => `they said "${n.said}"`);
		const links = c.links
			.filter((l) => l.role !== "related" || l.source !== "text")
			.slice(0, 6)
			.map((l) => `${(l.role ?? "related").replace("-", " ")} "${l.other}": ${l.how}`);
		const all = [...places, ...said, ...links];
		const known = c.known ? `${levelTag(c.known)}: ${c.known.why}` : c.state;
		if (all.length) lines.push(`- ${name} (${known}${c.review?.lapses ? `, forgotten ${c.review.lapses}x in review` : ""}): ${all.slice(0, 10).join("; ")}`);
	}
	return lines;
}

/**
 * The way to a concept: its prerequisites, transitively, in an order where
 * each comes after what it needs (a topological order over "needs" links),
 * with how well each is held. Same-as links are followed too, so a Swedish
 * course's concept can need an English one's prerequisites.
 */
export function pathTo(target: string, index: Map<string, ConceptSummary>, maxDepth = 6): ConceptSummary[] {
	const order: ConceptSummary[] = [];
	const visiting = new Set<string>();
	const done = new Set<string>();
	const visit = (name: string, depth: number) => {
		if (done.has(name) || visiting.has(name) || depth > maxDepth) return;
		const c = index.get(name);
		if (!c) return;
		visiting.add(name);
		// The same idea under another name needs the same things: "egenvärde" needs what "eigenvalue" needs.
		const twins = c.links.filter((l) => l.role === "same-as").map((l) => index.get(l.other)).filter((t): t is ConceptSummary => t !== undefined);
		// The twins stand for this step: never a prerequisite of it, and not listed again later.
		for (const t of twins) visiting.add(t.name);
		for (const src of [c, ...twins]) for (const l of src.links) if (l.role === "needs") visit(l.other, depth + 1);
		for (const t of twins) {
			visiting.delete(t.name);
			done.add(t.name);
		}
		visiting.delete(name);
		done.add(name);
		order.push(c);
	};
	visit(conceptName(target), 0);
	return order;
}
