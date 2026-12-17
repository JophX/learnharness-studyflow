import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { PROMPTS_OVERRIDE_DIR } from "../../../config.ts";
import type { ChatStore } from "../../core/ports.ts";
import { ensureFolder, findCourseFolder, getFolder, isCourseFolder, listFolders, markLesson, slugForTitle } from "../../store/folders.ts";
import { recordCourseClaims } from "../../store/know-check.ts";
import { workspaceTools } from "./workspace.ts";
import { coursePlanTools } from "./course-plan.ts";
import { addLink, conceptList, connectionsFor, noteVerdicts, settleLater } from "../../store/concepts.ts";
import { packForSession } from "../../store/pack-input.ts";
import { conceptIndex, remembered } from "../../server/learner-model.ts";
import { answerKey, observe } from "../../store/observe.ts";
import { answeredQuestion, noteRows } from "../../core/note-rows.ts";
import { appendFeedback } from "../../store/feedback.ts";
import { claimConcept } from "../../store/self-report.ts";
import { profileBlock } from "../../core/profile.ts";
import { getProfile } from "../../store/learner.ts";
import { coreNotes, preferencesBlock } from "../../store/learner-memory.ts";
import { historyEntries } from "../../store/learner-history.ts";
import { recallAll, retrievedContext } from "../../store/learner-facts.ts";
import { appendMindNote } from "../../store/mind-notes.ts";
import { NOTES_CAVEAT } from "../../core/learner-recall.ts";

/**
 * How the learner thinks, and the course they are on. The knowledge graph
 * records true statements about the world with no learner references; these
 * tools record the other half, the learner's own words, analogies and links,
 * so every later lesson in any session can build on them. Plain files under
 * the data folder, readable and editable by the learner:
 *   mind notes            one note per line, oldest first (store/mind-notes.ts writes them)
 *   courses/<slug>.json   one folder (store/folders.ts)
 * Parameters are flat strings on purpose: models sometimes write arrays as
 * malformed JSON.
 */
const DATA_ROOT = path.dirname(PROMPTS_OVERRIDE_DIR);
const CHATS = path.join(DATA_ROOT, "chats");
const MAX_NOTES = 300;
const MAX_ANSWERS = 80;

/** Every answer the learner gave, word for word, from the saved sessions:
 *  capture must not depend on the model remembering to call mind_note. */
function pastAnswers(): string[] {
	if (!fs.existsSync(CHATS)) return [];
	const rows: { at: string; line: string }[] = [];
	for (const file of fs.readdirSync(CHATS).filter((f) => f.endsWith(".json"))) {
		let chat: { title?: string; createdAt?: string; messages?: { role?: string; content?: unknown }[] };
		try { chat = JSON.parse(fs.readFileSync(path.join(CHATS, file), "utf8")); } catch { continue; }
		(chat.messages ?? []).forEach((m, i) => {
			if (m.role !== "toolResult" || !Array.isArray(m.content)) return;
			for (const part of m.content as { text?: string }[]) {
				let r: { kind?: string; text?: string; thinking?: string; thinkingWhileReading?: string };
				try { r = JSON.parse(part.text ?? ""); } catch { continue; }
				const said = [r.text, r.thinking, r.thinkingWhileReading].filter(Boolean).join(" / ");
				if (r.kind && said) rows.push({ at: `${chat.createdAt ?? ""}#${String(i).padStart(5, "0")}`, line: `(${chat.title ?? "session"}) "${said}"` });
			}
		});
	}
	return rows.sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_ANSWERS).map((r) => r.line);
}

const noteInput = Type.Object({
	kind: Type.Union([
		Type.Literal("analogy"),
		Type.Literal("framing"),
		Type.Literal("known"),
		Type.Literal("link"),
		Type.Literal("clicked"),
		Type.Literal("misconception"),
		Type.Literal("feedback"),
	], { description: "feedback: a complaint, wish or comment about this app, this session or how you teach (\"it doesn't know where I am\", \"why page numbers\", \"too fast\"). It is NOT about the subject: it is never evidence about a concept, so never use misconception for it. analogy: a comparison they made. framing: how they put something. known: something they already understand or have done, including what they say they know or work with (\"I work with RL\"). link: a connection they drew between two ideas. clicked: what made an idea land. misconception: a wrong picture they hold, until it is repaired." }),
	said: Type.String({ minLength: 1, description: "Their words, verbatim, lightly cleaned of dictation noise. Never your paraphrase." }),
	means: Type.String({ minLength: 1, description: "One sentence: what this shows about how they think, and how far it is accurate." }),
	concepts: Type.String({ description: "The ideas this touches, as short plain names separated by commas, so a later lesson on any of them can find it." }),
	topic: Type.String({ description: "The subject being studied when they said it." }),
	solid: Type.Optional(Type.String({ description: "After a question: the concepts from `concepts` they really hold, separated by commas. This is what the concept map and the review questions go by. Judge each concept on its own: one verdict is never spread over a list." })),
	shaky: Type.Optional(Type.String({ description: "The concepts from `concepts` they got wrong, missed, or said themselves they are unsure of (\"I'm shaky on the TLB\"), separated by commas. Whatever the learner calls shaky goes here, never in solid. Leave a concept out of both when this answer did not test it." })),
	course: Type.Optional(Type.String({ description: "Only when what they said is about ANOTHER of their courses than this chat's (\"that course, I'm getting a 5 ... only the error analysis is fuzzy\"): that course, as written in your context. It is kept on that course's ideas as what they said, never as shown. Put the course's own name in `concepts` when they spoke of the whole course." })),
});

const readInput = Type.Object({
	all: Type.Optional(Type.Boolean({ description: "True for the whole record instead of this session's slice." })),
	recall: Type.Optional(Type.String({ description: "Words to search ALL remembered facts about the learner and ALL earlier chats for (\"what did we say about ROS\", \"their exam\", \"the friend they study with\"). Use it when the conversation goes back to something that is not in the memory you were given." })),
});

const MIN_QUESTIONS = 4;
const answeredQuestions = (messages: readonly { role?: string; toolName?: string; isError?: boolean }[]) =>
	messages.filter((m) => m.role === "toolResult" && !m.isError && (m.toolName === "explain" || m.toolName === "quiz")).length;

const conceptsInput = Type.Object({
	concepts: Type.String({ description: "Short plain names separated by commas. Reuse names already in use for the same idea." }),
});
const linkInput = Type.Object({
	a: Type.String({ minLength: 1 }),
	b: Type.String({ minLength: 1 }),
	how: Type.String({ minLength: 1, description: "One sentence: the exact correspondence, and how far it holds. Only true connections." }),
	type: Type.Optional(Type.Union([
		Type.Literal("prerequisite"),
		Type.Literal("same-as"),
		Type.Literal("contrast"),
		Type.Literal("application"),
		Type.Literal("part-of"),
		Type.Literal("related"),
	], { description: "prerequisite: a must be understood before b. same-as: the same idea under another name, field or language. contrast: easily confused or opposite. application: a is used to do b. part-of: a is a component of b. related: none of these." })),
});

const markInput = Type.Object({
	title: Type.String({ minLength: 1, description: "The course title." }),
	lessonId: Type.String({ minLength: 1 }),
	status: Type.Union([Type.Literal("doing"), Type.Literal("done")]),
	note: Type.Optional(Type.String()),
	learnerStopped: Type.Optional(Type.Boolean({ description: "True only if the learner said they want to stop questions for this lesson." })),
});

const fileInput = Type.Object({
	title: Type.String({ minLength: 1, description: "The folder's name: the broad subject, not the wording of this question. Reuse an existing folder's exact title when this belongs there." }),
});

/**
 * A note about another of their courses, written on that course's ideas as claims (store/know-check.ts recordCourseClaims): what
 * their words name (noteRows with no question: a verdict here is never a judged answer about that course), and the whole course when
 * a concept is the course itself. Returns the tool's reply.
 */
export function keepSaidAbout(slug: string, note: { kind: string; said: string; concepts: string; solid?: string; shaky?: string }, sessions: readonly import("../../store/concepts.ts").ConceptSession[] = []): string {
	const f = getFolder(slug);
	const title = f?.title ?? slug;
	if (note.kind !== "known") return `Noted, about ${title}.`;
	const verdicts = noteVerdicts(note);
	const rows = noteRows({ kind: note.kind, said: note.said, concepts: conceptList(note.concepts) }, verdicts, false);
	const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const selfNames = new Set([slug, f?.title, f?.name, f?.studyflowCode, f?.studyflowCourse].filter((x): x is string => Boolean(x)).map(norm));
	const whole = conceptList(note.concepts).filter((c) => selfNames.has(norm(c)) && !rows.claims.some((r) => r.name === c));
	const claims = [...whole.map((c) => ({ unit: c, level: (verdicts.get(c) === "shaky" ? "recall" : "explain") as "recall" | "explain" })), ...rows.claims.map((c) => ({ unit: c.name, level: c.level }))];
	if (!claims.length) return `Noted, about ${title}. Nothing in their words names one of its ideas, so nothing was kept as what they know there.`;
	const r = recordCourseClaims(slug, claims, sessions);
	const extra = new Set(r.extras.map((e) => e.name));
	const onIdeas = claims.map((c) => c.unit).filter((u) => !extra.has(u));
	return `Noted, as what they said about ${title} (kept on its ideas as said, never as shown): ${onIdeas.join(", ") || "none of its ideas"}${r.whole ? " (the whole course)" : ""}${extra.size ? `; kept as ideas of their own: ${[...extra].join(", ")}` : ""}.`;
}

export function mindTools(ctx: { chatId: string; chatStore: Pick<ChatStore, "getChat" | "setFolder" | "patchChat" | "listChats" | "renameChat">; renameCourse?: (code: string, name: string) => Promise<string>; createCourse?: import("./workspace.ts").CreateCourse; lessonDone?: (slug: string, lessonId: string) => string[] }): Record<string, AgentTool<any>> {
	const fileHere = (slug: string, onlyIfLoose = false) => {
		if (onlyIfLoose && ctx.chatStore.getChat(ctx.chatId)?.folder) return;
		ctx.chatStore.setFolder(ctx.chatId, slug);
	};
	return {
		mind_read: {
			name: "mind_read",
			label: "mind_read",
			description: "Read what you know of this learner: who they are (their notes), the few things from earlier chats that fit this one, and, scoped to this session, their words on these concepts, open misconceptions, bridges to their other courses and what is due. Pass recall: \"some words\" to search everything remembered and every earlier chat for them (\"what did we say about X last week\"). Pass all: true for everything recorded across every subject, every earlier chat, plus their recent answers word for word (long; rarely needed). To look up other concepts, use mind_search.",
			parameters: readInput,
			execute: serverExecute("mind_read", readInput, async ({ all, recall }): Promise<string> => {
				if (recall?.trim()) {
					const found = recallAll(recall, new Date(), ctx.chatId);
					return found ? `Remembered about "${recall.trim()}" (facts about them and earlier chats, best match first; ${NOTES_CAVEAT}):\n${found}` : `Nothing remembered matches "${recall.trim()}". Try other words, or mind_search for a concept.`;
				}
				if (!all) {
					const rec = ctx.chatStore.getChat(ctx.chatId);
					const pack = packForSession(rec ?? {}, conceptIndex(ctx.chatStore.listChats()), "ask");
					// The pack alone is concept-scoped: with no concepts yet it is a bare header. Who they are and the earlier chats always come first.
					return [profileBlock(coreNotes(), preferencesBlock()), retrievedContext(rec ?? undefined, new Date(), ctx.chatId, getProfile(), 1200) || undefined, pack.items.length ? pack.text.trim() : undefined].filter(Boolean).join("\n\n---\n\n");
				}
				const mem = remembered();
				const notes = mem.notes.slice(-MAX_NOTES).map((n) => `[${n.kind}] (${n.topic}; ${n.concepts.join(", ")}) "${n.said}" = ${n.means}`);
				const answers = pastAnswers();
				const chats = historyEntries().filter((e) => e.digest).sort((a, b) => a.at.localeCompare(b.at)).slice(-40).map((e) => `${e.at.slice(0, 10)} "${e.title}": ${e.digest}`);
				const said = [...mem.facts].sort((a, b) => a.at.localeCompare(b.at)).slice(-60).map((f) => `- ${f.text}`);
				if (!notes.length && !answers.length && !chats.length && !said.length) return profileBlock(coreNotes(), preferencesBlock());
				return `${profileBlock(coreNotes(), preferencesBlock())}\n\nWHAT THEY HAVE SAID ABOUT THEMSELVES (newest 60)\n${said.join("\n") || "None yet."}\n\nEARLIER CHATS, OLDEST FIRST\n${chats.join("\n") || "None yet."}\n\nNOTES ON HOW THEY THINK\n${notes.join("\n") || "None yet."}\n\nTHEIR ANSWERS, WORD FOR WORD, OLDEST FIRST\n${answers.join("\n") || "None yet."}`;
			}),
		},
		mind_search: {
			name: "mind_search",
			label: "mind_search",
			description: "Look up what is recorded about named concepts, in any course: the learner's words, open misconceptions, true links to other courses and due reviews, ranked by how related they are. Use it when a question turns to something outside this session's concepts.",
			parameters: conceptsInput,
			execute: serverExecute("mind_search", conceptsInput, async ({ concepts }): Promise<string> => {
				const names = conceptList(concepts);
				const rec = ctx.chatStore.getChat(ctx.chatId);
				const pack = packForSession({ ...(rec?.folder ? { folder: rec.folder } : {}), title: names.join(", ") }, conceptIndex(ctx.chatStore.listChats()), "ask", { concepts: names });
				// What they have said about it in any chat (facts and old digests), beside the concept record.
				const said = recallAll(names.join(" "), new Date(), ctx.chatId);
				return [pack.items.length ? pack.text.trim() : "", said ? `Remembered from earlier chats:\n${said}` : ""].filter(Boolean).join("\n\n") || "Nothing is recorded about these concepts yet.";
			}),
		},
		mind_note: {
			name: "mind_note",
			label: "mind_note",
			description: "Record one thing the learner said that shows how they think, so later lessons can build on it. Call it after each answer that reveals an analogy, framing, known domain, link, click or misconception. If they criticise the app or your teaching instead (pace, order, page references, \"it doesn't know where I am\"), use kind feedback, not misconception: a misconception is a wrong picture of the SUBJECT only. Several calls in a row are fine.",
			parameters: noteInput,
			execute: serverExecute("mind_note", noteInput, async (note): Promise<string> => {
				const at = new Date().toISOString();
				const chat = ctx.chatStore.getChat?.(ctx.chatId);
				const chatFolder = chat?.folder;
				if (note.kind === "feedback") {
					appendFeedback({ said: note.said, means: note.means, topic: note.topic, at });
					return "Feedback noted (kept apart from what they know).";
				}
				// What they say about ANOTHER of their courses lands on that course's ideas, as said only: it was not asked or judged here.
				if (note.course?.trim()) {
					const f = findCourseFolder(note.course);
					if (!f) return `Not noted: no course matches "${note.course}". Their courses: ${listFolders().filter(isCourseFolder).map((x) => x.title).join("; ") || "none"}. Call mind_note again with one of those as course, or without course when it is about this chat's subject.`;
					if (f.slug !== chatFolder) {
						appendMindNote(note, at);
						const kept = keepSaidAbout(f.slug, note, ctx.chatStore.listChats());
						settleLater([...noteVerdicts(note).keys()], f.slug);
						return kept;
					}
				}
				appendMindNote(note, at);
				// A name that is no course concept is matched by meaning in the background and joins its concept when it clearly is one.
				const verdicts = noteVerdicts(note);
				settleLater([...verdicts.keys()], chatFolder);
				// The course check judges every answer itself (probe_next credits and marks): there the note is only the tutor's reading.
				if (chat?.purpose === "course-probe") return "Noted.";
				// 12 Nov 2026 (one learner model, gap 3): the note writes only what the learner's words carry. A concept they never
				// mentioned gets nothing; after a question a verdict is one judged row (once per answer: the evidence call and the note
				// share it); what they say they know is a claim, a prior only, checked quietly later where it matters (8 Nov, the user:
				// "if I say that I know this, it should save it somewhere").
				const rows = noteRows({ kind: note.kind, said: note.said, concepts: conceptList(note.concepts) }, verdicts, answeredQuestion(chat?.messages as never));
				for (const c of rows.claims) claimConcept(c.name, c.level);
				const answer = answerKey(ctx.chatId, chat?.messages as never);
				for (const v of rows.verdicts) {
					observe({ at, item: `note:${ctx.chatId}:${v.name}:${at}`, source: "teacher", correct: v.correct, ref: ctx.chatId, ...(answer ? { answer } : {}), ...(chatFolder ? { folder: chatFolder } : {}), targets: [{ folder: "@concept", unit: v.name, role: "primary", weight: 0.5 }] });
				}
				return "Noted.";
			}),
		},
		course_read: {
			name: "course_read",
			label: "course_read",
			description: "Read the learner's folders: courses with each lesson's progress, and folders of related questions. Call it at the start of a session.",
			parameters: Type.Object({}),
			execute: serverExecute("course_read", Type.Object({}), async (): Promise<string> => {
				const folders = listFolders();
				return folders.length ? JSON.stringify(folders, null, 1) : "No folders yet.";
			}),
		},
		folder_file: {
			name: "folder_file",
			label: "folder_file",
			description: "File this session in a folder so related work stays together, creating the folder if no folder has this title.",
			parameters: fileInput,
			execute: serverExecute("folder_file", fileInput, async ({ title }): Promise<string> => {
				fileHere(ensureFolder(title));
				return `Filed in "${title}".`;
			}),
		},
		...workspaceTools({ renameSession: (title) => { ctx.chatStore.renameChat(ctx.chatId, title); ctx.chatStore.patchChat(ctx.chatId, { titleByUser: true }); }, ...(ctx.renameCourse ? { renameCourse: ctx.renameCourse } : {}), ...(ctx.createCourse ? { createCourse: ctx.createCourse } : {}) }),
		course_write: coursePlanTools(ctx).course_write!,
		course_mark: {
			name: "course_mark",
			label: "course_mark",
			description: "Mark a course lesson as doing or done, with a note on how it went. The lesson links to this session.",
			parameters: markInput,
			execute: serverExecute("course_mark", markInput, async ({ title, lessonId, status, note, learnerStopped }): Promise<string> => {
				const slug = slugForTitle(title);
				if (status === "done" && !learnerStopped) {
					const answered = answeredQuestions(ctx.chatStore.getChat(ctx.chatId)?.messages ?? []);
					if (answered < MIN_QUESTIONS) return `Not marked: they have answered ${answered} of at least ${MIN_QUESTIONS} questions. A lesson is not done on one good answer. Ask the next question now, a different kind than the last, and include one from the review list if there is one.`;
				}
				if (!markLesson(slug, lessonId, status, { chatId: ctx.chatId, ...(note ? { note } : {}) })) return `No course named "${title}". Call course_read for the titles.`;
				// A chat that has moved on (start_studying) keeps the place it moved to: putting the old lesson down never files it back.
				const moved = (ctx.chatStore.getChat(ctx.chatId)?.messages ?? []).some((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((c) => c.type === "toolCall" && c.name === "start_studying"));
				if (!moved) {
					fileHere(slug, true);
					if (!ctx.chatStore.getChat(ctx.chatId)?.lesson) ctx.chatStore.patchChat(ctx.chatId, { lesson: lessonId });
				}
				// Relay "passport"/"block-done": a finished lesson ticks its module's passport step and the block in StudyFlow.
				if (status === "done") { try { ctx.lessonDone?.(slug, lessonId); } catch { /* the lesson is marked here either way; the outbox keeps what failed */ } }
				return `${lessonId} is ${status}.`;
			}),
		},
		session_concepts: {
			name: "session_concepts",
			label: "session_concepts",
			description: "Tag this session with the concepts it touches, so it connects to every other place they appear. Replaces the session's tags.",
			parameters: conceptsInput,
			execute: serverExecute("session_concepts", conceptsInput, async ({ concepts }): Promise<string> => {
				ctx.chatStore.patchChat(ctx.chatId, { concepts: conceptList(concepts) });
				return "Tagged.";
			}),
		},
		concept_link: {
			name: "concept_link",
			label: "concept_link",
			description: "Record a true, typed connection between two concepts, across subjects if it spans them (prerequisite, same-as, contrast, application, part-of, related). Call it whenever you or the learner find one.",
			parameters: linkInput,
			execute: serverExecute("concept_link", linkInput, async ({ a, b, how, type }): Promise<string> => {
				const loop = addLink(a, b, how, type, "teacher");
				return loop ? `Linked, but this closes a loop: ${loop.join(" needs ")} needs ${b}. Check that the direction is right.` : "Linked.";
			}),
		},
		connections_read: {
			name: "connections_read",
			label: "connections_read",
			description: "Find everywhere these concepts already appear for this learner: lessons in any folder, their questions, their words, and written links.",
			parameters: conceptsInput,
			execute: serverExecute("connections_read", conceptsInput, async ({ concepts }): Promise<string> => {
				const lines = connectionsFor(conceptList(concepts), { ...(ctx.chatStore.getChat(ctx.chatId)?.folder ? { folder: ctx.chatStore.getChat(ctx.chatId)!.folder! } : {}) }, conceptIndex(ctx.chatStore.listChats()));
				return lines.join("\n") || "These concepts appear nowhere else yet.";
			}),
		},
	};
}
