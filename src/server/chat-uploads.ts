/**
 * Files dropped into a folder session. The composer turns a dropped file into a quoted path in the message (desktop
 * app); here every such path to a readable document becomes a document of the session's folder, before the turn's
 * context is built, so the session brief, the lecture matching and the folder's document list all see it in the same turn.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseFilePaths } from "../core/file-paths.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { addDocumentOnce } from "../store/library.ts";

const textOf = (m: LhMessage): string => {
	if (m.role !== "user") return "";
	const c = (m as { content?: unknown }).content;
	return typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join("\n") : "";
};

/** A dropped file the library did not take, with the reason in plain words. */
export interface LeftOut { name: string; reason: string }

/** Imports the documents named by paths in these messages into the folder; skips files already there (by content, store/library.ts addDocumentOnce). What it could not add comes back with the reason, never silently. */
export async function importDroppedDocs(folder: string | undefined, messages: readonly LhMessage[]): Promise<{ added: string[]; leftOut: LeftOut[] }> {
	const added: string[] = [];
	const leftOut: LeftOut[] = [];
	if (!folder) return { added, leftOut };
	const ids: string[] = [], same: string[] = [];
	for (const m of messages) {
		for (const part of parseFilePaths(textOf(m))) {
			if (part.kind !== "path") continue;
			const name = path.basename(part.path);
			try {
				if (!fs.statSync(part.path).isFile()) { leftOut.push({ name, reason: "it is a folder, not a file; drop the files inside it" }); continue; }
				const r = await addDocumentOnce({ folder, fileName: name, bytes: new Uint8Array(fs.readFileSync(part.path)) });
				if (!r.duplicate) { added.push(name); ids.push(r.doc.id); } else same.push(name);
			} catch (e) {
				leftOut.push({ name, reason: e instanceof Error ? e.message : String(e) });
			}
		}
	}
	// The same pipeline as any upload: sort, understand, connect, and a receipt on the course page.
	if (ids.length || same.length) void import("./material/pipeline.ts").then((m) => m.materialArrived(folder, "chat", { docs: ids, same })).catch(() => undefined);
	return { added, leftOut };
}

/** The teacher's note about files the library did not take, so the student hears it in the reply. Empty when nothing was left out. */
export function leftOutNote(leftOut: readonly LeftOut[]): string {
	if (!leftOut.length) return "";
	return `The student dropped files that were NOT added to the course folder. Say so plainly in your reply, naming each file and its reason, and say what they can do:\n${leftOut.map((f) => `- ${f.name}: ${f.reason}`).join("\n")}`;
}
