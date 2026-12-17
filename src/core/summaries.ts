/**
 * The summaries family: short texts the app writes about the learner's own study, cheaply and in the background. Pure
 * parts only (the inputs that decide whether a cached text is still good, the prompts, the cleaning of what a model
 * answers, the buttons); the cache and the model call live in src/server/summaries.ts.
 *
 *  - Today briefing: two or three plain sentences from the companion's context.
 *  - Session recap: what you worked on, what is solid, what is shaky, one next step, and a title that says what happened.
 *  - Concept line: what a concept is and why it matters for the learner's exam, from their own course material.
 */
import { blockLabel, taskTitle } from "./block-title.ts";
import { isMissed, pastWeek, upcomingDeadlines, ymd, type CompanionInput } from "./companion.ts";
import { COURSE_NAME_RULE, NOTE_WRITER_RULE, codeGlossary } from "./learner-recall.ts";

/** A stable short hash (FNV-1a, two lanes) of any JSON-able value: the cache key of an input. */
export function hashKey(value: unknown): string {
	const s = typeof value === "string" ? value : JSON.stringify(value);
	let a = 0x811c9dc5, b = 0x1b873593;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193) >>> 0;
		b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
	}
	return a.toString(36) + b.toString(36);
}

/**
 * Bump when a prompt or a cleaner changes: it is part of every cache key (briefing, recaps, concepts), so every text
 * written by the old prompt or cleaner is written again instead of being served for ever.
 */
export const SUMMARY_VERSION = 5;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

// ─── Today briefing ──────────────────────────────────────────────────────

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad2 = (n: number) => String(n).padStart(2, "0");
const hmOf = (ms: number) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const dateOf = (ms: number) => { const d = new Date(ms); return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const hoursOf = (min: number) => `${Math.round(min / 6) / 10} hours`;
const DAY_MS = 86_400_000;
const dayStart = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "Paper selection (Assignment 2, MB)": a StudyFlow block title taken apart; a work title with its dash set properly. */
const blockName = (title: string, course: string, name: (c: string) => string) => {
	const l = blockLabel(title, course);
	return `${l.title} (${[l.context, name(course)].filter(Boolean).join(", ")})`;
};
const workName = (title: string, course: string, name: (c: string) => string) => `${taskTitle(title)} (${name(course)})`;

export interface BriefingFact { text: string; /** Part of the code-written fallback sentence. */ core?: boolean }

/**
 * Every fact the briefing may state, computed by code from the calendar. The model only phrases these; the cache key is
 * these lines, so the briefing is rewritten only when the PLAN changed (a new day, a block added, removed or moved, a
 * deadline changed, a block marked done in StudyFlow). Nothing here moves with the clock or with minutes logged: the
 * day's blocks are the day's plan (no "under way", no "in two hours"), and hours left, cards due, shaky and fading
 * concepts are left to the live, code-drawn parts of the page.
 */
export function briefingFacts(input: CompanionInput, due: number): BriefingFact[] {
	const t = input.now.getTime(), today0 = dayStart(t);
	const name = (c: string) => (input.courseName ? input.courseName(c) : c) || c;
	const F: BriefingFact[] = [{ text: `Today is ${dateOf(t)}.` }];
	if (!input.connected) F.push({ text: "StudyFlow is not connected, so the schedule is unknown.", core: true });
	else if (input.blocks.length === 0) F.push({ text: "The calendar has not been read yet, so the schedule is unknown.", core: true });
	else {
		const from = Math.min(...input.blocks.map((b) => b.startMs));
		const todays = input.blocks.filter((b) => b.kind !== "other" && b.startMs >= today0 && b.startMs < today0 + DAY_MS).sort((a, b) => a.startMs - b.startMs);
		for (const b of todays) {
			F.push({ text: `Today ${hmOf(b.startMs)}-${hmOf(b.endMs)} (planned${b.done ? ", marked done in StudyFlow" : ""}): ${b.kind} ${blockName(b.title, b.course, name)}.`, core: true });
		}
		if (!todays.length && from <= today0) F.push({ text: "No study blocks are planned today.", core: true });
		// Earlier days only: today's blocks end through the day and would flip the counts.
		const { past, missed } = pastWeek({ ...input, now: new Date(today0 - 1) });
		if (past.length) {
			F.push({ text: `In the 14 days before today ${past.length} study blocks were planned, ${past.length - missed.length} done and ${missed.length} missed.`, core: true });
			for (const b of missed.slice(-3)) F.push({ text: `Missed: ${dateOf(b.startMs)} ${hmOf(b.startMs)} ${blockName(b.title, b.course, name)}.` });
		} else if (from <= today0 - 3 * DAY_MS) F.push({ text: "No study blocks were planned in the last days.", core: true });
		else F.push({ text: "The calendar does not reach back to the last days: say nothing about them." });
	}
	const ahead = upcomingDeadlines(input, 14).filter((d) => (d.remainingHours !== 0 || d.handIn) && d.when >= ymd(t)).slice(0, 6);
	ahead.forEach((d, i) => {
		const when = d.daysLeft === 0 ? "today" : d.daysLeft === 1 ? "tomorrow" : `${dateOf(Date.parse(`${d.when}T12:00:00`))} (${d.daysLeft} days from now)`;
		F.push({ text: `Due ${when}, ${d.kind}: ${d.parent ? `${taskTitle(d.title)} (part of ${taskTitle(d.parent)}, ${name(d.course)})` : d.handIn ? `${taskTitle(d.title)} hand-in (${name(d.course)})` : workName(d.title, d.course, name)}.`, ...(i < 2 ? { core: true } : {}) });
	});
	for (const c of input.courses) {
		if (c.examDate) {
			const days = Math.round((Date.parse(`${c.examDate}T00:00:00`) - today0) / DAY_MS);
			if (days >= 0 && days <= 30) F.push({ text: `Exam in ${c.title}: ${c.examDate}, ${days} days from now.` });
		}
	}
	return F;
}

/** What the briefing depends on: the facts it may state, so the cache key follows them (and nothing else). */
export const briefingInputs = (input: CompanionInput, due: number): unknown => briefingFacts(input, due).map((f) => f.text);
export const briefingKey = (input: CompanionInput, due: number) => hashKey([SUMMARY_VERSION, briefingInputs(input, due)]);

export const BRIEFING_SYSTEM = "You write the short note at the top of a student's study app. You are given a list of facts. Write like a calm friend who has read their plan: plain words, no jargon, no greeting, no markdown, no lists, no emoji. You only rephrase the facts you are given: you never add a fact, a number, a date or a time of your own.";

export function briefingPrompt(facts: readonly BriefingFact[]): string {
	return [
		"FACTS (the only things you may state):",
		...facts.map((f) => `- ${f.text}`),
		"",
		"Write two or three short sentences in total, under 60 words, each on its own line. Cover, in this order and only where the facts have something to say: what matters today; what was missed in the days before (say it without blame); what is due soon. Present today's blocks as the day's plan (\"today you have ...\"): never say a block is under way, over, upcoming or coming in some hours, because the page is read at any time of day. Name the courses and things by their names. Speak to the student as \"you\". Write every number as digits and copy dates and times exactly as the facts give them. Do not state anything the facts do not say; if a fact says the schedule is unknown, say so and nothing about the schedule. Answer with the sentences only.",
	].join("\n");
}

const NUMBER_WORDS = "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred";
const SENSITIVE = new RegExp(`\\d+(?:[.:]\\d+)*|\\b(?:${NUMBER_WORDS}|${[...WEEKDAYS, ...MONTHS].join("|")})\\b`, "gi");
/** Every number, number word, weekday and month a text states. */
const sensitiveTokens = (s: string) => (s.match(SENSITIVE) ?? []).map((x) => x.toLowerCase());

const WORD_VALUE: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30 };

/**
 * The first number, date or time in the text that none of the facts has; null when every one is a fact's own. A count
 * word ("two blocks") is fine when the facts hold that number or that many "Today" or "Due" lines.
 */
export function inventedToken(text: string, facts: readonly BriefingFact[]): string | null {
	const joined = facts.map((f) => f.text).join("\n");
	const known = new Set(sensitiveTokens(joined));
	const counts = new Set([facts.filter((f) => f.text.startsWith("Today ") && /^Today \d/.test(f.text)).length, facts.filter((f) => f.text.startsWith("Due ")).length, facts.filter((f) => f.text.startsWith("Missed:")).length]);
	return sensitiveTokens(text).find((x) => {
		if (known.has(x)) return false;
		const v = WORD_VALUE[x];
		return !(v !== undefined && (known.has(String(v)) || counts.has(v)));
	}) ?? null;
}

/** Joins readable pieces: "A", "A and B", "A, B and C". */
const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * The words code writes when the model's answer is unusable or states something the facts do not: at most three
 * short sentences, the next blocks first, then what is due soonest, then the biggest remaining work. Never cut.
 */
export function plainBriefing(input: CompanionInput, due: number): string {
	if (!input.connected) return "StudyFlow is not connected, so your schedule is unknown.";
	if (input.blocks.length === 0) return "Your calendar has not been read yet, so your schedule is unknown.";
	const t = input.now.getTime(), today0 = dayStart(t);
	const name = (c: string) => (input.courseName ? input.courseName(c) : c) || c;
	const out: string[] = [];
	const next = input.blocks.filter((b) => b.kind === "study" && b.startMs >= today0 && b.startMs < today0 + DAY_MS).sort((a, b) => a.startMs - b.startMs);
	const groups = new Map<string, number[]>();
	for (const b of next) { const k = blockName(b.title, b.course, name); groups.set(k, [...(groups.get(k) ?? []), b.startMs]); }
	if (groups.size) out.push(`Today you have ${andList([...groups].slice(0, 2).map(([k, ts]) => `${k} at ${andList(ts.map(hmOf))}`))}.`);
	const ahead = upcomingDeadlines(input, 14).filter((d) => d.remainingHours !== 0 && d.when >= ymd(t));
	const when = (d: { daysLeft: number; when: string }) => (d.daysLeft === 0 ? "today" : d.daysLeft === 1 ? "tomorrow" : `on ${dateOf(Date.parse(`${d.when}T12:00:00`))}`);
	const left = (_h?: number) => "";
	const first = ahead[0];
	if (first) out.push(`${workName(first.title, first.course, name)} is due ${when(first)}${left(first.remainingHours)}.`);
	const big = ahead.slice(1).filter((d) => (d.remainingHours ?? 0) > 0).sort((a, b) => (b.remainingHours ?? 0) - (a.remainingHours ?? 0))[0];
	if (big && out.length < 3) out.push(`The most work left is ${workName(big.title, big.course, name)}, due ${when(big)}${left(big.remainingHours)}.`);
	return out.length ? out.join(" ") : "Nothing is planned or due soon.";
}

const ABBREV = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|fig|eq|no|dr|prof|mr|mrs|ms|st|[a-z])$/i;
/**
 * Splits prose into sentences. A stop ends a sentence only when whitespace and then a capital letter, a digit or a
 * quote follow it, and the word before it is not an abbreviation ("e.g.", "vs.", "Fig.") or a single letter; "4.5"
 * and "v1.2" have no whitespace after the dot, so they never split.
 */
export function splitSentences(text: string): string[] {
	const out: string[] = [];
	let from = 0;
	const re = /[.!?]+["”')]?(?=\s+["“(]?[A-Z0-9])/g;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		const end = m.index + m[0].length;
		if (m[0].startsWith(".") && ABBREV.test(text.slice(from, m.index))) continue;
		out.push(text.slice(from, end).trim());
		from = end;
	}
	const rest = text.slice(from).trim();
	if (rest) out.push(rest);
	return out;
}

const stripMarks = (s: string) => s.replace(/[*_`#>]+/g, "").replace(/^\s*(?:[-•]|\d+[.)])\s+/, "").replace(/^["“]|["”]$/g, "").trim();

/** What a model answered, made fit to show: plain text, at most three sentences and 420 characters; null when nothing usable. */
export function cleanBriefing(text: string): string | null {
	// The prompt asks for one sentence per line; a line is never cut, so no sentence-trimming guesswork is needed for it.
	const lines = text.split(/\n+/).map((l) => oneLine(stripMarks(l))).filter(Boolean);
	const sentences = lines.length > 1 ? lines : splitSentences(lines[0] ?? "");
	const t = sentences.slice(0, 3).join(" ").trim();
	if (t.length < 12) return null;
	return clip(t, 420);
}

export interface BriefingAction { label: string; href: string }
/** The buttons under the briefing: the review when cards are due, and a way into the course whose exam is nearest. */
export function briefingActions(input: CompanionInput, due: number): BriefingAction[] {
	const out: BriefingAction[] = [];
	if (due > 0) out.push({ label: `Review ${due}`, href: "/review" });
	const soon = input.courses.filter((c) => c.examDate).map((c) => ({ c, days: Math.round((Date.parse(`${c.examDate}T00:00:00`) - Date.parse(`${ymd(input.now.getTime())}T00:00:00`)) / 86_400_000) }))
		.filter((x) => x.days >= 0 && x.days <= 30).sort((a, b) => a.days - b.days)[0];
	if (soon && out.length < 2) out.push({ label: soon.c.title, href: `/folder/${encodeURIComponent(soon.c.slug)}` });
	return out;
}

/** The first message of the companion chat the briefing opens: the briefing is what the learner is answering. */
export function briefingOpening(briefing: string): string {
	return `This is what my Today page told me:\n\n${briefing}\n\nTake it from there: what should I do first, and why?`;
}

// ─── Session recap and title ─────────────────────────────────────────────

export interface Recap {
	/** What happened, as a title: "TLB: why one walk costs four reads". */
	title: string;
	/** One line for the session list. */
	line: string;
	/** What you worked on. */
	worked: string;
	solid: string[];
	shaky: string[];
	/** One next step. */
	next: string;
}

export const RECAP_SYSTEM = "You write the wrap-up of one study session for the person who just had it. Plain words, no jargon, no praise, no markdown. Only what the transcript shows: never invent a result. " + NOTE_WRITER_RULE + " " + COURSE_NAME_RULE;

export function recapPrompt(o: { codes?: readonly { code: string; name: string }[]; transcript: string; kind: "teach" | "practice"; course?: string; lesson?: string; held?: string; currentTitle: string }): string {
	return [
		`A ${o.kind === "practice" ? "practice" : "teaching"} session${o.course ? ` in ${o.course}` : ""}${o.lesson ? `, lesson "${o.lesson}"` : ""}. Its title now: "${o.currentTitle}".`,
		o.held ? `The teacher's own notes on how it went: ${o.held}` : "",
		codeGlossary(o.codes),
		"",
		"TRANSCRIPT (the start, then the end):",
		o.transcript,
		"",
		"Answer with one JSON object and nothing else, with these keys:",
		"\"title\": what happened, as a title of at most 8 words that names the idea and the point, like \"TLB: why one walk costs four reads\". Not \"Concept: ...\", not a question, no quotation marks inside.",
		"\"line\": one sentence of at most 16 words for a list row, about what they got out of it.",
		"\"worked\": one sentence: what they worked on.",
		"\"solid\": up to 3 short items their own answers showed they can do now (empty list if the transcript shows none).",
		// 8 Nov 2026: a recap listed "UPGO's meaning" (the teacher could not answer it), "the three gates" (asked, never taught)
		// and "which paper to pick" (a task) as the learner's weak spots. Shaky is about what THEY know, from THEIR answers.
		"\"shaky\": up to 3 short items their own answers got wrong or missed, or that they said they are unsure of (empty list if none). Never a question the teacher left unanswered, a topic not reached or a task not done yet: those say nothing about what they know; the most important one goes in next.",
		"\"next\": one concrete next step, one sentence.",
	].filter((x) => x !== "").join("\n");
}

const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => clip(oneLine(x), 90)).filter(Boolean).slice(0, 3) : []);
const plain = (v: unknown, n: number) => (typeof v === "string" ? clip(oneLine(v.replace(/[*_`#]+/g, "")), n) : "");

/** The model's JSON, tolerant of a code fence or a sentence around it. null when it is not a usable recap. */
export function parseRecap(text: string): Recap | null {
	const start = text.indexOf("{"), end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	let raw: Record<string, unknown>;
	try { raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>; } catch { return null; }
	const title = plain(raw.title, 80).replace(/^["“]|["”]$/g, ""), line = plain(raw.line, 140), worked = plain(raw.worked, 220), next = plain(raw.next, 200);
	if (!title || !line || !worked) return null;
	return { title, line, worked, solid: strList(raw.solid), shaky: strList(raw.shaky), next };
}

/** A title the app made from the request rather than from what happened: a button's label, a quoted question, a bare name. */
export function isPlaceholderTitle(title: string): boolean {
	return /^(untitled session|concept:|practice:|lesson \d|today$)/i.test(title.trim()) || title.trim().length === 0;
}

// ─── Concept line ────────────────────────────────────────────────────────

export const CONCEPT_SYSTEM = "You write one line about a concept for a student's study app, from the course material you are given. Plain words, no jargon beyond the concept's own name, no markdown.";

export function conceptPrompt(o: { name: string; courses: { title: string; examDate?: string }[]; definitions: string[]; snippets: string[]; needs: string[]; usedFor: string[] }): string {
	return [
		`Concept: ${o.name}`,
		o.courses.length ? `Courses: ${o.courses.map((c) => `${c.title}${c.examDate ? ` (exam ${c.examDate})` : ""}`).join("; ")}` : "",
		o.definitions.length ? `How the material defines it:\n${o.definitions.slice(0, 3).map((d) => `- ${clip(oneLine(d), 300)}`).join("\n")}` : "",
		o.snippets.length ? `Where the material uses it:\n${o.snippets.slice(0, 4).map((d) => `- ${clip(oneLine(d), 240)}`).join("\n")}` : "",
		o.needs.length ? `It builds on: ${o.needs.join(", ")}.` : "",
		o.usedFor.length ? `It leads to: ${o.usedFor.join(", ")}.` : "",
		"",
		"Write ONE sentence of at most 35 words: what it is, then why it matters for this student's exam (what they would be asked to do with it). Use only what the material says; if it does not say why it matters, say only what it is. Answer with the sentence only.",
	].filter(Boolean).join("\n");
}

export function cleanConceptLine(text: string): string | null {
	const t = oneLine(stripMarks(text));
	if (t.length < 15) return null;
	const first = splitSentences(t)[0] ?? t;
	return clip(first.length < 20 && t.length > first.length ? t : first, 300);
}
