/**
 * The one topic path (12 Nov core audit, findings 1 and 2; user feedback: "this app was mainly created so I can actually ... dive
 * deep in some topics and create courses about it"). A topic from any door (the home box, New course, create_course from a
 * chat, a detour in a lesson) is planned by the same Opus lesson planner as a course lesson, with what a course lesson's
 * evidence lacks for a topic of their own:
 *
 *   seed.md       where the topic came from: the chat, the passage they pasted, what they showed, the lesson's detours
 *   projects.md   their own projects the topic touches, with the files and lines (projects.ts)
 *   research.md   what the planner's own search and reading found (research.ts), appended while it plans
 *
 * and with web_search and web_fetch in its tools. A lesson is on this path when it belongs to no course (TOPIC_HOME), to a
 * folder of the learner's own, or to a course made from a topic (a "deep-dive" plan). Course lessons of a real course keep
 * their own evidence: their material, their exam.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { CoursePlan } from "../../core/contracts/course-plan.ts";
import { TOPIC_HOME, type TopicSeed } from "../../core/topic-seed.ts";
import { folderRole } from "../../core/folder-role.ts";
import type { FolderSummary } from "../../core/contracts/chat.ts";
import { projectsEvidence } from "./projects.ts";
import { newResearchLog, researchToolsLine, type ResearchLog } from "./research.ts";
import { searchProvider } from "../search.ts";

export { TOPIC_HOME } from "../../core/topic-seed.ts";
/** Bump when lesson-plan-topic.md changes: it is part of the input key of every plan on the topic path. */
export const TOPIC_PROMPT_VERSION = 1;
/** Extra planner turns for searching and reading. */
export const RESEARCH_TURNS = 8;

/** Is a lesson of this course planned on the topic path? */
export function onTopicPath(course: string, folder: Pick<FolderSummary, "slug" | "kind" | "studyflowCode" | "studyflowCourse"> | null, plan: Pick<CoursePlan, "kind"> | null): boolean {
	if (course === TOPIC_HOME) return true;
	if (plan?.kind === "deep-dive") return true;
	// A folder of their own (a title and its chats, no plan yet). A course of theirs has a deep-dive plan, caught above.
	return Boolean(folder) && folderRole(folder!) === "own";
}

/** True when an evidence folder was built on the topic path (the later steps of its lesson are written with the same doctrine). */
export const isTopicEvidence = (dir: string): boolean => fs.existsSync(path.join(dir, "seed.md"));

export interface TopicEvidence {
	/** Lines for the planner's digest. */
	digest: string[];
	/** Paths a plan may cite (the projects' files). */
	paths: string[];
	/** What moves the plan's input key. */
	key: { topicPrompt: number; seed: string; projects: string[] };
	research: ResearchLog;
}

/**
 * Writes seed.md, projects.md and an empty research.md into the evidence folder. `urls` is the pack's own list of addresses:
 * the research log adds to it, so whatever the planner's searches return may be cited and nothing else. Never throws.
 */
export function writeTopicEvidence(dir: string, req: { topic: string; title: string; origin?: TopicSeed }, plan: Pick<CoursePlan, "seed"> | null, urls: string[]): TopicEvidence {
	const write = (name: string, text: string) => { try { fs.writeFileSync(path.join(dir, name), text.endsWith("\n") ? text : `${text}\n`); } catch { /* the planner reads what exists */ } };
	const seed = req.origin?.text?.trim() || plan?.seed?.text?.trim() || "";
	write("seed.md", seed || `# Where this topic came from\nNo conversation came before it: the topic is all they said ("${req.topic}"). What they hold is in learner.md; with little there, the opening and the first step work at any level, and the plan is written again once they show it.`);
	let projects: ReturnType<typeof projectsEvidence> = { md: "# Their own projects\nNot looked at.", paths: [], touched: [], key: [] };
	try { projects = projectsEvidence([req.topic, req.title, seed.slice(0, 3000)].join("\n")); } catch { /* a plan never waits on a project scan */ }
	write("projects.md", projects.md);
	const file = path.join(dir, "research.md");
	write("research.md", "# Research for this lesson (what web_search and web_fetch returned while it was planned; cite only these addresses)");
	const research = newResearchLog(file);
	research.urls = urls; // shared with the pack: the checks see every address the research found
	return {
		digest: [
			"A topic of their own (see \"A topic of their own\"): seed.md says where it came from; projects.md lists their own projects and the files where the topic is; research.md collects what your searches find.",
			projects.touched.length ? `Their projects the topic touches: ${projects.touched.join(", ")}. Read the listed files before you plan.` : "No project of theirs seems to carry this topic.",
			`You have ${researchToolsLine(searchProvider)}: find and read the real sources before you plan.`,
		],
		paths: projects.paths,
		key: { topicPrompt: TOPIC_PROMPT_VERSION, seed: seed.slice(0, 4000), projects: projects.key },
		research,
	};
}

/**
 * The course designer's evidence for a course made from a topic (course-setup/plan.ts, prompt setup/course-plan-deep.md): who
 * they are (the profile, and what the app remembers that bears on the topic), where the topic came from, their projects, and a
 * research log for the designer's own searches. `paths` and `research.urls` are what its experiences may point at. Never throws.
 */
export function courseTopicEvidence(topic: string, seed: TopicSeed | undefined, deps: { profile: () => string; remembered: (topic: string) => string }): { md: string; paths: string[]; research: ResearchLog } {
	const safe = (f: () => string) => { try { return f().trim(); } catch { return ""; } };
	const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);
	let projects: ReturnType<typeof projectsEvidence> = { md: "", paths: [], touched: [], key: [] };
	try { projects = projectsEvidence([topic, seed?.text.slice(0, 3000) ?? ""].join("\n")); } catch { /* planned without them */ }
	const remembered = safe(() => deps.remembered(topic));
	const md = [
		"## A course made from a topic of their own",
		"There is no exam, no material and no dates: they made this course to understand the topic. Plan it from who they are, where it came from, their projects and your research.",
		"",
		"## Who they are (their profile, in their words)",
		clip(safe(deps.profile) || "Nothing recorded yet.", 3500),
		...(remembered ? ["", "## What the app remembers of them that bears on this topic", clip(remembered, 1400)] : []),
		"",
		seed?.text.trim() || "# Where this topic came from\nNo conversation came before it: the topic is all they said.",
		"",
		projects.md.replace(/^# /, "## "),
		"",
		"## Research",
		`You have ${researchToolsLine(searchProvider)}. Find and read the real sources before you submit the skeleton; every address an experience points at must come from them.`,
	].join("\n");
	return { md, paths: projects.paths, research: newResearchLog() };
}
