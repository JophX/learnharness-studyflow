import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { listLabs, readLabMeta } from "../../store/lab-library.ts";
import type { LabOpenDetails } from "../../core/lab-kit/kit.ts";

const labOpenInput = Type.Object({
	labId: Type.String({ minLength: 1, description: "The lab's id, from the lesson plan's labs (for example gl-pipeline)." }),
	scenario: Type.Optional(Type.String({ description: "A scenario id from the plan, when the step names one." })),
});

/** lab_open: puts a stored lab in the chat. Instant, no model call; the chat keeps only the id and version. */
export function labOpenTools(): Record<string, AgentTool<any>> {
	return {
		lab_open: {
			name: "lab_open",
			label: "lab_open",
			description: "Show a prepared interactive lab from the library in the lesson (the id and scenario come from the lesson plan). It appears at once; the learner works in it and what they do comes back to you with their next message. Do not describe its controls: it explains itself. If the id is unknown, use the plan's fallback instead.",
			parameters: labOpenInput,
			execute: serverExecute("lab_open", labOpenInput, async ({ labId, scenario }) => {
				const meta = readLabMeta(labId);
				if (!meta?.truthPassed) return { text: `No prepared lab "${labId}" is available${listLabs().length ? ` (available: ${listLabs().map((l) => l.id).join(", ")})` : ""}. Use the step's fallback instead.`, details: { ok: false } };
				const details: LabOpenDetails = { labId, version: meta.version ?? 1, title: meta.title ?? labId, ...(scenario ? { scenario } : {}) };
				return { text: `Shown to the learner: the lab "${details.title}"${scenario ? ` (scenario ${scenario})` : ""}.`, details };
			}),
		},
	};
}
