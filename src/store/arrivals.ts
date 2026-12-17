/**
 * Arrivals (material lifecycle, docs/design/material-lifecycle.md): one row per time material came into a course, whatever the
 * door (an upload, a found export, the Canvas walk, a dropped file), with what came, what was already held, what could not be
 * read, and how far the background work on it got. The receipt on the course page and on Saved is read from here. Files that
 * arrive within a short while of each other are one arrival. data/library/arrivals.json, written atomically.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

export type ArrivalDoor = "upload" | "export" | "find" | "canvas" | "chat" | "paste" | "earlier";
export type ArrivalStage = "waiting" | "sorting" | "understanding" | "connecting" | "done" | "failed";

export interface ArrivalResult {
	/** Units that now count as familiar, with why in plain words. */
	familiar: { name: string; why: string }[];
	/** Units of the course linked to ideas the app held from elsewhere. */
	linked: { name: string; idea: string }[];
	/** Ideas in the course map before and after. */
	ideasBefore: number;
	ideasAfter: number;
	/** The course is passed in StudyFlow. */
	coursePassed?: boolean;
}

export interface Arrival {
	id: string;
	folder: string;
	door: ArrivalDoor;
	at: string;
	/** The last time a file joined it. */
	lastAt: string;
	/** Documents it added. */
	docs: string[];
	/** Files whose bytes the course already held. */
	same: string[];
	/** Files the library could not read. */
	refused: { name: string; why: string }[];
	stage: ArrivalStage;
	/** What the stage is doing, in plain words. */
	note?: string;
	error?: string;
	doneAt?: string;
	result?: ArrivalResult;
}

const FILE = () => path.join(PATHS.data, "library", "arrivals.json");
/** Files within this long of the last one join the same arrival. */
export const ARRIVAL_JOIN_MS = 2 * 60_000;
const KEEP = 200;

export function readArrivals(folder?: string): Arrival[] {
	let all: Arrival[] = [];
	try { const raw = JSON.parse(fs.readFileSync(FILE(), "utf8")) as { arrivals?: Arrival[] }; all = Array.isArray(raw.arrivals) ? raw.arrivals : []; } catch { /* none yet */ }
	return folder ? all.filter((a) => a.folder === folder) : all;
}

function writeArrivals(all: Arrival[]): void {
	const file = FILE();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify({ version: 1, arrivals: all.slice(-KEEP) }, null, 1) + "\n");
	fs.renameSync(tmp, file);
}

/** Adds what came to the folder's open arrival (still waiting, joined lately, same door), or opens a new one. */
export function noteArrival(folder: string, door: ArrivalDoor, part: { docs?: readonly string[]; same?: readonly string[]; refused?: readonly { name: string; why: string }[] }, now = new Date()): Arrival {
	const all = readArrivals();
	const open = [...all].reverse().find((a) => a.folder === folder && a.door === door && a.stage === "waiting" && now.getTime() - Date.parse(a.lastAt) < ARRIVAL_JOIN_MS);
	const at = now.toISOString();
	const a: Arrival = open ?? { id: crypto.randomBytes(5).toString("hex"), folder, door, at, lastAt: at, docs: [], same: [], refused: [], stage: "waiting" };
	a.lastAt = at;
	for (const d of part.docs ?? []) if (!a.docs.includes(d)) a.docs.push(d);
	for (const s of part.same ?? []) if (!a.same.includes(s)) a.same.push(s);
	for (const r of part.refused ?? []) if (!a.refused.some((x) => x.name === r.name)) a.refused.push(r);
	if (!open) all.push(a);
	writeArrivals(all);
	return a;
}

export function updateArrival(id: string, patch: Partial<Pick<Arrival, "stage" | "note" | "error" | "doneAt" | "result" | "docs">>): Arrival | null {
	const all = readArrivals();
	const a = all.find((x) => x.id === id);
	if (!a) return null;
	Object.assign(a, patch);
	if (patch.note === undefined && "note" in patch) delete a.note;
	if (patch.error === undefined && "error" in patch) delete a.error;
	writeArrivals(all);
	return a;
}
