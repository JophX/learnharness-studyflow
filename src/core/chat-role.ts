/**
 * Which agent a chat's next turn builds (docs/design/opening-policy.md, item 3). Read from the record, never from a marker:
 * until 12 Nov a chat started inside a course, on a purpose or from start_studying was born with a synthetic probe_done
 * ("Started inside a folder: no probe"), so the teacher ran from turn one and nothing ever found out the learner's level. That
 * marker is gone. A chat in a course or on a topic is a real start: the teacher runs from its first turn and finds out what the
 * next decision turns on itself (probe_next), from the facts in its State block.
 *
 * The prober runs only for a chat that is a probe: the course check (purpose "course-probe", setup's "Create the plan") until its
 * probe_done concludes, and a chat with no target at all (no course, purpose, lesson or plan: the upstream entry probe). Pure.
 */
import { hasProbeDone, type LhMessage } from "./native-messages.ts";

export type ChatAgent = "practice" | "companion" | "prober" | "teacher";

export interface RoleRecord {
	kind?: string;
	purpose?: string;
	folder?: string | null;
	lesson?: string;
	planLesson?: string;
	catchUp?: unknown;
	runbook?: unknown;
	messages: readonly LhMessage[];
}

/** True when the chat has something to teach toward: a course, a purpose, a lesson, a plan id, a catch-up or a plan. */
export const hasTarget = (r: Omit<RoleRecord, "messages">): boolean => Boolean(r.folder || r.purpose || r.lesson || r.planLesson || r.catchUp || r.runbook);

/** The agent for this record's next turn. A concluded probe_done (a real one, or an old record's folder-entry pair) is the teacher. */
export function chatAgent(r: RoleRecord): ChatAgent {
	if (r.kind === "practice") return "practice";
	if (r.kind === "companion") return "companion";
	if (hasProbeDone(r.messages)) return "teacher";
	if (r.purpose === "course-probe") return "prober";
	return hasTarget(r) ? "teacher" : "prober";
}
