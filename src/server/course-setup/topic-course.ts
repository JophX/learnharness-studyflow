/**
 * A course made from a topic (user, 12 Nov: "make it even possible to create a course ... on just that topic"; "this app was
 * mainly created so I can actually dive deep in some topics and create courses about it"): the learner's own folder, planned
 * by the setup pipeline as a deep dive (setup/course-plan-deep.md: who they are, where it came from, their projects, a research
 * pass; no files, no Canvas, nothing sent to StudyFlow), then its first lesson is planned by the lesson planner, so the new
 * course page shows the planning and then the first lesson. Used by the sidebar's New course and by the tutor's course tool,
 * which seeds it with the conversation it came from (the passage, the detours).
 */
import { getFolder, ensureFolder, getPlan } from "../../store/folders.ts";
import { folderRole } from "../../core/folder-role.ts";
import { isRunning, runSetup, type SetupDeps } from "./index.ts";
import { appLinkHref, appLinkMarkdown } from "../../core/companion.ts";
import { topicSeed, type TopicSeed } from "../../core/topic-seed.ts";
import { visibleLines } from "../../core/transcript-text.ts";
import { chatStore } from "../../store/chats.ts";

export const TOPIC_MAX = 120;

export type TopicCourse =
	| { ok: true; slug: string; title: string; started: boolean; existed: boolean }
	| { ok: false; error: string };

/** The topic as a course name: one line, trimmed, capped. */
export function topicTitle(raw: string): string {
	const one = raw.replace(/\s+/g, " ").trim();
	return one.length <= TOPIC_MAX ? one : `${one.slice(0, TOPIC_MAX - 1).trimEnd()}…`;
}

/**
 * Creates the folder and starts planning in the background. A course that already exists under that name is returned as it is
 * (a planned or StudyFlow course is never planned again here); a topic whose planning stopped is started again.
 */
export function createTopicCourse(topic: string, deps: SetupDeps, opts: { goal?: string; seed?: TopicSeed } = {}): TopicCourse {
	const title = topicTitle(topic);
	if (!title) return { ok: false, error: "Say what you want to learn first." };
	let slug: string;
	try { slug = ensureFolder(title); } catch (e) { return { ok: false, error: `The course could not be created: ${e instanceof Error ? e.message : String(e)}` }; }
	const folder = getFolder(slug);
	if (!folder) return { ok: false, error: "The course could not be created: the folder was not saved." };
	const planned = Boolean(getPlan(slug)?.modules.length);
	const going = isRunning(slug);
	// Not the learner's own: a StudyFlow course or one with a plan is only opened, never planned over.
	if (planned || going || folderRole(folder) !== "own") return { ok: true, slug, title: folder.title, started: false, existed: true };
	const goal = (opts.goal ?? "").trim() || `Learn ${title}.`;
	// A stopped or failed attempt starts again from where it stopped (the pipeline resumes); a fresh one starts clean.
	runSetup(slug, deps, { own: true, goal, skipProbe: true, ...(opts.seed ? { seed: opts.seed } : {}) }).catch(() => undefined); // each stage records its own failure in the setup state the course page shows
	return { ok: true, slug, title: folder.title, started: true, existed: false };
}

/** Where a course from this conversation came from: the chat as the learner sees it, with the lesson's detours (what they went deeper on). */
export function seedFromChat(chatId: string | undefined, spec: { topic: string; focus?: string }): TopicSeed | undefined {
	try {
		const rec = chatId ? chatStore.getChat(chatId) : undefined;
		return topicSeed({ topic: spec.topic, ...(spec.focus ? { focus: spec.focus } : {}), ...(rec?.title ? { chatTitle: rec.title } : {}), ...(chatId ? { chatId } : {}), lines: rec ? visibleLines(rec.messages) : [], detours: rec?.runbook?.detours ?? [] });
	} catch { return undefined; }
}

/**
 * The tutor's create_course: a course on the topic of this conversation, seeded with the conversation itself (the passage they
 * pasted, what they showed, what they went deeper on) and what the learner said it is for. Resolves to the words the tutor gets
 * back (with the link to put in its reply), or the plain reason nothing was made.
 */
export function createCourseFromChat(chatId: string | undefined, spec: { topic: string; focus?: string }, deps: SetupDeps): { text: string } | { error: string } {
	const chatTitle = chatId ? chatStore.getChat(chatId)?.title : undefined;
	const goal = [`Learn ${topicTitle(spec.topic)}.`, spec.focus?.trim(), chatTitle ? `This came up in the conversation "${chatTitle}".` : ""].filter(Boolean).join(" ");
	const seed = seedFromChat(chatId, spec);
	const made = createTopicCourse(spec.topic, deps, { goal, ...(seed ? { seed } : {}) });
	if (!made.ok) return { error: made.error };
	const link = appLinkMarkdown(made.title, appLinkHref({ kind: "course", course: made.slug, label: made.title })!);
	return {
		text: made.existed
			? `A course called "${made.title}" already exists, so nothing new was made. Link: ${link}\nPut the link in your reply on its own line and say it was already there.`
			: `Created the course "${made.title}" and started writing its lesson plan; it takes a few minutes, and the course page shows it being planned and then the first lesson. Link: ${link}\nPut the link in your reply on its own line and say so in one plain sentence.`,
	};
}
