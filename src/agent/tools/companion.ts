/**
 * The companion's tools (docs/design/COMPANION_CHAT.md): three reads of the learner's calendar, courses and concepts,
 * and the link it offers. The data comes through an injected context, so the agent layer imports no server module.
 * The reads are read-only; writing to StudyFlow is the studyflow bridge (tools/studyflow.ts), present only when it is connected.
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { LinkSpec } from "../../core/companion.ts";
import { memoryTools } from "./memory.ts";
import { workspaceTools } from "./workspace.ts";
import { moveTools } from "./moves.ts";
import { todayTools, type CompanionTodayContext } from "./companion-today.ts";
import { studyflowTools, type StudyflowBridge } from "./studyflow.ts";
import { startStudyingTools, type StartStudying } from "./start-studying.ts";

export interface CompanionToolContext {
	calendar: (from: string, to: string) => Promise<string>;
	course: (name: string) => Promise<string>;
	concept: (name: string) => string;
	/** Looks up what the app holds on the learner's courses and past (documents, earlier sessions, StudyFlow titles): search, or read one page. Absent in tests that do not need it. */
	lookup?: (ask: { query?: string; course?: string; doc?: string; page?: number }) => Promise<string>;
	link: (spec: LinkSpec) => Promise<{ markdown: string } | { error: string }>;
	/** What the Today page shows (review due, study next, reading, bridges, readiness); absent in tests that do not need it. */
	today?: CompanionTodayContext;
	/** Binds this conversation to what the learner chose to study (src/server/start-studying.ts); absent in tests that do not need it. */
	start?: StartStudying;
	/** Makes a course of the learner's own on a topic (the workspace tool's create_course); absent in tests that do not need it. */
	createCourse?: import("./workspace.ts").CreateCourse;
	/** Renames this conversation (the workspace tool); absent in tests that do not need it. */
	renameSession?: (title: string) => void;
	/** The general StudyFlow bridge (reads and writes by StudyFlow's own catalog); absent when StudyFlow is not connected. */
	studyflow?: StudyflowBridge;
	/** Renames a linked course through StudyFlow, which owns its name. */
	renameCourse?: (code: string, name: string) => Promise<string>;
	/** The move tools (tools/moves.ts): course_map and the scoped probe_next, for a course they name. */
	moves?: import("./moves.ts").MoveWiring;
}

const date = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "YYYY-MM-DD" });
const rangeIn = Type.Object({ from: date, to: date });
const courseIn = Type.Object({ course: Type.String({ minLength: 1, description: "Course name, code or folder as written in your context" }) });
const conceptIn = Type.Object({ name: Type.String({ minLength: 1 }) });
const linkIn = Type.Object({
	kind: Type.Union(["course", "study", "catch-up", "concept", "path", "review", "today"].map((k) => Type.Literal(k)), { description: "course: the course page. study: start the next lesson of a course (give block to tie it to a calendar block). catch-up: catch up on a missed block (needs block). concept: a concept's page. path: a learning path to a concept. review: the review queue. today: the Today page." }),
	label: Type.String({ minLength: 1, maxLength: 60, description: "What the button says, e.g. \"Catch up on Tuesday's Algorithms block\"" }),
	course: Type.Optional(Type.String()),
	name: Type.Optional(Type.String({ description: "The concept, for concept and path" })),
	block: Type.Optional(Type.String({ description: "A calendar block id from your context or calendar_range" })),
	minutes: Type.Optional(Type.Integer({ minimum: 10, maximum: 120 })),
});

/** The reads of the learner's plan and state; the companion and the teacher (mid-lesson) share this one registration. */
export type CompanionReads = Pick<CompanionToolContext, "calendar" | "course" | "today" | "lookup">;

const lookUpIn = Type.Object({
	query: Type.Optional(Type.String({ minLength: 1, description: "What you want to know, in your own words or the course's" })),
	course: Type.Optional(Type.String({ description: "Course name, code or folder as written in your context; leave out to search everything" })),
	doc: Type.Optional(Type.String({ description: "To read one page whole: a document's title (or part of it) or its id from an earlier result" })),
	page: Type.Optional(Type.Integer({ minimum: 1, description: "The page of doc to read" })),
});

export function companionReadTools(ctx: CompanionReads): Record<string, AgentTool<any>> {
	return {
		calendar_range: {
			name: "calendar_range", label: "calendar_range",
			description: "The learner's calendar between two dates (at most 31 days), each block done or missed.",
			parameters: rangeIn,
			execute: serverExecute("calendar_range", rangeIn, (i) => ctx.calendar(i.from, i.to)),
		},
		course_info: {
			name: "course_info", label: "course_info",
			description: "One course: lesson plan and progress, open work, calendar blocks, what is shaky.",
			parameters: courseIn,
			execute: serverExecute("course_info", courseIn, (i) => ctx.course(i.course)),
		},
		...(ctx.lookup ? {
			look_up: {
				name: "look_up", label: "look_up",
				description: "Search everything the app holds on the learner's courses and past in one call: the course documents (lecture slides, assignment briefs, old exams), earlier sessions, what they told you, and StudyFlow's task titles. Use it before you say you cannot see, do not know or cannot remember anything about a course, an assignment, a lecture, a deadline, an exam or what they did earlier. Pass query (and course to narrow to one), or doc and page to read one page whole. Returns the best matches with their text and where each was found. Only when it finds nothing may you say you could not find it, and then say what it looked in.",
				parameters: lookUpIn,
				execute: serverExecute("look_up", lookUpIn, (i) => ctx.lookup!(i)),
			} as AgentTool<any>,
		} : {}),
		...(ctx.today ? todayTools(ctx.today) : {}),
	};
}

export function companionTools(ctx: CompanionToolContext): Record<string, AgentTool<any>> {
	const { calendar_range, course_info, ...today } = companionReadTools(ctx);
	return {
		calendar_range: calendar_range!,
		course_info: course_info!,
		concept_state: {
			name: "concept_state",
			label: "concept_state",
			description: "How well the learner holds one concept: its state, review card, what is fading and where it was taught.",
			parameters: conceptIn,
			execute: serverExecute("concept_state", conceptIn, (i) => ctx.concept(i.name)),
		},
		...memoryTools(),
		...workspaceTools({ ...(ctx.renameSession ? { renameSession: ctx.renameSession } : {}), ...(ctx.renameCourse ? { renameCourse: ctx.renameCourse } : {}), ...(ctx.createCourse ? { createCourse: ctx.createCourse } : {}) }),
		...(ctx.studyflow ? studyflowTools(ctx.studyflow) : {}),
		...today,
		...(ctx.start ? startStudyingTools(ctx.start) : {}),
		...moveTools({ ...(ctx.moves?.courseMap ? { courseMap: ctx.moves.courseMap } : {}), ...(ctx.moves?.probeNext ? { probeNext: ctx.moves.probeNext } : {}) }),
		app_link: {
			name: "app_link", label: "app_link",
			description: "Makes a button the learner can press to go somewhere in the app. Returns a markdown link: put it in your reply exactly as returned, on its own line. A failure says what to fix.",
			parameters: linkIn,
			execute: serverExecute("app_link", linkIn, async (i) => {
				const r = await ctx.link(i as LinkSpec);
				if ("error" in r) throw new Error(r.error);
				return r.markdown;
			}),
		},
	};
}
