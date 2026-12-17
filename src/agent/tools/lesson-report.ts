import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, serverExecute } from "../tool-execute.ts";
import type { ChatStore } from "../../core/ports.ts";
import { catchUpItemOf, type StillToDoItem } from "../../core/catch-up.ts";
import type { LessonReport } from "../../core/lesson-report.ts";
import { getFolder, getPlan } from "../../store/folders.ts";
import { recordBridgeOutcome } from "../../store/bridges.ts";
import { saveLessonReport } from "../../store/learner.ts";

/**
 * The lesson report (E04): filed once when a lesson ends. It is the durable record of what the lesson showed, and its
 * `bridges` field is where E11 hears about graded bridges. Only the teacher has it.
 */
const input = Type.Object({
	skills: Type.Array(Type.Object({
		skill: Type.String({ minLength: 1, description: "The skill id of the course (m4.k3) when it has a plan." }),
		evidence: Type.String({ minLength: 1, description: "What they did or said that shows it." }),
		held: Type.Union([Type.Literal("solid"), Type.Literal("shaky")], { description: "Narrative only. Verdicts go through the evidence tool." }),
	}), { description: "What the lesson showed they can do, each with its evidence." }),
	misconceptions: Type.Array(Type.Object({ said: Type.String({ minLength: 1 }), concept: Type.Optional(Type.String()) }), { description: "Wrong pictures still open at the end, in their words." }),
	interest: Type.Optional(Type.String({ description: "Signs of what they want more of." })),
	pace: Type.Union([Type.Literal("slow"), Type.Literal("steady"), Type.Literal("fast")]),
	words: Type.Array(Type.Object({ said: Type.String({ minLength: 1 }), concept: Type.Optional(Type.String()) }), { description: "Notable phrasings of theirs worth using later." }),
	stillToDo: Type.Optional(Type.Array(Type.Object({
		topic: Type.String({ minLength: 1, description: "A part of the item (lecture, lab, reading, piece of work...) there was no time for." }),
		minutes: Type.Number({ minimum: 1, maximum: 240, description: "Estimated minutes to learn it." }),
		importance: Type.Integer({ minimum: 1, description: "Rank by exam importance: 1 is the most important." }),
	}), { description: "Catch-up sessions only: the parts of the item not covered, ranked by exam importance, each with estimated minutes. Saved on the session so a later sync can make work of it." })),
	bridges: Type.Optional(Type.Array(Type.Object({
		concept: Type.String({ minLength: 1, description: "The old concept the bridge needed." }),
		via: Type.Optional(Type.String({ description: "Today's concept it was tied to." })),
		outcome: Type.Union([Type.Literal("success"), Type.Literal("hinted"), Type.Literal("failed"), Type.Literal("mention")], { description: "success: they used it unprompted. hinted: only after a hint. failed: they could not. mention: you only said it; it earns nothing." }),
	}), { description: "Each bridge to an old concept this lesson, and how their use of it went. Only an answer of theirs that needed the old concept counts; saying it yourself is a mention." })),
});

export function lessonReportTools(ctx: { chatId: string; chatStore: Pick<ChatStore, "getChat"> & Partial<Pick<ChatStore, "patchChat">>; lessonEnded?: (folder: string, lesson: string) => void }): Record<string, AgentTool<any>> {
	const run = serverExecute("lesson_report", input, async (r): Promise<string> => {
		const chat = ctx.chatStore.getChat(ctx.chatId);
		const lesson = chat?.folder && chat.lesson ? getFolder(chat.folder)?.lessons.find((l) => l.id === chat.lesson) : undefined;
		const bridges = r.bridges ?? [];
		const title = lesson?.title ?? chat?.title;
		const report: LessonReport = {
			at: new Date().toISOString(), chatId: ctx.chatId,
			...(chat?.folder ? { folder: chat.folder } : {}), ...(chat?.lesson ? { lesson: chat.lesson } : {}), ...(title ? { title } : {}),
			skills: r.skills, misconceptions: r.misconceptions, ...(r.interest ? { interest: r.interest } : {}), pace: r.pace, words: r.words, bridges,
		};
		const todo: StillToDoItem[] = (r.stillToDo ?? []).map((s) => ({ topic: s.topic.trim(), minutes: Math.round(s.minutes), importance: s.importance })).filter((s) => s.topic).sort((a, b) => a.importance - b.importance);
		if (chat?.catchUp) {
			report.item = catchUpItemOf(chat.catchUp);
			if (todo.length) {
				report.stillToDo = todo;
				ctx.chatStore.patchChat?.(ctx.chatId, { catchUp: { ...chat.catchUp, stillToDo: todo, stillToDoAt: report.at } });
			}
		}
		saveLessonReport(report);
		const applied: string[] = [];
		for (const b of bridges) {
			const line = await recordBridgeOutcome({ concept: b.concept, ...(b.via ? { via: b.via } : {}), outcome: b.outcome, chatId: ctx.chatId });
			applied.push(`${line.concept}: ${line.applied === "none" ? "no change" : line.applied === "credit" ? "partly refreshed" : "marked for review"}`);
		}
		// The next lesson's plan is prepared now, while this lesson is freshest (fire and forget; it never fails the report).
		if (chat?.folder && chat.lesson) { try { ctx.lessonEnded?.(chat.folder, chat.lesson); } catch { /* the report is saved */ } }
		return `Report saved.${applied.length ? ` Bridges: ${applied.join("; ")}.` : ""}`;
	});
	return {
		lesson_report: {
			name: "lesson_report",
			label: "lesson_report",
			description: "File the report for this lesson when it ends, before course_mark: what it showed they can do (with evidence), misconceptions still open, interest, pace, notable words, and how each bridge to an old concept went. The next lesson opens from it.",
			parameters: input,
			execute: async (id, params, signal) => {
				const p = params as { skills?: unknown[] };
				if (!p.skills?.length) return invalidInputResult("lesson_report", ["skills is empty: a report says what the lesson showed, with evidence. If they showed nothing, the lesson is not over."]);
				// U02a: `held` is narrative, not a verdict; when the course has a plan its skill ids must be real ones, so the report points at real units.
				const folder = ctx.chatStore.getChat(ctx.chatId)?.folder;
				const plan = folder ? getPlan(folder) : null;
				if (plan) {
					const ids = plan.modules.flatMap((m) => m.skills.map((s) => s.id));
					const unknown = (p.skills as { skill?: string }[]).map((s) => s.skill ?? "").filter((s) => !ids.includes(s));
					if (unknown.length) return invalidInputResult("lesson_report", [`skills names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} not in this course. Use skill ids: ${ids.slice(0, 40).join(", ")}${ids.length > 40 ? ", ..." : ""}. Judged answers go through the evidence tool; this report is the narrative.`]);
				}
				return run(id, params, signal);
			},
		},
	};
}
