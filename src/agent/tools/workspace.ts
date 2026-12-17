/**
 * The workspace family (8 Nov 2026), for every learner-facing agent: the assistant changes the learner's own setup
 * when they ask, like Claude Code changes its own settings, instead of sending them hunting. Renaming a folder keeps
 * its slug, so its sessions, files, plan and calendar link stay with it (store/folders.ts slugForTitle resolves the new
 * title everywhere). Moving this session into a folder stays folder_file's job.
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { listFolders, updateFolderMeta } from "../../store/folders.ts";

const workspaceInput = Type.Object({
	action: Type.Union([Type.Literal("rename_folder"), Type.Literal("rename_session")], { description: "rename_folder: give a folder or course a new name. rename_session: give this session a new title." }),
	folder: Type.Optional(Type.String({ description: "rename_folder: the folder's current title (or its slug)." })),
	title: Type.String({ minLength: 1, description: "The new name." }),
});

const courseInput = Type.Object({
	topic: Type.String({ minLength: 1, maxLength: 120, description: "What the course is about, as a short name the learner would give it (\"Ray tracing\", \"Bayesian statistics\")." }),
	focus: Type.Optional(Type.String({ description: "What the learner wants from it, taken from this conversation: the angle, what they already know, what they got stuck on. Their words, not a summary of the topic." })),
});

/** Makes a course of the learner's own on a topic from this conversation (src/server/course-setup/topic-course.ts); resolves to the words for the reply, with the link. */
export type CreateCourse = (spec: { topic: string; focus?: string }) => Promise<{ text: string } | { error: string }>;

export function workspaceTools(opts: { renameSession?: (title: string) => void; renameCourse?: (code: string, name: string) => Promise<string>; createCourse?: CreateCourse } = {}): Record<string, AgentTool<any>> {
	return {
		...(opts.createCourse ? {
			create_course: {
				name: "create_course",
				label: "create_course",
				description: "Create a course on a topic for the learner, right now, when they ask for one (\"make a course on this\", \"I want to go deeper and have a course on just that\"). It becomes a course of their own with a lesson plan written from the topic and what they said here, and no files are needed. It takes a few minutes to write; the learner sees it being planned on the course page and the first lesson is there when it is done. Put the link it returns in your reply on its own line. Never tell the learner to press a button in the sidebar for this; you do it. A failure says what happened: tell them in those words.",
				parameters: courseInput,
				execute: serverExecute("create_course", courseInput, async ({ topic, focus }): Promise<string> => {
					const r = await opts.createCourse!({ topic, ...(focus ? { focus } : {}) });
					if ("error" in r) throw new Error(r.error);
					return r.text;
				}),
			} as AgentTool<any>,
		} : {}),
		workspace: {
			name: "workspace",
			label: "workspace",
			description: "Change the learner's workspace when they ask: rename a folder or course (its sessions, files and plan stay with it; a course linked to StudyFlow is renamed in StudyFlow, and this tool says so), or rename this session. Say plainly what changed.",
			parameters: workspaceInput,
			execute: serverExecute("workspace", workspaceInput, async ({ action, folder, title }): Promise<string> => {
				const name = title.trim();
				if (action === "rename_session") {
					if (!opts.renameSession) throw new Error("This session cannot be renamed from here; the learner can rename it from the session's rename control in the sidebar.");
					opts.renameSession(name);
					return `This session is now called "${name}".`;
				}
				const from = (folder ?? "").trim();
				const known = listFolders();
				const target = known.find((f) => f.title.toLowerCase() === from.toLowerCase() || f.slug === from.toLowerCase());
				if (!target) return `No folder called "${from}". Folders: ${known.map((f) => f.title).join(", ") || "none"}.`;
				// StudyFlow owns a linked course's name; this side only follows it (studyflow.ts syncCourseRenames). Renaming it
				// here would split the two names for good (8 Nov 2026: MB renamed MR here while StudyFlow kept MB).
				if (target.studyflowCourse && opts.renameCourse) return opts.renameCourse(target.studyflowCode ?? target.studyflowCourse, name);
				if (target.studyflowCourse) return `Not renamed: "${target.title}" is the StudyFlow course "${target.studyflowCourse}", and StudyFlow owns its name. Rename the course in StudyFlow; it follows here on the next sync, with its sessions, files and plan.`;
				const clash = known.find((f) => f.slug !== target.slug && f.title.toLowerCase() === name.toLowerCase());
				if (clash) return `Not renamed: a folder called "${clash.title}" already exists.`;
				updateFolderMeta(target.slug, { title: name });
				return `"${target.title}" is now called "${name}".`;
			}),
		},
	};
}
