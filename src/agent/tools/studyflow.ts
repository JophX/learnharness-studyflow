/**
 * The one general bridge to StudyFlow (the learner's planner): the assistant acts on StudyFlow the way StudyFlow's own
 * screens do, with no per-action tool and no hand-written list of action names. What exists is whatever StudyFlow says it
 * has (its catalog, served by StudyFlow itself), so a new StudyFlow action is usable here with no app change.
 *   studyflow          {action, params}: run a catalogued read or write; admin and destructive actions are refused by class
 *   studyflow_actions  the catalog: every action with its kind and parameter names
 *   studyflow_undo     revert the newest change made through this bridge in this chat (or one the learner names)
 * The server side (src/server/studyflow-actions.ts) injects the bridge; this layer imports none of it.
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";

export interface StudyflowBridge {
	/** The catalog as compact text, one action per line (name, kind, params), with where it came from. */
	catalog(): Promise<string>;
	/** Run one action. Resolves to what happened (and the undo); throws a plain reason when refused or failed. */
	run(action: string, params: Record<string, string | number | boolean>): Promise<string>;
	/** Revert the newest change made through run in this chat, or the one whose title holds `which` (the learner named it). */
	undo(which?: string): Promise<string>;
	/** Mark the open StudyFlow item the learner's words name as done. Never guesses: several fits or none come back as a question to ask. */
	markDone?(what: string): Promise<string>;
}

const runIn = Type.Object({
	action: Type.String({ minLength: 1, description: "A StudyFlow action name from studyflow_actions" }),
	params: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), { description: "The action's parameters, by the names studyflow_actions lists" })),
});
const none = Type.Object({});
const doneIn = Type.Object({ what: Type.String({ minLength: 1, description: "The learner's own words for the item (\"the paper\", \"assignment 2\", \"the CG project\")" }) });
const undoIn = Type.Object({
	which: Type.Optional(Type.String({ description: "Only when the learner names an earlier change: words from its title. Left out, the newest change in this chat is undone." })),
});

/**
 * The bridge's own ceiling: a write that replans may take 90 s, and when its answer is lost the server reads StudyFlow back
 * (3 reads over ~20 s), sends it once more only when it verifiably did not land, and reads again: bounded, never a loop.
 */
export const STUDYFLOW_TOOL_TIMEOUT_MS = 330_000;

export function studyflowTools(bridge: StudyflowBridge): Record<string, AgentTool<any>> {
	return {
		studyflow: {
			name: "studyflow", label: "studyflow",
			description: "Act on the learner's StudyFlow (their planner) at once. The answer is checked against StudyFlow itself (read back after the write, also after a timeout) and says what StudyFlow did: done or not, what it replanned, what still overlaps. Tell the learner exactly that, plainly; never guess, never send them to check. Run any action studyflow_actions lists as read or write: read first (calendar_range and course_info give block and task ids; get_cockpit_state with a date range, get_progress for past study) to find the ids, then write. Admin and destructive actions (delete, wipe, replan, settings) are refused: the learner does those in StudyFlow. Change one field with a field-level action (update_task, edit_block, move_block...), never by rewriting a whole item; whole-item writes are previewed and refused if they would remove anything. Use the learner's words to find the item; never guess an id or ask for one.",
			parameters: runIn,
			execute: serverExecute("studyflow", runIn, (i) => bridge.run(i.action, i.params ?? {}), { timeoutMs: STUDYFLOW_TOOL_TIMEOUT_MS }),
		},
		studyflow_actions: {
			name: "studyflow_actions", label: "studyflow_actions",
			description: "How StudyFlow works (its scheduler, replans, statuses, kinds of items) and what it can do right now: every action with its kind, parameters and side effects. Read it before using studyflow for something you have not done this session.",
			parameters: none,
			execute: serverExecute("studyflow_actions", none, () => bridge.catalog()),
		},
		...(bridge.markDone ? { studyflow_done: {
			name: "studyflow_done", label: "studyflow_done",
			description: "The learner says a piece of their StudyFlow work is finished, handed in or approved: mark it done in StudyFlow now. Pass their words for it; the app finds the open item. If it answers that several items fit or none does, ask the learner ONE short question and call again with their answer. Say plainly what was marked.",
			parameters: doneIn,
			execute: serverExecute("studyflow_done", doneIn, (i) => bridge.markDone!(i.what), { timeoutMs: STUDYFLOW_TOOL_TIMEOUT_MS }),
		} as AgentTool<any> } : {}),
		studyflow_undo: {
			name: "studyflow_undo", label: "studyflow_undo",
			description: "Undo the newest change made to StudyFlow through the studyflow tool in this chat, when the learner asks to take it back.",
			parameters: undoIn,
			execute: serverExecute("studyflow_undo", undoIn, (i) => bridge.undo(i.which?.trim() || undefined)),
		},
	};
}
