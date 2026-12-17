/**
 * THE canonical prompt-segment discovery + override resolution (P2
 * reconciliation, 2026-09-19). The agent layer owns it because composition
 * lives here: composeInstructions (teacher-agent.ts) composes through
 * effectivePromptSegments, and the discovery reads THIS layer's own tree
 * (src/agent/prompts — base, shared/, per-agent fragments) — the exact
 * rules the pre-P2 loader used, now in one place.
 *
 * The architecture law pins the layout: the agent layer never imports the
 * store adapters, so the override-file READ lives here too (config-anchored
 * static file, same discipline as reading the source fragments); the
 * override-file CRUD (write/delete/list — the mutating store behind the
 * core port) stays in src/store/prompt-overrides.ts. Both sides share the
 * pure path grammar (src/core/prompt-segments.ts).
 *
 * SEGMENTS: the leading shared fragments (numbered 00 to 09: the learner's
 * own page), the SHARED base (src/agent/system-prompt.md), then every
 * numeric-prefix *.md fragment in the agent's own directory (sorted by
 * filename), then the other shared/ fragments (composed by BOTH
 * agents as a trailing appendix — the 2026-09-27 reorder). The segment
 * list adapts to the code: an override keyed to a segment the source no
 * longer ships stops composing automatically.
 *
 * OVERRIDES: override files mirror the source layout under
 * config.PROMPTS_OVERRIDE_DIR — "system-prompt.md" at the root,
 * "shared/<file>", "teacher/<file>" / "prober/<file>". File presence is NOT
 * the override: the settings SWITCH is (owner decision) — the user keeps
 * their file and flips back to the source default to compare.
 */

import fs from "node:fs";
import path from "node:path";
/** Prompt files may be checked out with CRLF (core.autocrlf on Windows); the composed prompt, its budgets and its regex checks all assume LF. */
const readText = (file: string): string => fs.readFileSync(file, "utf-8").replace(/\r\n/g, "\n");
import { PATHS, PROMPTS_OVERRIDE_DIR } from "../../config.ts";
import { FRAGMENT_RE, isValidSegmentPath, type PromptAgent, type PromptSegmentInfo } from "../core/prompt-segments.ts";

const PROMPTS_DIR = path.join(PATHS.root, "src", "agent", "prompts");

/** Teacher fragments composed conditionally, not on every turn, when their condition holds: the course probe, the runbook doctrine (a lesson with a plan) through sessionContext; the planning doctrine
 *  (a teacher with no lesson plan) by the agent (teacher-agent.ts). A segment the prompt would tell the model to skip is not
 *  composed (10 Nov review). They stay valid override keys. */
const CONDITIONAL_SEGMENTS = ["prober/20-course-probe.md", "teacher/15-runbook.md", "teacher/10-planning.md"];

/** Shared fragments numbered 00 to 09 lead: they compose first, before the base, in every agent that composes them. The one
 *  today is how this learner wants to be taught, in their own words (shared/00-learner.md), at the top of the teacher and the
 *  planner prompts alike. */
const LEAD_SHARED = /^0\d-/;
export const LEARNER_PAGE = "shared/00-learner.md";

/** Shared fragments the PRACTICE agent composes: the VOICE, ACCURACY,
 *  and MENTAL-MODEL chunks joined the formatting guide (owner rounds 13
 *  and the prompt-refinement round of 2026-10-07) — personality, the
 *  truth contract, and the thinking-fields doctrine are ONE law across
 *  every agent. The question/confidence/file mechanics stay out
 *  (practice has no such tools). */
const PRACTICE_SHARED_FRAGMENTS = ["00-learner.md", "10-voice.md", "11-teaching-core.md", "12-for-the-ear.md", "15-accuracy.md", "16-mental-model.md", "17-the-app.md", "40-formatting.md"];

/** Absolute path for an override file (unchecked — validate first). */
function overrideFileFor(segmentPath: string): string {
	return path.join(PROMPTS_OVERRIDE_DIR, ...segmentPath.split("/"));
}

/** Read one override file, or null when absent/invalid — the composition
 *  side's reader (the store's readOverride is the same mirror layout,
 *  kept separate because the layers may not import each other). */
export function readPromptOverride(segmentPath: string): string | null {
	if (!isValidSegmentPath(segmentPath)) return null;
	try {
		return readText(overrideFileFor(segmentPath));
	} catch {
		return null;
	}
}

/** List the SOURCE segments for one agent, in composition order — the
 *  leading shared fragments (00 to 09: the learner's own page), the shared
 *  base, then the agent's own fragments sorted by filename, then the other
 *  shared/ fragments (the 2026-09-27 reorder: the agent's job and method
 *  lead; the shared tool/file/format mechanics are an appendix).
 *  The exact order composeInstructions composes them in. */
export function listSourceSegments(agent: PromptAgent): Array<{ path: string; shared: boolean; file: string }> {
	// PRACTICE (owner, 2026-10-04): its own directory plus a CURATED
	// shared appendix — the teaching base and the question/confidence/
	// file mechanics stay out (the doctrine contradicts them; 00-base.md
	// plays the base role), but the FORMATTING guide composes for every
	// agent (owner, 2026-10-04 late): LaTeX delimiters and markdown apply
	// in all settings — practice shares the $...$/$$...$$ authoring contract.
	const sharedDir = path.join(PROMPTS_DIR, "shared");
	// The practice and companion allowlists (owner, 2026-10-04 late).
	const allow = agent === "practice" ? PRACTICE_SHARED_FRAGMENTS : agent === "companion" ? ["00-learner.md", "10-voice.md", "12-for-the-ear.md", "13-opening.md", "14-claims.md", "15-accuracy.md", "17-the-app.md", "40-formatting.md"] : null;
	const sharedFragments = fs.existsSync(sharedDir)
		? fs.readdirSync(sharedDir).filter((f) => FRAGMENT_RE.test(f) && (allow === null || allow.includes(f))).sort()
		: [];
	const sharedSegment = (f: string) => ({ path: `shared/${f}`, shared: true, file: path.join(sharedDir, f) });
	const segments: Array<{ path: string; shared: boolean; file: string }> = sharedFragments.filter((f) => LEAD_SHARED.test(f)).map(sharedSegment);
	if (agent !== "practice" && agent !== "companion") segments.push({ path: "system-prompt.md", shared: true, file: PATHS.teacherPrompt });
	const dir = path.join(PROMPTS_DIR, agent);
	if (fs.existsSync(dir)) {
		const fragments = fs.readdirSync(dir).filter((f) => FRAGMENT_RE.test(f) && !CONDITIONAL_SEGMENTS.includes(`${agent}/${f}`)).sort();
		for (const f of fragments) {
			segments.push({ path: `${agent}/${f}`, shared: false, file: path.join(dir, f) });
		}
	}
	for (const f of sharedFragments.filter((x) => !LEAD_SHARED.test(x))) segments.push(sharedSegment(f));
	return segments;
}

/**
 * The effective segment view for one agent — every segment with its source
 * text, override text, and effective switch state. `switches` is the
 * settings record's agent.prompts map (absent key = off); enabled =
 * switch on AND the override file exists.
 */
export function effectivePromptSegments(
	agent: PromptAgent,
	switches: Record<string, boolean>,
): PromptSegmentInfo[] {
	return listSourceSegments(agent).map((segment) => {
		let sourceText: string;
		try {
			sourceText = readText(segment.file);
		} catch {
			sourceText = ""; // source unreadable — the agent loader would crash anyway
		}
		const overrideText = readPromptOverride(segment.path);
		return {
			path: segment.path,
			sourceText,
			overrideText,
			enabled: switches[segment.path] === true && overrideText !== null,
			shared: segment.shared,
		};
	});
}

/** The purpose doctrine fragments the source ships (purposes/<purpose>.md). They are NOT part of any agent's
 *  composition: the chat handler appends the one matching the session's purpose through sessionContext. */
export function listPurposeSegments(): Array<{ path: string; purpose: string; file: string }> {
	const dir = path.join(PROMPTS_DIR, "purposes");
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir).filter((f) => /^[a-z][a-z-]*\.md$/.test(f)).sort()
		.map((f) => ({ path: `purposes/${f}`, purpose: f.slice(0, -3), file: path.join(dir, f) }));
}

/** The effective segment view of the purpose fragments (settings list). */
export function effectivePurposeSegments(switches: Record<string, boolean>): PromptSegmentInfo[] {
	return listPurposeSegments().map((s) => {
		const overrideText = readPromptOverride(s.path);
		return {
			path: s.path,
			sourceText: readText(s.file),
			overrideText,
			enabled: switches[s.path] === true && overrideText !== null,
			shared: false,
		};
	});
}

/** The course-setup prompts the source ships (setup/<name>.md): read by setup-prompts.ts, not composed into any agent. */
export function listSetupSegments(): Array<{ path: string; file: string }> {
	const dir = path.join(PROMPTS_DIR, "setup");
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir).filter((f) => /^[a-z][\w-]*\.md$/.test(f)).sort().map((f) => ({ path: `setup/${f}`, file: path.join(dir, f) }));
}

/** The effective segment view of the setup prompts (settings list). */
export function effectiveSetupSegments(switches: Record<string, boolean>): PromptSegmentInfo[] {
	return listSetupSegments().map((s) => {
		const overrideText = readPromptOverride(s.path);
		return { path: s.path, sourceText: readText(s.file), overrideText, enabled: switches[s.path] === true && overrideText !== null, shared: false };
	});
}

/** U06: the purposes that open a session of studying all compose the one study doctrine; the old values still open sessions. */
const PURPOSE_ALIAS: Record<string, string> = { lesson: "study", "catch-up": "study" };

/** The doctrine text for a purpose: its enabled override, else the source fragment; undefined when none ships. */
export function purposeDoctrine(purpose: string, switches: Record<string, boolean>): string | undefined {
	const seg = effectivePurposeSegments(switches).find((s) => s.path === `purposes/${PURPOSE_ALIAS[purpose] ?? purpose}.md`);
	if (!seg) return undefined;
	return (seg.enabled ? seg.overrideText! : seg.sourceText).trim() || undefined;
}

/** One segment composed on its own (a conditional doctrine, the learner page): its enabled override, else the source text. */
function segmentText(rel: string, switches: Record<string, boolean>): string | undefined {
	const override = switches[rel] === true ? readPromptOverride(rel) : null;
	try {
		return (override ?? readText(path.join(PROMPTS_DIR, ...rel.split("/")))).trim() || undefined;
	} catch {
		return undefined;
	}
}

/** The course entry probe doctrine (prober/20-course-probe.md), appended for a session whose purpose is "course-probe". */
export const courseProbeDoctrine = (switches: Record<string, boolean>): string | undefined => segmentText(CONDITIONAL_SEGMENTS[0]!, switches);

/** The runbook doctrine (teacher/15-runbook.md), appended through the session context only for a chat with a runbook. */
export const runbookDoctrine = (switches: Record<string, boolean>): string | undefined => segmentText(CONDITIONAL_SEGMENTS[1]!, switches);

/** The planning doctrine (teacher/10-planning.md: plan_init, the map, course design), composed for a teacher whose context
 *  holds no lesson plan; a planned lesson never carries it. */
export const planningDoctrine = (switches: Record<string, boolean>): string | undefined => segmentText(CONDITIONAL_SEGMENTS[2]!, switches);

/** How this learner wants to be taught, in their own words (shared/00-learner.md): the top of the lesson planner's prompt too. */
export const learnerPage = (switches: Record<string, boolean> = {}): string | undefined => segmentText(LEARNER_PAGE, switches);

/** Every known segment path across both agents (route validation). */
export function allSegmentPaths(): string[] {
	const paths = new Set<string>([...listPurposeSegments().map((s) => s.path), ...listSetupSegments().map((s) => s.path), ...CONDITIONAL_SEGMENTS]);
	for (const agent of ["prober", "teacher", "practice", "companion"] as const) {
		for (const segment of listSourceSegments(agent)) paths.add(segment.path);
	}
	return [...paths].sort();
}
