/**
 * The research tool in a lesson (docs/LESSON_ARCHITECTURE.md 14). Research briefs the teacher or checks what the learner
 * found; it does not find what the learner is to search, judge or choose while there is time for them to do it (10 Nov:
 * a lesson researched six papers for a paper pick due in three days, and user feedback: "that will be too much reliance on
 * AI"). Each call says who it is `for`; a call for them, or one whose question plainly collects candidates for them,
 * is refused while help starts below DOES_THE_WORK_FROM (core/assistance.ts), and the refusal says what to do instead.
 * A wrapper, so the job tool itself (tools/jobs.ts) stays one tool for every caller.
 */
import { Type, type TObject } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult } from "../tool-execute.ts";
import { DOES_THE_WORK_FROM, findsForThem, researchForThemRefusal, type Rung } from "../../core/assistance.ts";

const FOR = Type.Union([Type.Literal("me"), Type.Literal("check"), Type.Literal("them")], {
	description:
		'Who the result is for. "me": facts you need to teach accurately. "check": verify what the learner found, wrote or claims (their paper, their source, their result). "them": material the learner would use as their own work (candidates to pick from, sources or answers for what they hand in).',
});

const WHO_DOES_THE_WORK =
	"In a lesson, searching, reading and choosing what they hand in is the learner's work: research briefs you or checks what they found, " +
	'and a call "for" them runs only when the context says the work is due within hours.';

/** The research tool with the `for` field and the learner's-work gate; `base` is where help starts this turn. */
export function withLearnerWork(tool: AgentTool<any>, base: () => Rung): AgentTool<any> {
	const parameters = Type.Object({ ...(tool.parameters as TObject).properties, for: FOR });
	return {
		...tool,
		description: `${tool.description} ${WHO_DOES_THE_WORK}`,
		parameters,
		execute: async (toolCallId, input, signal, onUpdate) => {
			const { for: who, ...rest } = (input ?? {}) as Record<string, unknown> & { for?: unknown };
			const rung = base();
			if (rung < DOES_THE_WORK_FROM && (who === "them" || findsForThem(`${String(rest.question ?? "")}\n${String(rest.context ?? "")}`))) {
				return invalidInputResult(tool.name, [researchForThemRefusal(rung)]);
			}
			return tool.execute(toolCallId, rest, signal, onUpdate);
		},
	};
}
