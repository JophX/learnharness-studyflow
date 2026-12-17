/**
 * Where a topic came from (12 Nov core audit, findings 1 to 3): the chat a course or a topic lesson grows out of, put in words
 * a planner can read. User feedback: "there is some things I wanted to do and create a course about while I was studying, and I
 * wanted to just go deeper and have a course created on just that topic when I was studying, but it just didn't know."
 * A planner that sees only a title writes for a stranger; this is what it knew in the chat: the passage they pasted, where
 * the talk went, what they went deeper on (the lesson's detours), and their own words for what they want. Pure.
 */
import type { TurnLine } from "./transcript-text.ts";

/** Where the plans of a topic that belongs to no course live (data/runbooks/topics/): a course key with no folder. */
export const TOPIC_HOME = "topics";

/** The teacher's line for a topic that is no course yet (the home box's topic, a folder of their own without a plan): it may grow
 *  into one, offered at a natural end and never up front (12 Nov core audit, finding 2). */
export const TOPIC_COURSE_OFFER = [
	"# This topic is not a course yet",
	"They came to understand it, not for an exam. When it grows into something (they keep going deeper, ask the next question and the next, or the lesson reaches its end and they still want more), offer once, at that natural end and never before, to make it a course of their own that starts from here: one plain sentence, their choice. On a yes, call `create_course` with the topic and, in their words, what they want from it; this conversation travels with it. A no is final for this conversation.",
].join("\n");

/** The seed a planner reads: plain text (seed.md), and the chat it came from when there is one. */
export interface TopicSeed { text: string; chat?: string }

/** A learner message this long is a passage they pasted (a paper's paragraph, an equation, code), not a remark. */
export const PASSAGE_MIN = 280;
const PASSAGE_MAX = 2500;
const TALK_MAX = 2800;
const LINE_MAX = 400;

const LABEL: Record<TurnLine["who"], string> = { learner: "Learner", tutor: "Tutor", card: "Card shown", lab: "Lab", answer: "Learner answered" };
const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);

export interface SeedInput {
	topic: string;
	/** What they want from it, in their words (create_course's focus, or their last words before the start). */
	focus?: string;
	chatTitle?: string;
	chatId?: string;
	/** The chat as a person reads it (core/transcript-text.ts visibleLines). */
	lines?: readonly TurnLine[];
	/** The lesson's detours: what they went deeper on, in the tutor's note. */
	detours?: readonly { note: string }[];
}

/** The seed for a planner, or undefined when there is nothing beyond the topic itself. */
export function topicSeed(input: SeedInput): TopicSeed | undefined {
	const lines = (input.lines ?? []).filter((l) => l.text.trim());
	const focus = input.focus?.replace(/\s+/g, " ").trim();
	const detours = (input.detours ?? []).map((d) => d.note.replace(/\s+/g, " ").trim()).filter(Boolean);
	if (!lines.length && !focus && !detours.length) return undefined;
	// The passage: the longest thing they pasted, kept whole (up to a page), because a planner must name what is in it.
	const passage = lines.filter((l) => l.who === "learner" && l.text.length >= PASSAGE_MIN).sort((a, b) => b.text.length - a.text.length)[0];
	const talk: string[] = [];
	let size = 0;
	for (let i = lines.length - 1; i >= 0 && size < TALK_MAX; i--) {
		const l = lines[i]!;
		const t = `${LABEL[l.who]}: ${clip(l === passage ? `(the passage below) ${l.text.slice(0, 120)}` : l.text.replace(/\s+/g, " "), LINE_MAX)}`;
		talk.unshift(t);
		size += t.length;
	}
	const text = [
		"# Where this topic came from",
		input.chatTitle ? `It came out of the conversation "${input.chatTitle}". What they hold and what they showed there is evidence about them: build on it, never re-teach what they showed they have.` : "It came out of a conversation of theirs.",
		`The topic: ${input.topic.replace(/\s+/g, " ").trim()}`,
		...(focus ? ["", "## What they want from it, in their words", focus] : []),
		...(detours.length ? ["", "## What they went deeper on in that lesson (the tutor's notes): the course starts from here", ...detours.map((d) => `- ${d}`)] : []),
		...(passage ? ["", "## The passage they pasted (what they were reading; name it and work from it)", `«${clip(passage.text.trim(), PASSAGE_MAX)}»`] : []),
		...(talk.length ? ["", "## Where the conversation went, newest last", ...talk] : []),
	].join("\n");
	return { text, ...(input.chatId ? { chat: input.chatId } : {}) };
}
