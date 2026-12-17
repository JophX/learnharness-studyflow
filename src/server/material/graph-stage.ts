/**
 * Material lifecycle step 5, the graph half (docs/design/material-lifecycle.md: "material ideas link to the graph's concepts"):
 * the ideas in a course's material go into the knowledge graph by the same extractor, auditor and merger the learner's own notes use
 * (agent/subagents/extraction.ts importNotes). Which files go is ONE declared set of roles (core/doc-role.ts GRAPH_ROLES).
 *   - Dedupe by content: a per-course ledger keeps the hash of every file read, so a file is never read twice.
 *   - A cap per pass (GRAPH_CAP files): the model calls cost money, and the next pass picks up what is left.
 *   - Origin: course material is imported as origin "material" (source id "mat_…"), which the learner model reads as met in
 *     material, never as said by the learner. Their own work (role own_work) goes as their own text, as notes do ("said").
 * Graph nodes reach the course's skill units by their name and aliases through the learner model's own key match; nothing is
 * mapped here. Nothing here writes a learner-model row.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import { GRAPH_ROLES } from "../../core/doc-role.ts";
import type { LibraryDoc } from "../../core/contracts.ts";
import { docSections, studyDocs } from "../../store/library.ts";

/** Files read into the graph per pass. */
export const GRAPH_CAP = 8;
/** A file that failed this many times is left alone. */
const MAX_FAILS = 2;

export interface GraphImport { filePath: string; text: string; origin?: "material" }
/** Runs the extractor over one file; resolves to the nodes it merged. */
export type GraphImporter = (input: GraphImport) => Promise<{ nodes: number }>;

interface Ledger { version: 1; imported: Record<string, { doc: string; at: string; nodes: number }>; failed: Record<string, number>; error?: string }

const file = (folder: string) => path.join(PATHS.data, "library", "graph-ledger", `${folder.replace(/[^\w.-]/g, "_")}.json`);
function read(folder: string): Ledger {
	try { const l = JSON.parse(fs.readFileSync(file(folder), "utf8")) as Ledger; if (l && l.imported) return { version: 1, imported: l.imported, failed: l.failed ?? {}, ...(l.error ? { error: l.error } : {}) }; } catch { /* none yet */ }
	return { version: 1, imported: {}, failed: {} };
}
function write(folder: string, l: Ledger): void {
	const f = file(folder);
	fs.mkdirSync(path.dirname(f), { recursive: true });
	const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(l, null, 1) + "\n");
	fs.renameSync(tmp, f);
}

const textOf = (id: string) => docSections(id).map((s) => `${s.title}\n${s.text}`).join("\n\n").trim();
const hasRole = (d: LibraryDoc) => Boolean(d.role && GRAPH_ROLES.includes(d.role));

/** The documents of a course that carry ideas for the graph, one per content (a second copy of the same bytes is the same file). */
function candidates(folder: string): { doc: LibraryDoc; key: string }[] {
	const seen = new Set<string>();
	const out: { doc: LibraryDoc; key: string }[] = [];
	for (const doc of studyDocs(folder)) {
		if (!hasRole(doc)) continue;
		const key = doc.hash ?? `doc:${doc.id}`; // the real key (the bytes' hash) is known without reading the text
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ doc, key });
	}
	return out;
}

/** What the graph has taken from a course so far: ideas added, files still to read. Reads only. */
export function graphProgress(folder: string): { added: number; left: number } {
	const l = read(folder);
	let added = 0;
	for (const r of Object.values(l.imported)) added += r.nodes;
	const left = candidates(folder).filter((c) => !l.imported[c.key] && (l.failed[c.key] ?? 0) < MAX_FAILS).length;
	return { added, left };
}

/**
 * One pass: up to GRAPH_CAP files not yet read go through the importer, one after another. A failure stops the pass (a missing
 * model would only fail again) and is counted against the file; the files already read stay in the ledger.
 */
export async function graphPass(folder: string, importer: GraphImporter, o: { cap?: number; signal?: AbortSignal; onProgress?: (n: number, of: number) => void; room?: () => Promise<void> } = {}): Promise<{ read: number; nodes: number; left: number; error?: string }> {
	const l = read(folder);
	const todo = candidates(folder).filter((c) => !l.imported[c.key] && (l.failed[c.key] ?? 0) < MAX_FAILS).slice(0, o.cap ?? GRAPH_CAP);
	let read_ = 0, nodes = 0, error: string | undefined;
	for (const c of todo) {
		if (o.signal?.aborted) break;
		await o.room?.();
		o.onProgress?.(read_ + 1, todo.length);
		const text = textOf(c.doc.id);
		try {
			const n = text ? (await importer({ filePath: `${folder}/${c.doc.title} (${c.doc.id})`, text, ...(c.doc.role === "own_work" ? {} : { origin: "material" as const }) })).nodes : 0;
			l.imported[c.key] = { doc: c.doc.id, at: new Date().toISOString(), nodes: n };
			read_++; nodes += n;
			delete l.error;
		} catch (e) {
			// No model or key set up is not the file's fault: it is not counted against it.
			if (!/^(ModelsNotConfigured|ProviderKeyMissing)Error$/.test((e as Error)?.name ?? "")) l.failed[c.key] = (l.failed[c.key] ?? 0) + 1;
			error = l.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
			write(folder, l);
			break;
		}
		write(folder, l);
	}
	return { read: read_, nodes, left: graphProgress(folder).left, ...(error ? { error } : {}) };
}
