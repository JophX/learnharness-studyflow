/**
 * The lab library (docs/LESSON_ARCHITECTURE.md 5.6): data/labs/library/<id>/{lab.html, spec.json, meta.json} and index.json.
 * Labs belong to no course. The chat holds only { labId, version, scenario }; the page is served from here.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { LabSpec } from "../core/contracts/runbook.ts";
import { KIT_VERSION } from "../core/lab-kit/kit.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export const SAFE_LAB_ID = /^[a-z0-9][a-z0-9_-]*$/i;
export const libraryDir = () => path.join(PATHS.data, "labs", "library");
export const labDir = (id: string) => path.join(libraryDir(), id);

export interface LabMeta {
	id: string;
	fingerprint: string;
	truthPassed: boolean;
	builtAt: string;
	version?: number;
	kitVersion?: number;
	title?: string;
	concepts?: string[];
	form?: string;
	notes?: string;
	/** The visual critic's verdict on what the learner sees (absent on labs built before it existed). */
	critic?: { verdict: "pass" | "fix" | "skipped"; fixes: string[]; purpose?: string[]; revised: boolean; accepted: boolean; note?: string };
	truth: { index: number; ok: boolean; problem?: string }[];
}
export interface LabIndexEntry { id: string; title: string; concepts: string[]; form: string; version: number; kitVersion: number; builtAt: string }

/** The kit's source, read once per process. */
let kitCache: string | null = null;
export function readKitJs(): string {
	return (kitCache ??= fs.readFileSync(path.join(PATHS.root, "src", "core", "lab-kit", "kit.js"), "utf8"));
}

const readJson = <T>(file: string): T | null => { try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return null; } };

export const readLabMeta = (id: string): LabMeta | null => (SAFE_LAB_ID.test(id) ? readJson<LabMeta>(path.join(labDir(id), "meta.json")) : null);

/** The stored page, or null for an unknown or unsafe id. */
export function getLabHtml(id: string): string | null {
	if (!SAFE_LAB_ID.test(id)) return null;
	try { return fs.readFileSync(path.join(labDir(id), "lab.html"), "utf8"); } catch { return null; }
}

export const listLabs = (): LabIndexEntry[] => readJson<LabIndexEntry[]>(path.join(libraryDir(), "index.json")) ?? [];

/** Stores a lab that passed its truth check. A rebuild of the same id bumps its version. */
export function putLab(spec: LabSpec, html: string, meta: Omit<LabMeta, "version" | "kitVersion" | "title" | "concepts" | "form">): LabMeta {
	const id = spec.id;
	if (!SAFE_LAB_ID.test(id)) throw new Error(`Lab id "${id}" is not a plain lowercase id.`);
	const full: LabMeta = { ...meta, version: (readLabMeta(id)?.version ?? 0) + 1, kitVersion: KIT_VERSION, title: spec.title, concepts: spec.concepts, form: spec.form };
	fs.mkdirSync(labDir(id), { recursive: true });
	writeFileAtomicSync(path.join(labDir(id), "lab.html"), html);
	writeFileAtomicSync(path.join(labDir(id), "spec.json"), JSON.stringify(spec, null, 1) + "\n");
	writeFileAtomicSync(path.join(labDir(id), "meta.json"), JSON.stringify(full, null, 1) + "\n");
	const entry: LabIndexEntry = { id, title: spec.title, concepts: spec.concepts, form: spec.form ?? "", version: full.version!, kitVersion: KIT_VERSION, builtAt: full.builtAt };
	writeFileAtomicSync(path.join(libraryDir(), "index.json"), JSON.stringify([...listLabs().filter((e) => e.id !== id), entry].sort((a, b) => a.id.localeCompare(b.id)), null, 1) + "\n");
	return full;
}

/** The spec a stored lab was built from, or null. */
export const readLabSpec = (id: string): LabSpec | null => (SAFE_LAB_ID.test(id) ? readJson<LabSpec>(path.join(labDir(id), "spec.json")) : null);

export interface RejectedKeep { round: 1 | 2; html: string; verdict: string; fixes: string[]; notes?: string; final: boolean; shots?: { startDark?: Buffer | null; afterDark?: Buffer | null; startLight?: Buffer | null } }
export const rejectedDir = (id: string) => path.join(PATHS.data, "labs", "rejected", id);

/** A candidate the visual critic sent back: its HTML and screenshots, saved beside the verdict so a person can review it. Returns the folder; never throws. */
export function keepRejectedLab(id: string, k: RejectedKeep): string | null {
	if (!SAFE_LAB_ID.test(id)) return null;
	try {
		const dir = path.join(rejectedDir(id), `${new Date().toISOString().replace(/[:.]/g, "-")}-round${k.round}`);
		fs.mkdirSync(dir, { recursive: true });
		writeFileAtomicSync(path.join(dir, "lab.html"), k.html);
		writeFileAtomicSync(path.join(dir, "verdict.json"), JSON.stringify({ verdict: k.verdict, fixes: k.fixes, round: k.round, final: k.final, ...(k.notes ? { notes: k.notes } : {}) }, null, 1) + "\n");
		for (const [name, buf] of [["start-dark.png", k.shots?.startDark], ["after.png", k.shots?.afterDark], ["start-light.png", k.shots?.startLight]] as const) if (buf) fs.writeFileSync(path.join(dir, name), buf);
		return dir;
	} catch { return null; }
}
