/**
 * course_map (docs/design/opening-policy.md, move 2 "Orient" and item 7): the course's map as a small figure built by code from
 * the course's own facts (parts in order, where they are, the next thing due, the exam), for the reply to carry, never paragraphs.
 * Invariant held here and in the delivery guard: a map they have seen is not sent again, in this chat or another, unless their
 * last message asks for it (the words are checked to be in it, never read for meaning).
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, serverExecute } from "../tool-execute.ts";
import { carriesMap, courseMapFigure, saidInLast, type CourseMapData } from "../../core/course-map.ts";

export interface CourseMapContext {
	/** The map's data for this chat's course (or the one named) and when this learner last saw it. */
	read: (course?: string) => { data: CourseMapData; seenAt?: string } | { error: string };
	/** The learner's last message, for the "they asked for it again" check. */
	lastWords: () => string | undefined;
}

const input = Type.Object({
	course: Type.Optional(Type.String({ description: "The course, as written in your context. Leave out in a chat that is in a course." })),
	theyAsked: Type.Optional(Type.String({ description: "Only when their last message asks to see the map or the course's layout again: the words of theirs that ask, copied exactly." })),
});

/**
 * The delivery side of "a map is not sent twice": a send_to_user that carries this course's map again, after they saw it before
 * this turn and without their asking (the figure's "asked" mark), is refused once with the reason. Never blocks anything else.
 */
export function withMapOnce<T extends AgentTool<any>>(tool: T, slug: string | undefined, seenAt: string | undefined): T {
	if (!slug || !seenAt) return tool;
	const execute = tool.execute;
	return {
		...tool,
		execute: (async (...args: Parameters<typeof execute>) => {
			const message = String((args[1] as { message?: unknown } | undefined)?.message ?? "");
			if (carriesMap(message, slug)) {
				return invalidInputResult(tool.name, [`Not shown: they already saw this course's map (${new Date(seenAt).toDateString()}), and it is not sent twice. Send the reply again without the figure; if their last message asks for it again, call course_map with theyAsked.`]);
			}
			return execute(...args);
		}) as typeof execute,
	};
}

export function courseMapTools(ctx: CourseMapContext): Record<string, AgentTool<any>> {
	return {
		course_map: {
			name: "course_map",
			label: "course_map",
			description: "The course's map as a small figure, from the course's own facts: its parts in order, where they are, the next thing due and the exam. Put the figure in your reply exactly as it comes (it is the map; never retell it as paragraphs) with one line on their real situation. A map they have already seen is refused unless their last message asks for it again (pass theyAsked).",
			parameters: input,
			execute: serverExecute("course_map", input, async ({ course, theyAsked }): Promise<string> => {
				const r = ctx.read(course);
				if ("error" in r) throw new Error(r.error);
				const asked = saidInLast(ctx.lastWords(), theyAsked);
				if (r.seenAt && !asked) throw new Error(`They have already seen this course's map (${new Date(r.seenAt).toDateString()}). It is not shown twice: go on from where they are. Only if their last message asks for it again, call this with theyAsked set to their words.`);
				return [
					`The map of ${r.data.title}, from ${r.data.source}. Put this figure in your reply as it is:`,
					courseMapFigure(r.data, Boolean(r.seenAt && asked)),
				].join("\n\n");
			}),
		} as AgentTool<any>,
	};
}
