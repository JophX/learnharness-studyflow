/**
 * The tools the five moves need (docs/design/opening-policy.md, item 9), in every chat kind that talks with the learner: the
 * course map (orient), the scoped probe (find out their level), create_course (plan a course of their own). One builder, so a
 * chat kind can never be missing one by accident (12 Nov: create_course was missing in lesson chats).
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { courseMapTools, type CourseMapContext } from "./course-map.ts";
import { probeNextTool } from "./probe.ts";
import { workspaceTools, type CreateCourse } from "./workspace.ts";

export interface MoveWiring {
	/** The scoped probe_next for this chat (absent: the chat already has the course check's own, or tests). */
	probeNext?: Parameters<typeof probeNextTool>[0];
	courseMap?: CourseMapContext;
	createCourse?: CreateCourse;
	renameSession?: (title: string) => void;
}

/** course_map, probe_next and create_course (with the workspace tool it lives in), as far as the wiring provides them. */
export function moveTools(w: MoveWiring): Record<string, AgentTool<any>> {
	return {
		...(w.courseMap ? courseMapTools(w.courseMap) : {}),
		...(w.probeNext ? probeNextTool(w.probeNext) : {}),
		...(w.createCourse ? workspaceTools({ createCourse: w.createCourse, ...(w.renameSession ? { renameSession: w.renameSession } : {}) }) : {}),
	};
}
