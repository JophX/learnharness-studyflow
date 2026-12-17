/**
 * One-shot back-fill, 12 Nov 2026 (run once after the build that has the three fixes; POST /api/learner-backfill). Through the app's
 * own code paths only, and idempotent: a step that ran is not run again (data/learner/backfill-2026-11-12.json), unless forced.
 *   connect:<course>  the material step 5 (material/connect.ts) for MATRIS and Performance Programming: MATRIS's arrival stopped at
 *                     the exam tags before it, PP never had an arrival. Own work, passed StudyFlow parts, links to ideas held elsewhere.
 *   said:matris       what the learner said of MATRIS in the Computer Graphics check (their words, given in the session of 12 Nov; the
 *                     turn is not in the saved chat), kept as mind_note keeps words about another course (agent/tools/mind.ts
 *                     keepSaidAbout): said, never shown. The error analysis units get their own, lower claim.
 * PP's topics need no step: the model reads its passed exam from StudyFlow (server/learner-model.ts topicPass).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { PiEngine } from "../agent/models.ts";
import { commitChargePct } from "../agent/llm-proc-gate.ts";
import { keepSaidAbout } from "../agent/tools/mind.ts";
import { passedExamsOf } from "../core/passport-facts.ts";
import { findCourseFolder } from "../store/folders.ts";
import { courseUnits, recordCourseClaims } from "../store/know-check.ts";
import { appendMindNote } from "../store/mind-notes.ts";
import type { ConceptSession } from "../store/concepts.ts";
import { studyflowFacts } from "./course-facts.ts";
import { knownView, remembered } from "./learner-model.ts";
import { connectMaterial, type PassedFacts } from "./material/connect.ts";

const FILE = () => path.join(PATHS.data, "learner", "backfill-2026-11-12.json");

/** The learner's words, verbatim as relayed on 12 Nov (the CG check, chat_mwdjwzd0_4febce5a; not in the saved transcript). */
export const MATRIS_SAID = "that course, I'm actually getting a 5, but honestly, it's a 3. ... I do understand very well. All these different ways to calculate matrices. Just when it comes to like the error analysis part, I'm really fuzzy about. ... it does show that I have a good understanding of linear algebra.";
const MATRIS_NOTE = {
	kind: "known", said: MATRIS_SAID,
	means: "By their own word they understand MATRIS's matrix methods well (a 5 on paper, a 3 honestly) and are fuzzy on its error analysis; they read it as a good grasp of linear algebra. Said, not shown.",
	concepts: "MATRIS, error analysis, linear algebra", topic: "Matrix Computations", shaky: "error analysis", course: "MATRIS",
};
/** MATRIS's error analysis units in its skill map of 12 Nov (data/exams/matris/skill-map.json); ids no longer in the map are skipped. */
const MATRIS_ERROR_ANALYSIS = ["fp-rounding", "cancellation", "condition-number", "backward-forward-stability", "backward-error-limit"];

type Done = Record<string, { at: string; [k: string]: unknown }>;
function readDone(): Done { try { return JSON.parse(fs.readFileSync(FILE(), "utf8")) as Done; } catch { return {}; } }
function saveDone(d: Done): void { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(d, null, 1) + "\n"); }

export interface BackfillOptions {
	force?: boolean;
	/** The model for the connect step; default: the extractor role's. */
	engine?: PiEngine;
	/** What StudyFlow says was passed; default: the kept StudyFlow facts (read fresh when stale). */
	passed?: (slug: string) => Promise<PassedFacts | undefined>;
	/** Whether there is memory for a model step now; default: commit charge under 85%. */
	room?: () => Promise<boolean>;
	sessions?: readonly ConceptSession[];
}

export interface BackfillReport {
	ok: boolean;
	note?: string;
	steps: Record<string, unknown>;
	/** What Profile shows for the two courses afterwards: ideas per level, and those with nothing on record. */
	profile: Record<string, { familiar: number; claim: number; solid: number; unknown: number; quiet: number }>;
}

const livePassed = async (slug: string): Promise<PassedFacts | undefined> => {
	const r = (await studyflowFacts(slug)).reading;
	return r ? { passed: r.passed, unpassed: r.unpassed, partsTotal: r.partsTotal, passedExams: passedExamsOf(r) } : undefined;
};

/** Which steps ran (the marker), and what Profile shows for the two courses now. Writes nothing. */
export function backfillState(sessions: readonly ConceptSession[] = []): { done: Record<string, unknown>; profile: BackfillReport["profile"] } {
	return { done: readDone(), profile: profileOf(sessions) };
}

function profileOf(sessions: readonly ConceptSession[]): BackfillReport["profile"] {
	const slugs = new Set([findCourseFolder("MATRIS")?.slug, findCourseFolder("PRESTANDA")?.slug].filter(Boolean));
	const out: BackfillReport["profile"] = {};
	for (const c of knownView(sessions).courses.filter((x) => x.slug && slugs.has(x.slug))) {
		const n = (l: string) => c.ideas.filter((i) => i.level === l).length;
		out[c.slug!] = { solid: n("solid"), familiar: n("familiar"), claim: n("claim"), unknown: n("unknown"), quiet: c.quiet };
	}
	return out;
}

export async function backfill1112(opts: BackfillOptions = {}): Promise<BackfillReport> {
	const done = readDone();
	const steps: Record<string, unknown> = {};
	const matris = findCourseFolder("MATRIS")?.slug;
	const pp = findCourseFolder("PRESTANDA")?.slug ?? findCourseFolder("Performance Programming")?.slug;
	const room = opts.room ?? (async () => { const pct = await commitChargePct(); return pct === null || pct < 85; });
	const fresh = (key: string) => opts.force || !done[key];

	for (const slug of [matris, pp]) {
		if (!slug) continue;
		const key = `connect:${slug}`;
		if (!fresh(key)) { steps[key] = { skipped: "already done", ...done[key] }; continue; }
		if (!(await room())) { steps[key] = { skipped: "the computer is short of memory now: run it again later" }; continue; }
		const passed = await (opts.passed ?? livePassed)(slug).catch(() => undefined);
		const c = await connectMaterial(slug, { ...(passed ? { passed } : {}), ...(opts.engine ? { engine: opts.engine } : {}) });
		const summary = { at: new Date().toISOString(), familiar: c.familiar.length, linked: c.linked.length, ownWork: c.ownWork, written: c.written, why: [...new Set(c.familiar.map((f) => f.why))].slice(0, 6) };
		done[key] = summary; saveDone(done);
		steps[key] = summary;
	}

	if (matris) {
		const key = `said:${matris}`;
		if (!fresh(key) || remembered().notes.some((n) => n.said === MATRIS_SAID)) steps[key] = { skipped: "already kept", ...(done[key] ?? {}) };
		else {
			const at = new Date().toISOString();
			appendMindNote(MATRIS_NOTE, at);
			const reply = keepSaidAbout(matris, MATRIS_NOTE, opts.sessions ?? []);
			// The fuzzy part, on the units it names (written last, so it is each one's newest claim).
			const units = new Set(courseUnits(matris, opts.sessions ?? []).units.map((u) => u.id));
			const ids = MATRIS_ERROR_ANALYSIS.filter((id) => units.has(id));
			if (ids.length) recordCourseClaims(matris, ids.map((id) => ({ unit: id, level: "recall" as const })), opts.sessions ?? []);
			done[key] = { at, reply, errorAnalysis: ids }; saveDone(done);
			steps[key] = done[key];
		}
	}

	const profile = profileOf(opts.sessions ?? []);
	return { ok: true, ...(!matris || !pp ? { note: `Not found: ${[!matris ? "MATRIS" : "", !pp ? "Performance Programming" : ""].filter(Boolean).join(", ")}` } : {}), steps, profile };
}
