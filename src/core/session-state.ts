/**
 * The State block (10 Nov review, section 3): the small state the teacher chooses each turn's move from, computed in code,
 * in one place, from the chat and the step card the session context carries. The model picks a move; it does not have to
 * work the state out of prose. Pure.
 *
 *   State:
 *   - Step: <title of the open step> (theirs | together | mine)
 *   - Uses: <one or two things on their record this step stands on: held | shaky | said, not shown> | nothing on record
 *   - Bring back: <one thing learned before that is slipping and fits this step> | nothing
 *   - Room to explore: none | short | open
 *   - Load: low | raised | high
 *   - Help starts at: they drive | nudge | pointer | part | worked step | none until they hand in
 *   - Ear: listening | reading
 *   - Seen this session: <short list of what they have seen or said that matters>
 *   - Questions asked this session: <N> (only once one has been asked; counted in code, never from memory)
 *   - Lately: <how your last turns opened, how many ended on a card, repeated opening words> (information, not an instruction)
 *
 * Help is the higher of what time (the brief, what they said about when it is due) and load (their words, stalls, misses,
 * new terms) call for, and the step's own starting rung. The card prints the step; `owner` is read from it when the plan
 * names one, else it follows the help rung: theirs up to a pointer, together at part of it, mine at a worked step.
 */
import { DOES_THE_WORK_FROM, helpTurn, higherRung, room, rungForHours, statedHoursLeft, type HelpTurn, type Rung } from "./assistance.ts";
import { HELP_RUNGS } from "./contracts/runbook.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { factsLines, MOVE_TOOLS, type OpeningFacts } from "./opening-facts.ts";

export type Owner = "theirs" | "together" | "mine";
export const STATE_RUNG_NAMES = ["they drive", "nudge", "pointer", "part", "worked step"] as const;

type Block = { type?: string; name?: string; text?: string; arguments?: Record<string, unknown> };
type Msg = { role?: string; toolName?: string; isError?: boolean; content?: unknown; details?: unknown };
const blocks = (m: Msg): Block[] => (Array.isArray(m.content) ? (m.content as Block[]) : typeof m.content === "string" ? [{ type: "text", text: m.content }] : []);
const textOf = (m: Msg): string => blocks(m).map((b) => b.text ?? "").join(" ").replace(/\s+/g, " ").trim();
const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);

/** What the step card in the session context says about the open step. `id`: "s3", or "opening" before the first step. */
export interface OpenStep { id?: string; title: string; owner?: Owner; help?: Rung; minutesLeft?: number }

/** Reads the open step from the card (runbook-context.ts); undefined when the session has no plan card. */
export function openStepIn(context: string | undefined): OpenStep | undefined {
	if (!context) return undefined;
	const now = /^Now: (\S+) "([^"\n]+)"/m.exec(context);
	const opening = /^OPENING \([^)\n]*\): ([^\n]*?)\.$/m.exec(context);
	const title = now?.[2] ?? (opening ? `the opening, ${opening[1]}` : undefined);
	if (!title) return undefined;
	const owner = /^Owner: (theirs|together|mine)\b/m.exec(context)?.[1] as Owner | undefined;
	const helpName = /^HELP from (they drive|a nudge|a pointer|part of it|a worked step)/m.exec(context)?.[1];
	const help = helpName ? (["they drive", "a nudge", "a pointer", "part of it", "a worked step"].indexOf(helpName) as Rung) : undefined;
	const left = /^Plan left: \d+ steps?, about (\d+) min/m.exec(context)?.[1];
	const id = now?.[1] ?? (opening ? "opening" : undefined);
	return { ...(id ? { id } : {}), title, ...(owner ? { owner } : {}), ...(help !== undefined ? { help } : {}), ...(left ? { minutesLeft: Number(left) } : {}) };
}

/** A step's owner from its help rung when the plan names none: theirs until the tutor may do part of it with them. */
export const ownerForRung = (rung: Rung): Owner => (rung >= 4 ? "mine" : rung >= DOES_THE_WORK_FROM ? "together" : "theirs");
/** The step's own help rung from a plan step's `help` field. */
export const rungOfStepHelp = (h: string | undefined): Rung | undefined => { const i = h ? HELP_RUNGS.indexOf(h as never) : -1; return i >= 0 ? (i as Rung) : undefined; };

/** What they have seen or said that matters, newest last, at most four short items. */
export function seenThisSession(messages: readonly unknown[]): string {
	const items: string[] = [];
	const list = messages as Msg[];
	for (const m of list) {
		if (m.role === "user") {
			const t = textOf(m);
			if (t) items.push(`said "${clip(t, 60)}"`);
		} else if (m.role === "toolResult" && ["quiz", "explain", "probe", "recall"].includes(m.toolName ?? "") && !m.isError) {
			const d = (m.details ?? {}) as { correct?: unknown; dontKnow?: unknown; dismissed?: unknown };
			if (d.dismissed === true) continue;
			items.push(d.dontKnow === true ? "answered a card with I don't know" : d.correct === true ? "answered a card right" : d.correct === false ? "answered a card wrong" : "answered a card");
		} else if (m.role === "assistant") {
			for (const b of blocks(m)) if (b.type === "toolCall" && b.name === "lab_open") items.push(`opened lab ${String(b.arguments?.labId ?? "")}`.trim());
		}
	}
	const kept = items.slice(-4);
	return kept.length ? kept.join("; ") : "nothing yet";
}

/** What the learner's record says the open step stands on (the server gathers it: state-inputs.ts). */
export interface UseItem { name: string; tag: "held" | "shaky" | "said, not shown" }
/** The inputs the server gathers beside the session context; the block stays a pure function of them. */
export interface StateInputs {
	uses?: UseItem[];
	/** One older thing that is slipping and fits this step. */
	bringBack?: string;
	/** They hear this turn read aloud (the client's read-aloud flag). */
	listening?: boolean;
	/** An exam attempt: nothing that helps until they hand in. */
	attempt?: boolean;
	/** How the learner's most recent other chats opened (the server reads them: state-inputs.ts otherChatOpenings). */
	otherChats?: OtherOpening[];
	/** Openings of the last assistant turns of the newest other chats: for the repeat-opener guard only, never shown to the model. */
	recentOpenings?: string[];
	/** Standing requests the learner made and has not lifted ("no quizzes", "shorter"), from the stored preferences: shown every turn. */
	standing?: string[];
	/** quiz_frequency is none: question cards are refused by code (teacher-agent withQuizHold). */
	noQuizzes?: boolean;
	/** The opening facts (core/opening-facts.ts), every turn and every chat kind: destination, evidence shown apart from said, the plan's fit, time, history here. */
	facts?: OpeningFacts;
}
/** One other chat's first assistant message: its first words and, when it has one, its analogy source. */
export interface OtherOpening { open: string; analogy?: string }

export interface SessionState {
	/** The open step's id when the card names one. */
	stepId?: string;
	step: string;
	owner: Owner;
	room: "none" | "short" | "open";
	load: HelpTurn["load"];
	help: Rung;
	uses: UseItem[];
	bringBack?: string;
	ear: "listening" | "reading";
	attempt: boolean;
	seen: string;
	/** Check/question cards posed so far, counted from the chat. */
	asked: number;
	/** The tutor's own recent habits (latelyLine); absent with under two turns. */
	lately?: string;
	/** Standing requests, each "<their words>, until they lift it". */
	standing: string[];
	/** Caps the teacher keeps this turn, from the state (empty when none applies). */
	caps: string[];
	facts?: OpeningFacts;
	/** The tools of this chat the moves use (MOVE_TOOLS it has), for the facts' "Can do here" line. */
	tools: string[];
}

/** How many question cards the tutor has posed in this chat (code counts them; the model must never recall the number). */
export function questionsAskedIn(messages: readonly unknown[]): number {
	let n = 0;
	for (const m of messages as Msg[]) if (m.role === "assistant") n += blocks(m).filter((b) => b.type === "toolCall" && (QUESTION_TOOLS as readonly string[]).includes(b.name ?? "")).length;
	return n;
}

const LATELY_TURNS = 6;
const LATELY_MAX = 250;
const LATELY_TOTAL = 350;
const OTHERS_MAX = 130;

/** The analogy source in a message, by a cheap phrase match: "Think of your X", "like your X", "Imagine X" (up to four words). */
export function analogyIn(text: string): string | undefined {
	const m = /\b(think of your|like your|imagine)\s+([^,.;:!?\n()]+)/i.exec(text);
	if (!m) return undefined;
	const words = m[2]!.trim().split(/\s+/).slice(0, 4).join(" ");
	if (!words) return undefined;
	return /imagine/i.test(m[1]!) ? words : `your ${words}`;
}

/** The first assistant message of a chat as an OtherOpening (first six words + analogy); undefined with no text. */
export function openingOf(messages: readonly unknown[]): OtherOpening | undefined {
	const first = (messages as Msg[]).find((m) => m.role === "assistant" && textOf(m));
	if (!first) return undefined;
	const text = textOf(first);
	const open = text.split(" ").slice(0, 6).join(" ").replace(/[,;:.!?\s]+$/, "");
	const analogy = analogyIn(text);
	return open ? { open, ...(analogy ? { analogy } : {}) } : undefined;
}

/**
 * An opening as a comparable key (the repeat-opener guard, 11 Nov): its first one to three words up to the first stop
 * (comma, full stop, colon, dash, question or exclamation mark), lowercase, punctuation and markup dropped. "Fair, that is
 * the worst part" -> "fair"; "Fair reaction. The name..." -> "fair reaction". Generic: no word list.
 */
export function openerKey(text: string): string {
	const lead = text.replace(/^[*_#>`\s-]+/, "");
	const first = lead.split(/[,;:.!?\u2014\u2013]|\s-\s|\n/)[0] ?? "";
	return first.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, "").split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
}

/** Do two opener keys name the same opening? Equal, or one is the start of the other ("fair" and "fair reaction"). */
export function sameOpener(a: string, b: string): boolean {
	if (!a || !b) return false;
	const x = a.split(" "), y = b.split(" ");
	const n = Math.min(x.length, y.length);
	return x.slice(0, n).join(" ") === y.slice(0, n).join(" ");
}

/** The openings (first six words, like the Lately line's) of the last `n` things the learner was shown by the assistant
 *  (text and send_to_user messages), oldest first. */
export function ownOpenings(messages: readonly unknown[], n = 4): string[] {
	const out: string[] = [];
	for (const m of messages as Msg[]) {
		if (m.role !== "assistant") continue;
		for (const b of blocks(m)) {
			const t = b.type === "text" ? (b.text ?? "") : b.type === "toolCall" && b.name === "send_to_user" ? String((b.arguments as { message?: unknown } | undefined)?.message ?? "") : "";
			if (t.trim()) out.push(t.replace(/\s+/g, " ").trim().split(" ").slice(0, 6).join(" "));
		}
	}
	return out.slice(-n);
}

/** "other chats opened "..." (your X); "..."" in at most OTHERS_MAX chars, newest first, dropping the oldest that do not fit. */
function othersPart(others: readonly OtherOpening[] | undefined): string {
	const items = (others ?? []).map((o) => `"${o.open}"${o.analogy ? ` (${o.analogy})` : ""}`);
	for (let k = items.length; k > 0; k--) {
		const part = `other chats opened ${items.slice(0, k).join("; ")}`;
		if (part.length <= OTHERS_MAX) return part;
	}
	return "";
}

/**
 * The tutor's own recent habits, from its last assistant turns: the first six words of each opening sentence, how many of
 * those turns ended on a card/quiz tool call versus plain prose, and any opening word used more than once. Information
 * only: it shows the model what it has been doing, never what to do. Under 250 chars; undefined with fewer than two turns.
 */
export function latelyLine(messages: readonly unknown[], others?: readonly OtherOpening[]): string | undefined {
	const op = othersPart(others);
	const own = ownLately(messages, op ? Math.min(LATELY_TOTAL - op.length - 2, LATELY_MAX) : LATELY_MAX);
	if (own && op) return `${own}; ${op}`;
	return own ?? (op ? `Lately: ${op}` : undefined);
}

function ownLately(messages: readonly unknown[], max: number): string | undefined {
	const turns = (messages as Msg[]).filter((m) => m.role === "assistant").map((m) => {
		const bs = blocks(m);
		const text = bs.filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ").replace(/\s+/g, " ").trim();
		const card = bs.some((b) => b.type === "toolCall" && (QUESTION_TOOLS as readonly string[]).includes(b.name ?? ""));
		return { text, card };
	}).filter((t) => t.text || t.card).slice(-LATELY_TURNS);
	if (turns.length < 2) return undefined;
	const opens = turns.map((t) => (t.text.split(/(?<=[.!?])\s/)[0] ?? "").split(" ").slice(0, 6).join(" ").replace(/[,;:.!?\s]+$/, "")).filter(Boolean);
	const cards = turns.filter((t) => t.card).length;
	const count = new Map<string, number>();
	for (const o of opens) { const w = o.split(" ")[0]!.replace(/[^\p{L}\p{N}']/gu, ""); if (w) count.set(w, (count.get(w) ?? 0) + 1); }
	const rep = [...count].filter(([, n]) => n >= 2).map(([w, n]) => `"${w}" x${n}`).join(", ");
	const tail = `${cards} of ${turns.length} ended on a card, ${turns.length - cards} in prose${rep ? `; repeated first word: ${rep}` : ""}`;
	for (let k = opens.length; k >= 0; k--) {
		const line = `Lately (your last ${turns.length}): ${k ? `opened ${opens.slice(-k).map((o) => `"${o}"`).join(", ")}; ` : ""}${tail}`;
		if (line.length <= max) return line;
	}
	return `Lately: ${tail}`.slice(0, max);
}

/** The state for this turn. `context`: the session context (the step card and the brief ride in it). */
export function sessionState(input: { context?: string; messages: readonly unknown[]; nowMs: number; help?: HelpTurn; inputs?: StateInputs; tools?: readonly string[] }): SessionState {
	const help = input.help ?? helpTurn({ context: input.context, messages: input.messages, nowMs: input.nowMs });
	const step = openStepIn(input.context);
	const help2 = higherRung(help.rung, step?.help ?? 0);
	const said = statedHoursLeft(input.messages, input.nowMs);
	const timeRung = higherRung(help.base, said !== undefined ? rungForHours(said) : 0);
	const r = room({ timeRung, ...(said !== undefined ? { hoursLeft: said } : {}), ...(step?.minutesLeft !== undefined ? { minutesLeft: step.minutesLeft } : {}) });
	const owner = step?.owner ?? ownerForRung(help2);
	const caps: string[] = [];
	if (help.signals.stallRun === 1) caps.push("One wrong turn is still open: settle it (what happened and why) before letting another happen.");
	if (help.signals.stallRun >= 2) caps.push("They have made no progress for two turns: help is one rung higher than it was, on the same step, smaller. Never take the decision.");
	if (help.load === "high" || r === "none") caps.push("No planned mistakes this turn: two options at most, one new term at most.");
	const inputs = input.inputs ?? {};
	const lately = latelyLine(input.messages, inputs.otherChats);
	return {
		...(step?.id ? { stepId: step.id } : {}), step: step?.title ?? "what they are working on now", owner, room: r, load: help.load, help: help2,
		uses: (inputs.uses ?? []).slice(0, 2), ...(inputs.bringBack ? { bringBack: inputs.bringBack } : {}), ear: inputs.listening ? "listening" : "reading", attempt: inputs.attempt === true,
		standing: inputs.standing ?? [], seen: seenThisSession(input.messages), asked: questionsAskedIn(input.messages), ...(lately ? { lately } : {}), caps,
		...(inputs.facts ? { facts: inputs.facts } : {}), tools: MOVE_TOOLS.filter((t) => input.tools?.includes(t)),
	};
}

/** The block, in the exact form the teacher's doctrine reads, followed by any caps that apply. */
export function stateBlock(s: SessionState): string {
	return [
		"State:",
		`- Step: ${s.step} (${s.owner})`,
		`- Uses: ${s.uses.length ? s.uses.map((u) => `${u.name} (${u.tag})`).join("; ") : "nothing on record"}`,
		`- Bring back: ${s.bringBack ?? "nothing"}`,
		`- Room to explore: ${s.room}`,
		`- Load: ${s.load}`,
		`- Help starts at: ${s.attempt ? "none until they hand in" : STATE_RUNG_NAMES[s.help]}`,
		`- Ear: ${s.ear}`,
		`- Seen this session: ${s.seen}`,
		...(s.asked > 0 ? [`- Questions asked this session: ${s.asked}`] : []),
		...(s.lately ? [`- ${s.lately}`] : []),
		...s.standing.map((w) => `- Standing request: ${w}`),
		...(s.facts ? factsLines(s.facts, s.tools) : []),
		...s.caps,
	].join("\n");
}
