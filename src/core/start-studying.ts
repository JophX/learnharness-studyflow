/**
 * start_studying (the companion's commit tool): pure parts. What the learner committed to, how a lesson is picked out of a
 * course's plan, and what the teacher is told when it starts in the same conversation.
 */
import { lessonStartText } from "./contracts/chat.ts";

/** What the model passes. At least one of block, course, topic. */
export interface StartStudyingSpec {
	/** A calendar block id from the context or calendar_range. */
	block?: string;
	/** A course name, code or folder as written in the context. */
	course?: string;
	/** A lesson of that course: its id or (part of) its title. Omit for the course's next lesson. */
	lesson?: string;
	/** A subject, in the learner's words. With a course it is studied inside that course; alone it is a plain session. */
	topic?: string;
	/** The block (or item) was missed: catch up on it. Needs block. */
	catchUp?: boolean;
	/** A short label a person would put on this conversation ("Picking your MB paper"). Never the topic sentence; absent, one is cut from the topic. */
	title?: string;
	/** The key of an existing plan from the context ("course/lesson", shown as [plan key]): continue or reuse it. Absent: a topic always gets a fresh plan. */
	plan?: string;
	/** The learner asked for a mock exam / re-exam: never matched to an existing lesson, planned fresh as an exam-style session. Absent: read from their words (asksForExam). */
	exam?: boolean;
}

/** An explicit request for a mock exam, a fake exam or a re-exam, in the learner's words. */
export function asksForExam(words: string | undefined): boolean {
	return Boolean(words && /\b(?:mock|fake|trial|practice|simulated|sample|dummy)[\s-]*(?:exam|exams|test|tests|tentamen|tenta)\b|\bre-?\s?(?:exam|exams|tentamen)\b|\bomtenta\w*|\b(?:exam|tentamen)\s+(?:simulation|run|paper|rehearsal)\b|\bretake\b.{0,30}\b(?:exam|tentamen)\b/i.test(words));
}

const TITLE_MAX_CHARS = 48;
const TITLE_MAX_WORDS = 7;

/**
 * The conversation's title for a started study: short and human, never the brief the model wrote for the teacher. The
 * model's own `title` wins when it is a real label; otherwise the first clause of the topic (up to a colon, bracket,
 * full stop or dash) is kept, cut at a word boundary. A topic that is already short ("spatial locality") is the title as it is. Pure.
 * (10 Nov 2026: the whole topic argument, 120 characters of deadlines and an email address, became the chat's title.)
 */
export function studyTitle(topic: string, given?: string): string {
	const clean = (text: string) => text.replace(/\s+/g, " ").trim().replace(/^["'`*_#\s]+|["'`*_\s.:;,\-–—]+$/g, "");
	const label = clean(given ?? "");
	if (label && label.length <= TITLE_MAX_CHARS && label.split(" ").length <= TITLE_MAX_WORDS + 1) return label;
	const first = clean(topic).split(/\s*[:(;–—]\s*|\s-\s|\.\s|\n/)[0] ?? "";
	const words = first.split(" ").filter(Boolean);
	let out = "";
	for (const w of words.slice(0, TITLE_MAX_WORDS)) {
		if ((out ? out.length + 1 : 0) + w.length > TITLE_MAX_CHARS) break;
		out = out ? `${out} ${w}` : w;
	}
	return clean(out) || clean(topic).slice(0, TITLE_MAX_CHARS).trim() || "Study";
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** One lesson of a plan by id, exact title, or title containing the words (or the words containing the title). */
export function matchLesson<T extends { id: string; title: string }>(lessons: readonly T[], q: string): T | undefined {
	const n = norm(q);
	if (!n) return undefined;
	return lessons.find((l) => l.id === q.trim() || norm(l.id) === n)
		?? lessons.find((l) => norm(l.title) === n)
		?? lessons.find((l) => norm(l.title).includes(n) || (norm(l.title).length >= 4 && n.includes(norm(l.title))));
}

/** The wake text for a topic: the lesson carries on from the learner's last words (docs/LESSON_ARCHITECTURE.md 10.3). */
export function topicStartText(topic: string, inCourse: boolean, carryIn?: string): string {
	return `${lessonStartText(carryIn ?? `I have just chosen to study "${topic}"`)} ` +
		`The topic is "${topic}"${inCourse ? ", in this course" : ""}. ` +
		"No list of options, no questions about what I want to learn (I just said), no preamble about this conversation. " +
		"What we said before this point is context, not something to repeat.";
}

/** The wake text for a mock exam or re-exam: one short line. How an exam runs is the "mock-exam" purpose doctrine's, not this text's. */
export function examStartText(topic: string, carryIn?: string): string {
	const carry = carryIn?.replace(/\s+/g, " ").trim().slice(0, 300);
	return carry ? `Begin the mock exam now, carrying on from my last words: «${carry}».` : `Begin the mock exam now. The exam is on "${topic}".`;
}

/** The learner's last words before the start: their last typed message, one line, at most 300 characters. */
export function lastLearnerWords(messages: readonly { role?: string; content?: unknown }[]): string | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "user") continue;
		const c = m.content;
		const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join(" ") : "";
		const one = text.replace(/\s+/g, " ").trim();
		if (one) return one.slice(0, 300);
	}
	return undefined;
}

/** What the learner is told in the model-facing result: nothing is to be said after the call. */
export const START_STUDYING_ACK = "Done. The lesson starts by itself in this same conversation as soon as your turn ends. Write nothing more.";

// ─── one resolver for what the learner named ────────────────────────────────

const FILLER = new Set(["ok", "okay", "now", "let", "lets", "s", "do", "the", "a", "an", "to", "instead", "on", "for", "my", "and", "go", "work", "study", "studying", "start", "switch", "move", "about", "please", "i", "want", "we", "can", "us", "it", "of", "in", "with", "some", "rather", "then", "yes", "continue", "doing"]);

/** The words of a request that name something (filler such as "ok now let's do the ... instead" dropped). */
export const contentWords = (q: string): string[] => norm(q).split(" ").filter((w) => w && !FILLER.has(w));

interface BlockLike { id: string; title: string; course: string; startMs: number; kind: string; done?: boolean }
interface WorkLike { taskId: string; course: string; title: string }

/**
 * The calendar side of the one resolver (the companion passes ids, the teacher passes words; both end up here):
 * the block, or else the open work, whose title and course contain every word the learner named. A block that is
 * not done, nearest to now first. Several courses matching equally = ambiguous. Pure.
 */
export function resolveNamed(topic: string, blocks: readonly BlockLike[], work: readonly WorkLike[], nowMs: number, courseOk: (code: string) => boolean = () => true):
	{ block: BlockLike } | { work: WorkLike } | { ambiguous: string[] } | undefined {
	const words = contentWords(topic);
	if (!words.length) return undefined;
	const has = (title: string, course: string) => { const h = new Set(norm(`${course} ${title}`).split(" ")); return words.every((w) => h.has(w)); };
	const hit = blocks.filter((b) => (b.kind === "study" || b.kind === "lecture") && !b.done && courseOk(b.course) && has(b.title, b.course))
		.sort((a, b) => Math.abs(a.startMs - nowMs) - Math.abs(b.startMs - nowMs));
	const courses = [...new Set(hit.map((b) => b.course))];
	if (courses.length > 1) return { ambiguous: courses };
	if (hit[0]) return { block: hit[0] };
	const w = work.filter((x) => courseOk(x.course) && has(x.title, x.course));
	const wc = [...new Set(w.map((x) => x.course))];
	if (wc.length > 1) return { ambiguous: wc };
	return w[0] ? { work: w[0] } : undefined;
}

// ─── a topic that narrows something already there ──────────────────────────

/** A thing in a course the learner's words may point at: a lesson with a prepared plan, an open StudyFlow item, or a lesson of the course plan. */
export interface NamedCandidate { kind: "prepared" | "work" | "plan"; lesson: string; labels: string[] }

/** Distinct content words as stems (a trailing "s" dropped), numbers left out: "Assignment 2 - Scientific papers (10p)" -> assignment, scientific, paper, 10p. */
const GENERIC_STEMS = ["exam", "test", "quiz", "mock", "fake", "practice", "lesson", "study", "session", "review", "revision", "course", "topic", "learn", "make", "want", "need", "please", "tentamen"];
const stems = (q: string): Set<string> => new Set(contentWords(q).filter((w) => !/^\d+$/.test(w)).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)));

/**
 * The learner's words (the topic the model wrote, its label, their last message) often NARROW what already exists ("choose the
 * topic for the Assignment 2 paper" is the prepared lesson "Paper selection"), and rarely contain every word of it. So: the
 * candidate that shares at least two content words with the words, tried in this order: a prepared plan first (its lesson is
 * ready and nothing is written again), then open StudyFlow work, then the course plan's lessons. Within a tier the best
 * share wins; a tie means nothing here is clear, and the next tier is tried. Undefined = make a topic lesson. Pure.
 * (10 Nov 2026: a prepared "t-paper-selection" went unused; a new plan for the topic sentence took 45 s and timed out.)
 */
export function resolveOpenLesson(words: string, candidates: readonly NamedCandidate[], ignore = ""): NamedCandidate | undefined {
	// Strict: the words the whole course shares (its own name) and the generic study words name no lesson in particular, so
	// they never count; a label must be mostly named (two of its distinctive words at least, and two in five) to be that lesson.
	const skip = new Set([...stems(ignore), ...GENERIC_STEMS]);
	const rawQ = stems(words);
	const q = new Set([...rawQ].filter((w) => !skip.has(w)));
	if (q.size < 2) return undefined;
	for (const kind of ["prepared", "work", "plan"] as const) {
		const scored = candidates.filter((c) => c.kind === kind).map((c) => {
			let best = { shared: 0, cover: 0 };
			for (const l of c.labels) {
				const own = [...stems(l)].filter((w) => !skip.has(w));
				let shared = own.filter((w) => q.has(w)).length;
				let cover = own.length ? shared / own.length : 0;
				// A label of two words or more that the words name in full is that lesson, generic words and all ("Other lesson").
				const raw = [...stems(l)];
				if (raw.length >= 2 && raw.every((w) => rawQ.has(w)) && shared < 2) { shared = 2; cover = 1; }
				if (shared > best.shared || (shared === best.shared && cover > best.cover)) best = { shared, cover };
			}
			return { c, ...best };
		}).filter((x) => x.shared >= 2 && x.cover >= 0.4).sort((a, b) => b.shared - a.shared || b.cover - a.cover);
		const top = scored[0];
		if (!top) continue;
		const next = scored.find((x) => x.c.lesson !== top.c.lesson);
		if (!next || next.shared < top.shared || next.cover < top.cover) return top.c;
	}
	return undefined;
}
