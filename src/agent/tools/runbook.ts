import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { applyRunbookPatch } from "../../core/runbook-state.ts";
import type { ChatStore } from "../../core/ports.ts";
import { runbookFor } from "../../server/runbook-context.ts";
import { closeStep, type CloseDeps } from "../../server/step-close.ts";
import { serverExecute } from "../tool-execute.ts";

const runbookPatchInput = Type.Object({
	action: Type.Union([Type.Literal("skip"), Type.Literal("detour"), Type.Literal("back"), Type.Literal("done")], { description: "done: their check closed the step. skip: drop it. back: return to it. detour: record a gap the plan did not list, or a deeper look they asked for beside the task (it shows as a branch on their map)." }),
	step: Type.String({ minLength: 1, description: "The step id from the lesson plan, e.g. s2." }),
	note: Type.Optional(Type.String({ description: "For a detour: what they needed or went deeper into, and how you handled it, in a sentence (a course made from this lesson starts from it)." })),
});

/** runbook_patch: writes the chat's RunbookState only (docs/LESSON_ARCHITECTURE.md 4.3); never the cached runbook. */
export function runbookTools(ctx: { chatId: string; chatStore: Pick<ChatStore, "getChat" | "patchChat"> } & Pick<CloseDeps, "lessonDone" | "lessonEnded">): Record<string, AgentTool<any>> {
	return {
		runbook_patch: {
			name: "runbook_patch",
			label: "runbook_patch",
			description: "Record where the lesson stands in its plan: done (their work on the step is in), skip, back, or detour (a gap the plan did not list, or a deeper look they asked for; give a note). Closing a step is also the only record you make: the skills, the review schedule, the map and the lesson's end follow from it.",
			parameters: runbookPatchInput,
			execute: serverExecute("runbook_patch", runbookPatchInput, async ({ action, step, note }) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
				const rb = runbookFor(record);
				if (!rb || !record.runbook) return { ok: false, error: "This lesson has no plan to patch." };
				const result = applyRunbookPatch(rb, record.runbook, { action, step, ...(note ? { note } : {}) });
				if (!result.ok) return { ok: false, error: result.error };
				ctx.chatStore.patchChat(ctx.chatId, { runbook: result.state });
				// Closing a step is the one write (core/step-record.ts): code records it, with the help the State block called for.
				// The lesson's own ledger, concept map, StudyFlow and report follow from it; the teacher calls nothing else.
				if (action === "done") closeStep({ chatStore: ctx.chatStore, ...(ctx.lessonDone ? { lessonDone: ctx.lessonDone } : {}), ...(ctx.lessonEnded ? { lessonEnded: ctx.lessonEnded } : {}) }, ctx.chatId, rb, step, record.runbook, result.state);
				return { text: JSON.stringify({ ok: true, at: result.state.at, done: result.state.done }), details: { ok: true } };
			}),
		},
	};
}
