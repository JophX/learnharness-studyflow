/**
 * The session context (DESIGN 9.5): the folder frame, then the context pack in place of the old concept lists.
 * The pack's budget is the purpose's budget minus the frame, so the whole stays inside it.
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import { estimateTokens, PACK_BUDGET, type PackPurpose } from "../core/context-pack.ts";
import type { ConceptSession } from "../store/concepts.ts";
import { conceptIndex } from "./learner-model.ts";
import { folderConcepts, practiceConceptBlock, type PracticeConcept } from "../core/practice-concepts.ts";
import { folderContext, getFolder } from "../store/folders.ts";
import { profileBlock } from "../core/profile.ts";
import { formatLastTime } from "../core/lesson-report.ts";
import { getProfile, latestLessonReport } from "../store/learner.ts";
import { preferencesBlock } from "../store/learner-memory.ts";
import { retrievedContext } from "../store/learner-facts.ts";
import { coreNotes } from "../store/learner-memory.ts";
import { logPack, packForSession } from "../store/pack-input.ts";
import { agendaFor } from "./agenda.ts";
import { runbookContextFor } from "./runbook-context.ts";
import { planFactFor } from "./opening-facts.ts";
import { labTraceFor } from "./lab-events.ts";
import { paceHintFor } from "../core/lesson-signals.ts";
import { isFirstContact, sessionBriefFor } from "./session-brief.ts";
import { TOPIC_COURSE_OFFER, TOPIC_HOME } from "../core/topic-seed.ts";
import { folderRole } from "../core/folder-role.ts";

const MIN_PACK = 600;
/** The most a session is shown from the long tail of memory (facts and earlier chats), whatever its kind and however many chats exist. */
export const LATELY_CHARS = 1100;

export function packPurpose(record: Pick<ChatRecord, "planner" | "lesson" | "kind">): PackPurpose {
	return record.planner ? "plan" : record.lesson ? "lesson" : record.kind === "practice" ? "ask" : "lesson";
}

/** A topic that is no course yet (the home box's topic, or a folder of their own with no plan): the teacher may offer, at a natural
 *  end and never up front, to make it a course (12 Nov core audit, finding 2). Undefined for anything else. */
export function topicCourseOffer(record: Pick<ChatRecord, "folder" | "kind" | "planner" | "exam"> & { planCourse?: string }): string | undefined {
	if (record.planner || record.exam || record.kind === "companion" || record.kind === "practice") return undefined;
	if (!record.folder) return record.planCourse === TOPIC_HOME ? TOPIC_COURSE_OFFER : undefined;
	const f = getFolder(record.folder);
	return f && folderRole(f) === "own" ? TOPIC_COURSE_OFFER : undefined;
}

/** Part 7: the newest lesson report in this folder, else the previous finished lesson's note. */
function lastTimeFor(record: Pick<ChatRecord, "folder" | "lesson">): string | undefined {
	if (!record.folder) return undefined;
	const report = latestLessonReport(record.folder, record.lesson);
	if (report) return formatLastTime(report);
	const done = getFolder(record.folder)?.lessons.filter((l) => l.status === "done" && l.id !== record.lesson && l.note) ?? [];
	const l = done[done.length - 1];
	return l ? `${l.id} ${l.title}: ${l.note}` : undefined;
}

/** A practice session in a course: the course's concepts, from the concept index (the knowledge graph is empty until a teaching session fills it). */
export function practiceConceptsFor(record: Pick<ChatRecord, "kind" | "folder">, sessions: readonly ConceptSession[]): PracticeConcept[] {
	if (record.kind !== "practice" || !record.folder) return [];
	return folderConcepts(conceptIndex(sessions).values(), record.folder);
}

/** The agenda's retain and probe moves, by name: what a runbook lesson folds into its end check. */
export function dueToday(view: { agenda: { moves: readonly { kind: string; units: readonly string[] }[] } } | undefined): string | undefined {
	const names = [...new Set((view?.agenda.moves ?? []).filter((m) => m.kind === "retain" || m.kind === "probe").flatMap((m) => m.units.map((u) => u.slice(u.indexOf(":") + 1).replace(/[-_]+/g, " "))))].slice(0, 3);
	return names.length ? `${names.join(", ")}: fold one question each into the end check, as items of it, never as a separate quiz.` : undefined;
}

export async function sessionContextFor(record: ChatRecord, chatId: string, sessions: readonly ConceptSession[], now: Date = new Date(), switches: Record<string, boolean> = {}): Promise<string | undefined> {
	const purpose = packPurpose(record);
	// U06: the agenda, for a study session in a folder with a v2 plan; it rides in the pack right after the brief.
	const view = purpose === "lesson" ? await agendaFor(record, { chatId, sessions, now }) : undefined;
	// The plan's way in is the start only when the plan was written on what they showed (core/opening-facts.ts planFact).
	const unfitted = (() => { try { return planFactFor(record).state !== "fitted"; } catch { return true; } })();
	const runbook = runbookContextFor(record, switches, { due: dueToday(view), trace: labTraceFor(chatId, record.runbook?.stepStartedAt), unfitted });
	const frame = folderContext(record, chatId, sessions, Boolean(runbook));
	// U00: a first contact gets the brief's opening lines (what they hold from other courses, a time conflict). How to open is the
	// opening principle's (shared/13-opening.md), read against the facts in the State block: no separate opening doctrine.
	const opening = isFirstContact(record, { sessions, chatId });
	const brief = await sessionBriefFor(record, now, opening);
	const profile = profileBlock(coreNotes(), preferencesBlock(now));
	// From the long tail of facts and earlier chats, the few that fit THIS session (its course, its words, how recent): no model call, hard cap.
	const lately = retrievedContext(record, now, chatId, getProfile(), LATELY_CHARS);
	const conceptMap = practiceConceptBlock(getFolder(record.folder ?? "")?.title ?? record.folder ?? "", practiceConceptsFor(record, sessions));
	const budget = Math.max(MIN_PACK, PACK_BUDGET[purpose] - estimateTokens(frame ?? "") - estimateTokens(conceptMap ?? "") - estimateTokens(profile) - estimateTokens(lately) - estimateTokens(view?.text ?? ""));
	const lastTime = lastTimeFor(record);
	const pack = packForSession(record, conceptIndex(sessions), purpose, { now, budget, ...(brief ? { brief } : {}), ...(view ? { agenda: view.text, issues: view.issues } : {}), ...(lastTime ? { lastTime } : {}) });
	logPack({ at: now.toISOString(), chatId, purpose, scorer: pack.scorer, bridges: pack.items.filter((i) => i.part === "bridges").length, tokens: pack.tokens });
	// P9d: a lesson with no runbook step card has no signals, so its pace line comes from its own graded answers.
	const pace = purpose === "lesson" && !runbook ? paceHintFor(record.messages ?? []) : undefined;
	return [profile, lately || undefined, runbook, frame, topicCourseOffer(record), pace, conceptMap, pack.text.trim() ? `# What you know of this learner, for this session\n${pack.text}` : undefined].filter(Boolean).join("\n\n---\n\n") || undefined;
}
