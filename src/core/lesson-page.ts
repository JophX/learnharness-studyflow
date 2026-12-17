/**
 * The lesson page projection (DESIGN 7.5): the transcript as a document of sections, each followed by its one activity
 * (the question call and, once answered, the answer and the teacher's feedback), with tie-together and synthesis
 * markers and a header (course, lesson, the section you are on, minutes left in the block, a small map).
 * Pure and client-safe, built on projectView (core/view.ts): the transcript underneath is unchanged.
 */
import type { LhMessage } from "./native-messages.ts";
import { isFolderEntryMessage } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { isInternalPart } from "./internal-parts.ts";
import { projectView, type LhViewMessage, type LhViewPart, type LiveTurnState } from "./view.ts";

export type LessonSectionKind = "section" | "tie-together" | "synthesis";

export interface LessonActivity {
	toolCallId: string;
	/** The question tool's name (quiz, explain, ask_user_question, ...). */
	tool: string;
	input: unknown;
	/** "writing": the call is still streaming; "open": waiting for the learner; "answered". */
	status: "writing" | "open" | "answered";
	/** The learner's answer (the tool result's details), once answered. */
	answer?: unknown;
	/** The teacher's short reply after the answer (feedback or a repair). */
	feedback?: string;
	/** Source location, for the malformed-question and retry paths. */
	sourceMessageId?: string;
	sourceContentIndex?: number;
}

export interface LessonSection {
	id: string;
	kind: LessonSectionKind;
	text: string;
	/** The newest text block of the section: what Listen reads (never the section from its start). */
	lastBlock: string;
	words: number;
	/** Cards the section produced (demos, labs, images, steer artifacts): rendered by the shell's registry. */
	artifacts: LhViewPart[];
	/** Background-job deliveries (demos, labs, figures) that arrived while this section was current. */
	steers: LhViewMessage[];
	activity?: LessonActivity;
	/** A free-text message the learner sent after this section (a lab result, a prediction) and the reply to it. */
	learner?: { text: string; feedback?: string };
}

export interface LessonMapEntry {
	id: string;
	title: string;
	status: "todo" | "doing" | "done";
	here: boolean;
}

export interface LessonPageHeader {
	course?: string;
	lessonId?: string;
	lessonTitle?: string;
	module?: string;
	/** Number of teaching sections so far (markers are not counted): the section you are on. */
	sectionNumber: number;
	minutesLeft?: number;
	/** The block is over; the lesson goes on and the minutes count. */
	pastBlock?: boolean;
	map?: LessonMapEntry[];
	/** U06: the agenda's frame line and time plan ("20 min learn · 10 min retain"). */
	agenda?: { frame: string; plan: string };
}

export interface LessonPage {
	header: LessonPageHeader;
	sections: LessonSection[];
	/** Job deliveries that arrived before any section: shown at the end of the page. */
	orphanSteers: LhViewMessage[];
	/** The activity waiting for the learner, if any. */
	openActivity?: LessonActivity;
}

export interface LessonPageOptions {
	course?: string;
	lessonId?: string;
	lessonTitle?: string;
	module?: string;
	lessons?: { id: string; title: string; status: "todo" | "doing" | "done" }[];
	agenda?: { frame: string; plan: string };
	blockEndMs?: number;
	now?: Date;
	live?: LiveTurnState;
}

/** A teacher text this short right after a learner response is feedback or a repair, as the section guard exempts it. */
const FEEDBACK_MAX_WORDS = 250;
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

function markerOf(text: string): LessonSectionKind {
	const first = text.trimStart().split("\n", 1)[0] ?? "";
	if (/^#{1,6}\s*(what we have now|where we are|tie[- ]?together)\b/i.test(first)) return "tie-together";
	if (/^#{1,6}\s*synthesis\b/i.test(first)) return "synthesis";
	return "section";
}

export function projectLessonPageFromView(view: readonly LhViewMessage[], opts: LessonPageOptions = {}): LessonPage {
	const sections: LessonSection[] = [];
	let current: LessonSection | undefined; // a section still collecting teaching text
	let feedbackFor: { feedback?: string } | undefined;
	let seq = 0;
	const orphanSteers: LhViewMessage[] = [];

	const startSection = (text: string, kind: LessonSectionKind, id: string): LessonSection => {
		const s: LessonSection = { id, kind, text, lastBlock: text, words: wordCount(text), artifacts: [], steers: [] };
		sections.push(s);
		return s;
	};
	const lastSection = () => sections[sections.length - 1];

	for (const m of view) {
		if (m.role === "user") {
			const text = m.parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n").trim();
			if (m.metadata && (m.metadata as { subagentResult?: unknown }).subagentResult) {
				const host = current ?? lastSection();
				if (host) host.steers.push(m);
				else orphanSteers.push(m);
				continue;
			}
			if (!text) continue;
			const last = lastSection();
			if (!last) continue; // the opening steer, before any teaching
			last.learner = { text };
			feedbackFor = last.learner;
			current = undefined;
			continue;
		}
		for (const part of m.parts) {
			if (part.type === "text") {
				const text = (part.text ?? "").trim();
				if (!text) continue;
				const kind = markerOf(text);
				const words = wordCount(text);
				if (feedbackFor && kind === "section" && words < FEEDBACK_MAX_WORDS) {
					feedbackFor.feedback = text;
					feedbackFor = undefined;
					continue;
				}
				feedbackFor = undefined;
				if (current && kind === "section" && current.kind === "section" && !current.activity) {
					current.text += `\n\n${text}`;
					current.lastBlock = text;
					current.words += words;
				} else {
					current = startSection(text, kind, `${m.id}-s${seq++}`);
					if (kind !== "section") current = undefined; // a marker closes after its own text
				}
			} else if (part.type.startsWith("tool-")) {
				const tool = part.type.slice("tool-".length);
				if ((QUESTION_TOOLS as readonly string[]).includes(tool)) {
					if (part.state === "output-error") continue;
					// A question that follows feedback with no new teaching text (the answer's verdict, then the next question)
					// has no section of its own yet: it gets one, so a pending question is never dropped from the page
					// (9 Nov 2026, F-D-05: the learner's next check vanished on reload, in page view and in the dock alike).
					let host = current ?? lastSection();
					if (host?.activity) host = startSection("", "section", `${m.id}-s${seq++}`);
					if (!host) continue;
					const answered = part.state === "output-available";
					host.activity = {
						toolCallId: part.toolCallId ?? "",
						tool,
						input: part.input,
						status: answered ? "answered" : part.state === "input-streaming" ? "writing" : "open",
						...(answered ? { answer: part.output } : {}),
						...(part.sourceMessageId ? { sourceMessageId: part.sourceMessageId } : {}),
						...(part.sourceContentIndex !== undefined ? { sourceContentIndex: part.sourceContentIndex } : {}),
					};
					if (answered) feedbackFor = host.activity;
					current = undefined;
				} else if (!isInternalPart(part) && part.state !== "output-error") {
					(current ?? lastSection())?.artifacts.push(part);
				}
			}
		}
	}

	// A question answered later than first projected (result lands on an earlier part) is already answered above;
	// the open one is the last section's activity that still waits.
	const openActivity = sections.map((s) => s.activity).reverse().find((a) => a && a.status !== "answered");

	const now = opts.now ?? new Date();
	const header: LessonPageHeader = {
		sectionNumber: sections.filter((s) => s.kind === "section" && s.text !== "").length,
		...(opts.course ? { course: opts.course } : {}),
		...(opts.lessonId ? { lessonId: opts.lessonId } : {}),
		...(opts.lessonTitle ? { lessonTitle: opts.lessonTitle } : {}),
		...(opts.module ? { module: opts.module } : {}),
		...(opts.agenda ? { agenda: opts.agenda } : {}),
		...(opts.lessons ? { map: opts.lessons.map((l) => ({ ...l, here: l.id === opts.lessonId })) } : {}),
	};
	if (opts.blockEndMs !== undefined) {
		const left = opts.blockEndMs - now.getTime();
		if (left > 0) header.minutesLeft = Math.ceil(left / 60_000);
		else header.pastBlock = true;
	}
	return { header, sections, orphanSteers, ...(openActivity ? { openActivity } : {}) };
}

/** The lesson page of a record's messages (the client passes its live view through projectLessonPageFromView). */
export function projectLessonPage(messages: readonly LhMessage[], opts: LessonPageOptions = {}): LessonPage {
	const visible = messages.filter((m) => !isFolderEntryMessage(m as never));
	return projectLessonPageFromView(projectView(visible, opts.live), opts);
}
