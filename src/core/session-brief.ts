/**
 * The session brief (DESIGN 9.6): the part of the teacher's pack that comes from StudyFlow.
 * Pure: the IO wrapper (src/server/session-brief.ts) gathers the input. A line with no data is
 * left out, never guessed; no data at all gives "".
 */
import { catchUpBriefLines, courseSetupOffer, THIN_FOLDER_DOCS, type CatchUpItem, type CatchUpNext } from "./catch-up.ts";
import { openingBriefLines, type HeldElsewhere } from "./first-contact.ts";
import { claimedLine } from "./self-report.ts";
import { daysUntil } from "./study-dates.ts";
import { helpBriefLine } from "./assistance.ts";

export interface SessionBriefInput {
	block?: { title: string; startMs: number; endMs: number };
	work?: { taskId?: string; title: string; daysLeft?: number };
	course?: { name?: string; examDate?: string };
	/** Dated work, "YYYY-MM-DD". Only those in the next 14 days are told. */
	deadlines?: { title: string; date: string }[];
	/** A catch-up session: the item (any kind), the minutes, and the titles of the folder's documents matched to it. */
	/** The folder's slug and how many documents it holds: an empty or thin folder gets the course-setup offer. */
	setup?: { folder: string; docs: number };
	catchUp?: { item: CatchUpItem; minutes: number; material?: string[]; next?: CatchUpNext };
	/** U00: the app has too little evidence on this session's units and no earlier session (first contact), and what they hold elsewhere. */
	opening?: { firstContact: boolean; held?: HeldElsewhere[] };
	/** The numbered assignment/lab/project the block or task names: the sheet's text from the library, or none when no document holds it. */
	assignment?: { label: string; doc?: string; text?: string };
	/** Skills the learner claims but the evidence has not shown yet, largest gap first (at most 3): the silent-probe queue. */
	claimed?: string[];
	/** A lesson session: no exam countdown, no "Next N days", no "due in N days" (the dates live on Today and the course page). Block minutes and the graded-work flag stay. */
	lesson?: boolean;
	/** The dated work this session serves (servedWork): where help starts follows from how soon it is due (core/assistance.ts). */
	serves?: { title: string; dueAtMs: number };
}

const WORK_KIND = "(assignment|lab|laboration|project|uppgift|inlämning)";

/** "Assignment 2" from a block or task title, if it names a numbered piece of work. */
export function assignmentLabel(title: string): { kind: string; num: string; label: string } | undefined {
	const m = new RegExp(`\\b${WORK_KIND}\\s*(\\d+)\\b`, "i").exec(title);
	return m ? { kind: m[1]!.toLowerCase(), num: m[2]!, label: `${m[1]} ${m[2]}` } : undefined;
}

const MAX_ASSIGNMENT_CHARS = 1800;

/** The section of the newest document whose heading names this assignment, up to the next numbered piece of work. */
export function findAssignmentText(docs: readonly { title: string; text: string }[], title: string): { doc: string; text: string } | undefined {
	const key = assignmentLabel(title);
	if (!key) return undefined;
	const head = new RegExp(`^#{1,6}\\s*${key.kind}\\s*${key.num}\\b`, "i");
	const anyHead = new RegExp(`^#{1,6}\\s*${WORK_KIND}\\s*\\d+\\b`, "i");
	for (const d of docs) {
		const lines = d.text.split(/\r?\n/);
		const at = lines.findIndex((l) => head.test(l.trim()));
		if (at < 0) continue;
		let end = lines.length;
		for (let i = at + 1; i < lines.length; i++) if (anyHead.test(lines[i]!.trim())) { end = i; break; }
		const text = lines.slice(at, end).filter((l) => l.trim()).join("\n").slice(0, MAX_ASSIGNMENT_CHARS);
		return { doc: d.title, text };
	}
	return undefined;
}

/** Words every task title shares, which say nothing about which piece of work it is. */
const COMMON_TITLE_WORDS = new Set(["assignment", "uppgift", "laboration", "project", "projekt", "inlämning", "task", "work", "study", "deep", "with", "from", "into", "this", "that", "your"]);
const titleWords = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !COMMON_TITLE_WORDS.has(w)));
const workKey = (l: { kind: string; num: string }) => `${l.kind.startsWith("lab") ? "lab" : l.kind} ${l.num}`;
/** A deadline that passed longer ago than this is not what the session serves. */
const SERVED_GRACE_MS = 6 * 3_600_000;

/**
 * The dated work a session serves (docs/LESSON_ARCHITECTURE.md 14): of the course's dated work, the item the session's
 * names point at (the same numbered piece of work, else two or more shared words), the best match first and, among
 * equals, the soonest due. Undefined when nothing matches: a session is never tied to a deadline it does not name.
 */
export function servedWork(work: readonly { title: string; dueAtMs?: number; daysLeft?: number }[], names: readonly (string | undefined)[], nowMs: number): { title: string; dueAtMs: number } | undefined {
	const said = names.filter((n): n is string => Boolean(n?.trim()));
	if (!said.length) return undefined;
	const labels = new Set(said.flatMap((n) => { const l = assignmentLabel(n); return l ? [workKey(l)] : []; }));
	const words = new Set(said.flatMap((n) => [...titleWords(n)]));
	let best: { title: string; dueAtMs: number; score: number } | undefined;
	for (const w of work) {
		const dueAtMs = w.dueAtMs ?? (w.daysLeft !== undefined && Number.isFinite(w.daysLeft) ? nowMs + w.daysLeft * 86_400_000 : undefined);
		if (dueAtMs === undefined || dueAtMs < nowMs - SERVED_GRACE_MS) continue;
		const l = assignmentLabel(w.title);
		const label = Boolean(l && labels.has(workKey(l)));
		const shared = [...titleWords(w.title)].filter((x) => words.has(x)).length;
		if (!label && shared < 2) continue;
		const score = (label ? 10 : 0) + shared;
		if (!best || score > best.score || (score === best.score && dueAtMs < best.dueAtMs)) best = { title: w.title, dueAtMs, score };
	}
	return best ? { title: best.title, dueAtMs: best.dueAtMs } : undefined;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WINDOW_DAYS = 14;

/** The phase an exam task's block title names (DESIGN 12), if it does. */
const PHASES: [RegExp, string][] = [
	[/concept[s]?\s+review/i, "concept review"],
	[/problem\s+sets?/i, "problem sets"],
	[/past\s+papers?|mock\s+exam/i, "past papers"],
];

const hhmm = (ms: number) => {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const dateParts = (iso: string) => /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);

export function sessionBrief(input: SessionBriefInput, now: Date = new Date()): string {
	const lines: string[] = [];
	// ONE time fact: with a catch-up, the minutes left in the running block (else its length) are said once, in its line.
	const inBlock = Boolean(input.block && input.block.endMs > input.block.startMs && now.getTime() >= input.block.startMs && now.getTime() < input.block.endMs);
	if (input.catchUp) {
		const left = inBlock && input.block ? Math.ceil((input.block.endMs - now.getTime()) / 60_000) : undefined;
		lines.push(catchUpBriefLines(left !== undefined ? { ...input.catchUp, minutes: left, left: true } : input.catchUp).join(" "));
	}
	if (input.setup && input.setup.docs < THIN_FOLDER_DOCS) lines.push(`The folder holds ${plural(input.setup.docs, "document")}. If the learner needs material, once and in one line, ${courseSetupOffer(input.setup.folder)}`);
	const { block, work, course } = input;
	const nowMs = now.getTime();
	if (input.opening?.firstContact) {
		const minutes = (inBlock && input.catchUp && block ? Math.ceil((block.endMs - nowMs) / 60_000) : input.catchUp?.minutes) ?? (block && nowMs >= block.startMs && nowMs < block.endMs ? Math.ceil((block.endMs - nowMs) / 60_000) : block && block.endMs > block.startMs ? Math.round((block.endMs - block.startMs) / 60_000) : undefined);
		const next = input.catchUp?.next?.date ? { title: input.catchUp.next.title, date: input.catchUp.next.date } : undefined;
		lines.push(...openingBriefLines({ firstContact: true, now, held: input.opening.held ?? [], ...(minutes !== undefined ? { minutes } : {}), ...(next ? { next } : {}), due: input.deadlines ?? [] }));
	}

	const blockBits: string[] = [];
	if (block && block.endMs > block.startMs) {
		let line = `Block: ${hhmm(block.startMs)}-${hhmm(block.endMs)}`;
		if (!input.catchUp && nowMs >= block.startMs && nowMs < block.endMs) line += `, ${Math.ceil((block.endMs - nowMs) / 60_000)} min left`;
		blockBits.push(`${line}.`);
	}
	if (work?.title) {
		const phase = block ? PHASES.find(([re]) => re.test(block.title))?.[1] : undefined;
		blockBits.push(`Work: "${work.title}"${work.taskId ? ` (StudyFlow task ${work.taskId})` : ""}${phase ? `, phase: ${phase}` : ""}.`);
	}
	if (blockBits.length) lines.push(blockBits.join(" "));
	// Who does the work: where help starts, from how soon the work this session serves is due (core/assistance.ts).
	if (input.serves && input.serves.dueAtMs >= nowMs - SERVED_GRACE_MS) lines.push(helpBriefLine({ title: input.serves.title, hoursLeft: Math.max(0, (input.serves.dueAtMs - nowMs) / 3_600_000) }, { lesson: Boolean(input.lesson) }));

	if (input.assignment) {
		const a = input.assignment;
		lines.push(a.text
			? `The requirements for ${a.label}, verbatim from "${a.doc}" (already loaded; do not search for them):
${a.text}`
			: `The app holds no copy of the ${a.label} sheet. Say so plainly once, work from the task title, and do not narrate any searching.`);
	}

	const courseBits: string[] = [];
	if (course?.name) courseBits.push(`Course: ${course.name}.`);
	const m = course?.examDate ? dateParts(course.examDate) : null;
	if (m && !input.lesson) {
		const days = daysUntil(course!.examDate!, now);
		if (days >= 0) courseBits.push(`Exam ${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} (${days === 0 ? "today" : `in ${plural(days, "day")}`}).`);
	}
	if (courseBits.length) lines.push(courseBits.join(" "));

	const upcoming = (input.deadlines ?? [])
		.filter((d) => d.title && dateParts(d.date))
		.map((d) => ({ ...d, days: daysUntil(d.date, now) }))
		.filter((d) => d.days >= 0 && d.days <= WINDOW_DAYS)
		.sort((a, b) => a.days - b.days);
	if (upcoming.length && !input.lesson) {
		const day = (iso: string) => { const p = dateParts(iso)!; return WEEKDAYS[new Date(Date.UTC(Number(p[1]), Number(p[2]) - 1, Number(p[3]))).getUTCDay()]; };
		lines.push(`Next ${WINDOW_DAYS} days: ${upcoming.map((d) => `${d.title} (${day(d.date)})`).join(", ")}.`);
	}

	if (input.lesson && work?.title && work.daysLeft !== undefined && Number.isFinite(work.daysLeft) && work.daysLeft >= 0 && work.daysLeft <= WINDOW_DAYS) {
		lines.push(`Graded work: "${work.title}" is part of the grade. Never say when it is due.`);
	} else if (work?.title && work.daysLeft !== undefined && Number.isFinite(work.daysLeft) && work.daysLeft >= 0 && work.daysLeft <= WINDOW_DAYS) {
		lines.push(`Why this now: "${work.title}" is due ${work.daysLeft === 0 ? "today" : `in ${plural(work.daysLeft, "day")}`}.`);
	}

	if (input.claimed?.length) lines.push(claimedLine(input.claimed.slice(0, 3)));

	return lines.length ? ["# From StudyFlow, the learner's planner", ...lines].join("\n") : "";
}
