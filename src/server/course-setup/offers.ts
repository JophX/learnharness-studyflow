/**
 * What the app found by looking, before it asks the learner for anything (12 Nov audit, finding 5): a course export already on the
 * disk, a Canvas walk that stopped at step 0, and the old exams nobody had read. Each offer is one line and one yes.
 */
import { readCanvasMap } from "./canvas-explore.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import { diskImportStatus, downloadsLook, downloadsLookOn } from "./disk-export.ts";
import { ensureExamsRead } from "./exam-heal.ts";
import { materialPass, materialRunning } from "../material/pipeline.ts";

export interface CourseOffer {
	kind: "export" | "importing" | "import-failed" | "walk" | "looked";
	text: string;
	/** For walk: where the yes goes. */
	href?: string;
}

const STALL_MS = 30 * 60 * 1000;
const SAID = () => path.join(PATHS.data, "library", "downloads-look.json");

/** True the first time this line is said for this course (kept in data/library/downloads-look.json). */
function saidOnce(folder: string, line: string): boolean {
	let said: Record<string, string> = {};
	try { said = JSON.parse(fs.readFileSync(SAID(), "utf8")) as Record<string, string>; } catch { /* first time */ }
	if (said[folder] === line) return false;
	said[folder] = line;
	try { fs.mkdirSync(path.dirname(SAID()), { recursive: true }); fs.writeFileSync(SAID(), JSON.stringify(said, null, 1)); } catch { /* said again next time: harmless */ }
	return true;
}
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** A walk that was started and has read no page, untouched for half an hour (nothing was pasted), or null. */
export function stalledWalk(folder: string, title: string, now = Date.now()): CourseOffer | null {
	const m = readCanvasMap(folder);
	if (!m || m.status !== "exploring" || m.pages.length > 0) return null;
	const last = Date.parse(m.updatedAt);
	if (!Number.isFinite(last) || now - last < STALL_MS) return null;
	return { kind: "walk", text: `The Canvas walk for ${title} has not moved since ${day(m.updatedAt)}: nothing was pasted yet. Resume it?`, href: `/course/new?folder=${folder}&walk=1` };
}

export function courseOffers(folder: string, title: string, opts: { searchRoots?: readonly string[]; now?: number } = {}): CourseOffer[] {
	const out: CourseOffer[] = [];
	const st = diskImportStatus(folder);
	if (st?.phase === "importing") out.push({ kind: "importing", text: "Bringing in your course export…" });
	else if (st?.phase === "failed") out.push({ kind: "import-failed", text: `The import did not finish${st.note ? `: ${st.note}` : "."}` });
	if (st?.phase !== "importing" && downloadsLookOn()) {
		const look = downloadsLook(folder, opts.searchRoots);
		if (look.offer) out.push({ kind: "export", text: look.offer.text });
		// Said once: the same "nothing new" is not said again on the next visit.
		else if (look.looked && saidOnce(folder, look.looked)) out.push({ kind: "looked", text: look.looked });
	}
	const walk = stalledWalk(folder, title, opts.now);
	if (walk) out.push(walk);
	return out;
}

/** Looks, and starts reading any exam the library holds but the bank does not (in the background). */
export function lookAround(folder: string, title: string): CourseOffer[] {
	// The material pass: content keys, what is set aside, and anything not yet sorted, read and connected (material/pipeline.ts).
	try { materialPass(folder); } catch (e) { console.warn(`[material] pass for ${folder} failed: ${e instanceof Error ? e.message : String(e)}`); }
	// The pipeline reads the old exams itself; one model run per course at a time.
	if (!materialRunning(folder)) void ensureExamsRead(folder, Date.now());
	return courseOffers(folder, title);
}
