/**
 * Lab events at work (docs/LESSON_ARCHITECTURE.md 5.5): the trace the teacher reads on its next turn, and the evidence a
 * graded gate answer leaves on the step's skills. Neither starts a turn; only the frame's gate message does.
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LabEvent } from "../core/lab-kit/kit.ts";
import { gradeGate, labTrace } from "../core/lab-trace.ts";
import { readLabSpec } from "../store/lab-library.ts";
import { readLabEvents } from "../store/lab-events.ts";
import { observe } from "../store/observe.ts";
import { runbookFor } from "./runbook-context.ts";

/** "In the lab" text for a chat's step card (events since the step began): at most 3 lines joined, or undefined when the learner has done nothing there. */
export function labTraceFor(chatId: string, since?: string): string | undefined {
	const from = since ? Date.parse(since) : NaN;
	const lines = labTrace(readLabEvents(chatId, 200).filter((e) => !(from > 0) || e.t >= from));
	return lines.length ? lines.join(" | ") : undefined;
}

/** Grades each gate answer the spec settles and records it on the skills of the chat's current step. Returns how many were recorded. */
export function recordGateEvidence(chat: Pick<ChatRecord, "folder" | "lesson" | "runbook">, events: readonly LabEvent[]): number {
	const gates = events.filter((e) => e.kind === "gate");
	if (!gates.length || !chat.folder) return 0;
	const rb = runbookFor(chat);
	const at = chat.runbook?.at ?? rb?.steps[0]?.id;
	const skills = rb?.steps.find((s) => s.id === at)?.skills ?? [];
	if (!skills.length) return 0;
	let n = 0;
	for (const g of gates) {
		const correct = gradeGate(readLabSpec(g.lab) ?? undefined, String(g.gate), String(g.value));
		if (correct === null) continue;
		// One answer, one ledger line through the door, on every skill of the step.
		observe({ source: "lab", item: `lab:${g.lab}:${g.gate}`, correct, kind: "free", at: new Date(g.t).toISOString(), folder: chat.folder, targets: skills.map((s) => ({ folder: chat.folder!, unit: s, role: "primary" as const, weight: 1 })) });
		n++;
	}
	return n;
}
