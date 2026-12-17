/**
 * start_studying: the companion's commit tool. When the learner says yes to something specific, this conversation becomes
 * that work (the server binds it); the companion's turn ends there and the teacher begins in the same conversation.
 * The data comes through an injected function, so the agent layer imports no server module.
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { StartStudyingSpec } from "../../core/start-studying.ts";

export type StartStudying = (spec: StartStudyingSpec) => Promise<{ text: string } | { error: string }>;

const startIn = Type.Object({
	block: Type.Optional(Type.String({ description: "A calendar block id from your context or calendar_range: a planned block to study, or a missed one to catch up on" })),
	course: Type.Optional(Type.String({ description: "The course, as written in your context" })),
	lesson: Type.Optional(Type.String({ description: "A lesson of that course (its id or title). Leave out for the course's next lesson" })),
	plan: Type.Optional(Type.String({ description: "The key of an existing plan listed in your context (the text after \"plan\" in [plan course/lesson]): continues it where the learner stopped, or reuses it. Pass it ONLY when they mean that plan. Leave it out for anything new: a topic alone always gets a fresh plan, nothing is matched by words" })),
	topic: Type.Optional(Type.String({ description: "A subject in the learner's words. With a course it is studied inside that course; alone it starts a plain lesson" })),
	title: Type.Optional(Type.String({ description: "A short label for this conversation, 2 to 5 words, the way a person would name it (\"Picking your Mobile Robotics paper\", \"Cache locality\"). Name a course by its name (Mobile Robotics), never by its short code (MB). Not the topic sentence: no dates, addresses or requirements" })),
	exam: Type.Optional(Type.Boolean({ description: "true when they asked for a mock exam, fake exam or re-exam: it is planned fresh as an exam-style session and never matched to an existing lesson" })),
	catchUp: Type.Optional(Type.Boolean({ description: "true when the block is something they missed and want to catch up on (needs block)" })),
});

const FOR_TEACHER = "Moves this conversation to different work: another course, another lesson or a new topic. Use it ONLY when the learner has clearly committed to studying something else now (\"ok, now let's do the paper selection\"). Never for a passing question, a side remark or a curiosity: answer those here and carry on. Call it alone, with no text before or after it. The current lesson is put down properly, the new work begins by itself in this same conversation, and you write nothing more; never announce the move (\"Switching to...\"). If it says you are already on this work, just carry on with the lesson. A failure says what to fix.";

/** The companion's commit tool (default) or the teacher's move-on tool (`forTeacher`): same server binding, different wording. */
export function startStudyingTools(start: StartStudying, forTeacher = false): Record<string, AgentTool<any>> {
	const run = serverExecute("start_studying", startIn, async (i) => {
		const r = await start(i);
		if ("error" in r) throw new Error(r.error);
		return r.text;
	});
	return {
		start_studying: {
			name: "start_studying", label: "start_studying",
			description: forTeacher ? FOR_TEACHER : "The learner has chosen to study something specific now: a block, a course's lesson, a plan already listed in your context (pass its plan key), a missed lecture to catch up on, or a new topic (no plan key). Call it alone, with no text before or after it. The lesson begins by itself in this same conversation, so you write nothing more. A failure says what to fix.",
			parameters: startIn,
			// A successful start ends the companion's turn: the teacher speaks next.
			execute: async (toolCallId, params, signal) => ({ ...(await run(toolCallId, params, signal)), terminate: true }),
		},
	};
}
