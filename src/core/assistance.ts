/**
 * Who does the work (docs/LESSON_ARCHITECTURE.md 14; 10 Nov 2026, the user): "I'm the one that's supposed to be doing
 * almost everything", unless the work is due within hours. The learner does the work that is the skill (deciding,
 * searching, reading, judging, deriving, writing, coding); the tutor steps them through it one decision at a time and
 * helps on a ladder, from letting them drive to a worked step (contingent tutoring: Wood, Wood and Middleton 1978;
 * hint sequences: VanLehn 2006). Time left decides where help starts (the assistance dilemma, Koedinger and Aleven 2007:
 * help buys performance now at the cost of learning, so it pays only when the work must get done now).
 *
 * Pure. The IO side (src/server/session-brief.ts) finds the dated work a session serves; the brief carries one line
 * built here, and the agent (src/agent/teacher-agent.ts) reads that line back each turn, together with what the learner
 * said about time themselves, which can only make it sooner (their word about their own week is fact).
 */

import { isAnswerRequest, isDontKnowText } from "./answer-request.ts";

/** 0 they drive · 1 a question that turns their attention · 2 where to look or what to try · 3 part of it done with them · 4 a worked step. */
export type Rung = 0 | 1 | 2 | 3 | 4;
export const RUNG_NAMES = ["they drive", "a nudge", "a pointer", "part of it", "a worked step"] as const;

/** From this rung on, the tutor may do part of the learner's work with them (find candidates, do a first step). */
export const DOES_THE_WORK_FROM: Rung = 3;

const HOUR = 3_600_000;

/** Where help starts, from the hours left before the work is due: days away, they drive; hours away, a worked step. */
export function rungForHours(hoursLeft: number | undefined): Rung {
	if (hoursLeft === undefined || !Number.isFinite(hoursLeft)) return 0;
	if (hoursLeft <= 3) return 4;
	if (hoursLeft <= 8) return 3;
	if (hoursLeft <= 24) return 2;
	if (hoursLeft <= 48) return 1;
	return 0;
}

/** The work is due within hours: help may do part of it, and a lesson for it starts at once rather than wait for its plan. */
export const dueWithinHours = (hoursLeft: number | undefined): boolean => rungForHours(hoursLeft) >= DOES_THE_WORK_FROM;

const HELP_PREFIX = "Help starts at: ";

/**
 * The brief's line for the dated work this session serves. It names the rung and what it means, never a date or an
 * hour (a lesson never says when something is due), so the teacher weighs time without being able to recite it.
 */
export function helpBriefLine(served: { title: string; hoursLeft: number }, opts: { lesson?: boolean } = {}): string {
	const rung = rungForHours(served.hoursLeft);
	const t = `"${served.title}"`;
	const what = [
		`${t} is days away: they make each decision and do the work while you step them through it, one small step at a time and theirs to continue, and there is time to let them try a poor choice and learn from it.`,
		`${t} is a day or two away: they still make each decision and do the work, one small step at a time; keep detours short.`,
		`${t} is due within a day: no planned stumbles; say where to look and what to try, and the decisions stay theirs.`,
		`${t} is due within hours: do part of it with them (the first step together, or two or three candidates for them to judge) so it gets done; what they hand in stays in their words.`,
		`${t} is due very soon: work through it with them, one worked step at a time; what they hand in stays in their words.`,
	][rung];
	const time = rung >= DOES_THE_WORK_FROM ? ` Say once that time is short${opts.lesson ? ", never when it is due" : ""}.` : opts.lesson ? " Never say when it is due." : "";
	return `${HELP_PREFIX}${RUNG_NAMES[rung]}. ${what}${time}`;
}

const HELP_LINE_RE = new RegExp(`^${HELP_PREFIX}(${RUNG_NAMES.join("|")})\\.`, "m");

/** The rung a brief's help line names, read back from the session context; undefined when it has none. */
export function helpRungIn(context: string | undefined): Rung | undefined {
	const m = context ? HELP_LINE_RE.exec(context) : null;
	return m ? (RUNG_NAMES.indexOf(m[1] as (typeof RUNG_NAMES)[number]) as Rung) : undefined;
}

// --- What the learner says about when it is due ---------------------------------------------------------------------

const NUMBERS: Record<string, number> = {
	a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
	"a couple": 2, "a couple of": 2, "a few": 3, "half a": 0.5, "half an": 0.5, en: 1, ett: 1, "två": 2, tre: 3, fyra: 4, fem: 5, sex: 6, "några": 3,
};
const QTY = String.raw`(\d+(?:[.,]\d+)?|a couple(?: of)?|a few|half an?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|en|ett|två|tre|fyra|fem|sex|några)`;
const UNIT = String.raw`(hours?|hrs?|h|minutes?|mins?|days?|timmar|timme|minuter|dagar|dag)`;
/** Words that make a time a deadline: due, a deadline, handing in, or having to finish or send it. */
const DUE = String.raw`\b(?:due|deadline|submit(?:ted)?|hand(?:ed|ing)? (?:it |this |that )?in|turn(?:ed)? (?:it |this )?in|(?:need|needs|have|has|got) to (?:finish|submit|send|hand (?:it |this )?in|get (?:it|this) (?:done|in))|needs? to be (?:done|finished|submitted|in)|lämnas? in|inlämning|ska (?:vara )?(?:in|klar))`;
const GAP = String.raw`[^.?!\n]{0,40}?`;

/** Every pattern is tied to a deadline word: "two hours left" alone is as likely the block as the work, and the time a
 *  learner has in this sitting is not when the work is due. */
const RELATIVE: RegExp[] = [
	new RegExp(String.raw`${DUE}${GAP}\b(?:in|within|om|inom)\s+${QTY}\s+${UNIT}\b`, "i"),
	new RegExp(String.raw`\b(?:in|within|om|inom)\s+${QTY}\s+${UNIT}\b${GAP}${DUE}`, "i"),
	new RegExp(String.raw`\b${QTY}\s+${UNIT}\s+(?:left\s+)?(?:before|until|till|to|tills|innan)\b${GAP}${DUE}`, "i"),
	new RegExp(String.raw`${DUE}${GAP}\b${QTY}\s+${UNIT}\s+(?:from now|away|left|kvar)\b`, "i"),
];
const TODAY = new RegExp(String.raw`${DUE}${GAP}\b(tonight|today|this (?:evening|afternoon|morning)|by midnight|by (?:the )?end of (?:the )?day|i ?kväll|i ?dag)\b`, "i");
const TOMORROW = new RegExp(String.raw`${DUE}${GAP}\b(?:tomorrow|i ?morgon)(\s+(?:morning|förmiddag))?\b`, "i");
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAYS_SV = ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"];
const WEEKDAY = new RegExp(String.raw`${DUE}${GAP}\b(${[...WEEKDAYS, ...WEEKDAYS_SV].join("|")})\b`, "i");

const unitHours = (unit: string): number => (/^(?:m|minut)/i.test(unit) ? 1 / 60 : /^(?:d|dag)/i.test(unit) ? 24 : 1);
const qty = (q: string): number => {
	const k = q.toLowerCase().trim();
	return /^\d/.test(k) ? Number(k.replace(",", ".")) : NUMBERS[k] ?? Number.NaN;
};
const atClock = (ms: number, addDays: number, hour: number, minute: number) => {
	const d = new Date(ms);
	d.setDate(d.getDate() + addDays);
	d.setHours(hour, minute, 0, 0);
	return d.getTime();
};

/**
 * When the work is due, as this one message says it, or undefined when it says nothing of the kind. Relative times count
 * from when it was said (`atMs`): "it's due in two hours", "3 hours until the deadline", "I need to submit it tonight",
 * "the deadline is tomorrow morning", "due Friday", "lämnas in om två timmar".
 */
export function statedDueAt(text: string, atMs: number): number | undefined {
	const t = text.toLowerCase().replace(/[’`]/g, "'");
	for (const re of RELATIVE) {
		const m = re.exec(t);
		if (!m) continue;
		const n = qty(m[1]!);
		if (Number.isFinite(n) && n > 0) return atMs + n * unitHours(m[2]!) * HOUR;
	}
	if (TODAY.test(t)) return atClock(atMs, 0, 23, 59);
	const tomorrow = TOMORROW.exec(t);
	if (tomorrow) return tomorrow[1] ? atClock(atMs, 1, 9, 0) : atClock(atMs, 1, 23, 59);
	const wd = WEEKDAY.exec(t);
	if (wd) {
		const name = wd[1]!.toLowerCase();
		const target = Math.max(WEEKDAYS.indexOf(name), WEEKDAYS_SV.indexOf(name));
		return atClock(atMs, (target - new Date(atMs).getDay() + 7) % 7, 23, 59);
	}
	return undefined;
}

type Msg = { role?: string; content?: unknown; timestamp?: number };
const textOf = (m: Msg): string =>
	typeof m.content === "string" ? m.content : Array.isArray(m.content) ? (m.content as { type?: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ") : "";

/** A stated deadline that passed this long ago is history, not pressure. */
const STALE_AFTER = 6 * HOUR;

/** The newest thing the learner said about when the work is due, as hours left now; undefined when they said nothing. */
export function statedHoursLeft(messages: readonly unknown[], nowMs: number): number | undefined {
	const list = messages as Msg[];
	for (let i = list.length - 1; i >= 0; i--) {
		const m = list[i]!;
		if (m.role !== "user") continue;
		const at = statedDueAt(textOf(m), typeof m.timestamp === "number" ? m.timestamp : nowMs);
		if (at === undefined) continue;
		return at < nowMs - STALE_AFTER ? undefined : Math.max(0, (at - nowMs) / HOUR);
	}
	return undefined;
}

/** What they would otherwise find, choose or write themselves. Not "options": asking what the options are is the
 *  structure the doctrine gives, not a hand-off. */
const WORK = String.raw`(?:(?:a|an|the|some|one|two|three|a few|\d+|my|our) )?(?:(?:good|relevant|recent|suitable) )?(?:papers?|articles?|sources?|topics?|references?|candidates|email|essay|report)`;
/** With "for me" the hand-off is explicit, so the object may be anything of theirs ("do it for me", "solve this for me"). */
const ANY_WORK = String.raw`(?:${WORK}|(?:the |my )?(?:assignment|solution|code)|it|this|them|one)`;
/** "Can you just find me some papers", "pick one for me", "write the email for me", "you choose the topic": a request to
 *  have their work done for them. Narrow on purpose: "can you find the assignment brief" is legwork the app does. */
const DO_IT_FOR_ME: readonly RegExp[] = [
	new RegExp(String.raw`\b(?:find|pick|choose|select|decide on|write|draft|solve|code|do)\s+${ANY_WORK}\s+for me\b`, "i"),
	new RegExp(String.raw`\b(?:can|could|would|will) you (?:just |please )?(?:find|pick|choose|select|write|draft)\s+(?:me\s+)?${WORK}\b`, "i"),
	new RegExp(String.raw`\b(?:just )?(?:find|get|give|send|pick|choose) me\s+${WORK}\b`, "i"),
	new RegExp(String.raw`\byou (?:pick|choose|decide on|select)\s+${WORK}\b`, "i"),
	/\b(?:hitta|välj|skriv|gör)\b[^.?!\n]{0,30}åt mig/i,
];
export const asksToDoTheirWork = (text: string): boolean => DO_IT_FOR_ME.some((re) => re.test(text));

// --- One turn -------------------------------------------------------------------------------------------------------

export interface HelpTurn {
	/** Where help starts now: the brief's line, raised by what the learner said about time; 0 with neither. Time only: it gates doing their work. */
	base: Rung;
	/** The rung the State block shows: the higher of `base` and what their load calls for. */
	rung: Rung;
	/** How loaded they are, and the signals it was read from. */
	load: Load;
	signals: LoadSignals;
	from: "said" | "brief" | "default";
	/** Lines for the teacher's "This turn" note; empty when nothing about help needs saying this turn. */
	lines: string[];
}

/** Where help starts this turn, and what the teacher must hear about it. `context`: the session context, with the brief. */
export function helpTurn(input: { context?: string; messages: readonly unknown[]; nowMs: number }): HelpTurn {
	const fromBrief = helpRungIn(input.context);
	const briefRung = fromBrief ?? 0;
	const said = statedHoursLeft(input.messages, input.nowMs);
	const saidRung = said !== undefined ? rungForHours(said) : undefined;
	// What they said only ever raises it: a date they mention may belong to other work, and the brief already holds this one's.
	const base = Math.max(briefRung, saidRung ?? 0) as Rung;
	const from: HelpTurn["from"] = saidRung !== undefined && saidRung > briefRung ? "said" : fromBrief !== undefined ? "brief" : "default";
	const lines: string[] = [];
	if (from === "said") {
		lines.push(base >= DOES_THE_WORK_FROM
			? `They said it is due sooner than the planner shows, and their word counts: help starts at ${RUNG_NAMES[base]} now. No planned stumbles or detours; do part of it with them so it gets done, and say once that time is short.`
			: `They said it is due sooner than the planner shows, and their word counts: help starts at ${RUNG_NAMES[base]} now. Keep detours short; the decisions and the work stay theirs.`);
	}
	const list = input.messages as Msg[];
	let last: Msg | undefined;
	for (let i = list.length - 1; i >= 0 && !last; i--) if (list[i]!.role === "user") last = list[i];
	if (last && base < DOES_THE_WORK_FROM && asksToDoTheirWork(textOf(last))) {
		lines.push("They asked you to do their work for them, and there is time for it to stay theirs. No lecture: one plain clause of why, then one rung more help on the decision in front of them (its options and what each means, where to look, or the step shown on a similar case).");
	}
	const signals = loadSignalsOf(input.messages);
	return { base, rung: higherRung(base, rungForLoad(signals)), load: loadOf(signals), signals, from, lines };
}

// --- The research tool, in a lesson ---------------------------------------------------------------------------------

/** A research question that finds what the learner will pick from or hand in (candidates, sources, a list), whatever it is labelled. */
const FINDS_FOR_THEM: readonly RegExp[] = [
	/\b(?:list|find|suggest|recommend|give|pick|choose|select|identify|collect|gather|compile|curate|search for|look for)\b[^.?!\n]{0,60}\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|several|a few|some|a list of|candidates?|options?)\b[^.?!\n]{0,60}\b(?:papers?|articles?|studies|publications?|sources?|topics?|projects?|datasets?|repos(?:itories)?|theses)\b/i,
	/\b(?:student|learner)\b[^.?!\n]{0,40}\b(?:to pick|to choose|to select|must pick|must choose|will pick|will choose|can pick|can choose)\b/i,
];
export const findsForThem = (text: string): boolean => FINDS_FOR_THEM.some((re) => re.test(text));

/** The research call's refusal when it would do the learner's work while there is time for them to do it. */
export function researchForThemRefusal(base: Rung): string {
	return `Not dispatched: this would find what the learner is to search, judge or choose, and help starts at ${RUNG_NAMES[base]}, so that work is theirs. Step them through it instead: the decision in front of them, its options and what each means for them; they choose, then search and read themselves. Research only to brief yourself or to check what they found (for: "me" or "check"), never to hand them a list.`;
}

// --- Room and load: the other two things that set where help starts (10 Nov review, B5) --------------------------------

/** How much the learner may explore before the work must move: none (decide for them in small pieces), short, open. */
export type Room = "none" | "short" | "open";
export type Load = "low" | "raised" | "high";

/** Time and work left decide the room. `timeRung`: from the hours left (rungForHours); `minutesLeft`: the plan's steps still ahead. */
export function room(input: { timeRung: Rung; hoursLeft?: number; minutesLeft?: number }): Room {
	if (input.timeRung >= DOES_THE_WORK_FROM) return "none";
	let level = input.timeRung === 0 ? 2 : 1;
	// Work left that takes more than 60% of the hours left leaves no slack to wander in: one notch less.
	if (input.hoursLeft !== undefined && Number.isFinite(input.hoursLeft) && input.minutesLeft !== undefined && input.minutesLeft / 60 > input.hoursLeft * 0.6) level--;
	return (["none", "short", "open"] as const)[Math.max(0, level)]!;
}

/** What the transcript shows of how loaded the learner is. All counts come from their recent moves and the tutor's recent terms. */
export interface LoadSignals {
	/** Of their last three moves, how many said they are overloaded, lost or tired. */
	overloaded: number;
	/** "I don't know" moves (typed or the card's choice) among their last six. */
	dontKnow: number;
	/** Wrong answers among their last six. */
	misses: number;
	/** Their newest moves in a row that made no progress (an "I don't know", a miss, an overload word, a request for the answer). */
	stallRun: number;
	/** Terms the tutor introduced in its last two messages that nothing earlier in the chat held (**bold** or `code` spans). */
	newTerms: number;
}

const OVERLOAD = /\b(?:overwhelm\w*|too much|too many|too fast|slow down|confus\w*|lost|no clue|can'?t (?:think|follow|focus|keep up)|brain(?:'s| is)? (?:fried|dead|melting)|exhausted|tired|fattar inte|för mycket|trött)\b/i;

type Move = { kind: "words"; text: string } | { kind: "answer"; correct?: boolean; dontKnow?: boolean };
const GRADED_TOOLS = new Set(["quiz", "explain", "probe", "recall"]);

/** The learner's moves, oldest first: what they typed and the cards they answered (dismissed cards left out). */
function movesOf(messages: readonly unknown[]): Move[] {
	const out: Move[] = [];
	for (const m of messages as (Msg & { toolName?: string; isError?: boolean; details?: unknown })[]) {
		if (m.role === "user") {
			const text = textOf(m).trim();
			if (text) out.push({ kind: "words", text });
		} else if (m.role === "toolResult" && GRADED_TOOLS.has(m.toolName ?? "") && !m.isError) {
			const d = (m.details ?? {}) as { dontKnow?: unknown; correct?: unknown; dismissed?: unknown };
			if (d.dismissed === true) continue;
			out.push({ kind: "answer", ...(d.correct === true || d.correct === false ? { correct: d.correct } : {}), ...(d.dontKnow === true ? { dontKnow: true } : {}) });
		}
	}
	return out;
}

const isStall = (mv: Move): boolean =>
	mv.kind === "answer" ? mv.dontKnow === true || mv.correct === false : isDontKnowText(mv.text) || OVERLOAD.test(mv.text) || isAnswerRequest(mv.text);

const TERM = /\*\*([^*\n]{2,40})\*\*|`([^`\n]{2,40})`/g;
const visibleText = (m: Msg & { content?: unknown }): string => {
	if (!Array.isArray(m.content)) return textOf(m);
	return (m.content as { type?: string; text?: string; name?: string; arguments?: { message?: unknown } }[])
		.map((b) => (b.type === "text" ? b.text ?? "" : b.type === "toolCall" && b.name === "send_to_user" && typeof b.arguments?.message === "string" ? b.arguments.message : ""))
		.join("\n");
};

/** Terms in the tutor's last two messages that the chat had not held before them. */
function newTermsIn(messages: readonly unknown[]): number {
	const list = messages as Msg[];
	const spoken: number[] = [];
	for (let i = list.length - 1; i >= 0 && spoken.length < 2; i--) if (list[i]!.role === "assistant" && visibleText(list[i]!).trim()) spoken.push(i);
	if (!spoken.length) return 0;
	const first = spoken[spoken.length - 1]!;
	const before = list.slice(0, first).map((m) => visibleText(m).toLowerCase()).join("\n");
	const fresh = new Set<string>();
	for (const i of spoken) for (const m of visibleText(list[i]!).matchAll(TERM)) {
		const t = (m[1] ?? m[2] ?? "").trim().toLowerCase();
		if (t && !before.includes(t)) fresh.add(t);
	}
	return fresh.size;
}

/** Load signals from the transcript: the learner's words, stalls, misses and how many new terms the tutor just added. */
export function loadSignalsOf(messages: readonly unknown[]): LoadSignals {
	const moves = movesOf(messages);
	const recent = moves.slice(-6);
	let stallRun = 0;
	for (let i = moves.length - 1; i >= 0 && isStall(moves[i]!); i--) stallRun++;
	return {
		overloaded: moves.slice(-3).filter((mv) => mv.kind === "words" && OVERLOAD.test(mv.text)).length,
		dontKnow: recent.filter((mv) => (mv.kind === "answer" ? mv.dontKnow === true : isDontKnowText(mv.text))).length,
		misses: recent.filter((mv) => mv.kind === "answer" && mv.correct === false).length,
		stallRun,
		newTerms: newTermsIn(messages),
	};
}

/** Low, raised or high. An overload word counts double: it is the learner saying so. */
export function loadOf(s: LoadSignals): Load {
	const score = 2 * s.overloaded + s.dontKnow + s.misses + (s.stallRun >= 2 ? 1 : 0) + (s.newTerms >= 4 ? 1 : 0) + (s.newTerms >= 6 ? 1 : 0);
	return score >= 4 ? "high" : score >= 2 ? "raised" : "low";
}

/** Where help starts for this load: low they drive, raised a nudge, high a pointer; two turns without progress raise it one more (never past part of it). */
export function rungForLoad(s: LoadSignals): Rung {
	const base = { low: 0, raised: 1, high: 2 }[loadOf(s)];
	return Math.min(3, base + (s.stallRun >= 2 ? 1 : 0)) as Rung;
}

/** The higher of two rungs: help is the more generous of what time and load call for. */
export const higherRung = (a: Rung, b: Rung): Rung => (a >= b ? a : b);
