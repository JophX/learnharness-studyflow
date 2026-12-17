import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { TaskCardDetails } from "../../core/task-card.ts";

export { taskAnswerText, type TaskCardDetails } from "../../core/task-card.ts";

const taskInput = Type.Object({
	kind: Type.Union([Type.Literal("run"), Type.Literal("look"), Type.Literal("web")], { description: "run: build or run something on their machine. look: open a file or folder of theirs. web: open a page." }),
	title: Type.String({ minLength: 1, maxLength: 80, description: "What this is, in a few words (Build and run the triangle)." }),
	command: Type.Optional(Type.String({ maxLength: 600, description: "kind run: the exact command(s), from the lesson plan's evidence, never invented." })),
	path: Type.Optional(Type.String({ maxLength: 400, description: "kind run: the folder to run it in. kind look: the file or folder to open." })),
	url: Type.Optional(Type.String({ maxLength: 400, description: "kind web: the exact address, from the plan." })),
	lookFor: Type.String({ minLength: 1, maxLength: 400, description: "What to look for in the result, in one or two sentences." }),
	predictFirst: Type.Optional(Type.String({ maxLength: 300, description: "A guess to make before they run it. Never gives the answer away." })),
});

/** Commands that destroy files or reach beyond the lesson are never put on a card. */
const DANGEROUS = /\b(rm\s+-[a-z]*r|rmdir|del\s|erase\s|format\s|mkfs|dd\s+if=|shutdown|reg\s+delete|sudo|chmod\s+-R|curl[^|\n]*\|\s*(ba)?sh|iwr[^|\n]*\|\s*iex)/i;

/** task: a card for something the learner does outside the app. Instant, no model call; their pasted answer comes back as their next message. */
export function taskCardTools(): Record<string, AgentTool<any>> {
	return {
		task: {
			name: "task",
			label: "task",
			description: "Give the learner something to do on their own machine or in a page: the exact command to build or run, or a file to open, or an address, with what to look for and a box where they paste what they got. Use it for a plan step whose activity runs on their machine (place machine, with a command from the evidence), instead of describing the command in chat. Say one line in chat; the card carries the rest. Their pasted output arrives as their next message: judge it against the step's good and poor results, and for a file you may read it yourself when file access allows.",
			parameters: taskInput,
			execute: serverExecute("task", taskInput, async (a) => {
				const bad = (error: string) => ({ text: `${error} Say the step in chat instead.`, details: { ok: false, kind: a.kind, title: a.title, lookFor: a.lookFor, error } satisfies TaskCardDetails });
				if (a.kind === "run" && !a.command?.trim()) return bad("A run card needs the exact command.");
				if (a.kind === "look" && !a.path?.trim()) return bad("A look card needs the path to open.");
				if (a.kind === "web" && !/^https?:\/\/\S+$/i.test(a.url?.trim() ?? "")) return bad("A web card needs an http(s) address.");
				if (a.command && DANGEROUS.test(a.command)) return bad("That command deletes or reaches beyond the lesson, so it is never put on a card.");
				const details: TaskCardDetails = { ok: true, kind: a.kind, title: a.title, lookFor: a.lookFor.trim(), ...(a.command?.trim() ? { command: a.command.trim() } : {}), ...(a.path?.trim() ? { path: a.path.trim() } : {}), ...(a.url?.trim() ? { url: a.url.trim() } : {}), ...(a.predictFirst?.trim() ? { predictFirst: a.predictFirst.trim() } : {}) };
				return { text: `Shown to the learner: a card "${a.title}" with ${a.kind === "run" ? "the command" : a.kind === "look" ? "the path" : "the address"} and a box for what they got. Wait for their answer and judge it.`, details };
			}),
		},
	};
}
