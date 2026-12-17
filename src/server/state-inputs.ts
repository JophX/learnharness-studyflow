/**
 * The State block's inputs about the learner (10 Nov review 2, Appendix A): what the open step stands on from their record
 * ("Uses"), one slipping thing it can use ("Bring back"), and whether they listen ("Ear"). Gathered here, from functions that
 * exist (the concept index for links, the learner model for what they hold, the retention plan), so core/session-state.ts stays a pure function of them.
 * Never throws and never waits on a model: a turn that cannot read the record gets "nothing on record".
 */
import type { ChatRecord } from "../core/contracts/chat.ts";
import { allSkills } from "../core/contracts/course-plan.ts";
import type { Runbook } from "../core/contracts/runbook.ts";
import type { OtherOpening, StateInputs, UseItem } from "../core/session-state.ts";
import { openStepIn, openingOf, ownOpenings } from "../core/session-state.ts";
import { conceptName, type ConceptSession } from "../store/concepts.ts";
import { getPlan, lessonPrerequisites } from "../store/folders.ts";
import { standingRequests } from "../core/preferences.ts";
import { readPreferences } from "../store/learner-memory.ts";
import { conceptIndex, learnerModel } from "./learner-model.ts";
import { retentionFor } from "./retention.ts";
import { runbookFor } from "./runbook-context.ts";
import { openingFactsFor } from "./opening-facts.ts";

/** Bring back: a due item within this many links of the step's concepts. */
const LINKS = 2;
const MEMO_MS = 5 * 60_000;
const bringBackMemo = new Map<string, { at: number; value: string | undefined }>();

/** The concept names the open step is about: its skills' concepts (a plan skill) or the names themselves. */
export function stepConcepts(record: Pick<ChatRecord, "folder" | "lesson" | "concepts">, rb: Runbook | null, stepId: string | undefined): string[] {
	const plan = record.folder ? getPlan(record.folder) : null;
	const skills = plan ? allSkills(plan) : [];
	const step = rb && stepId ? rb.steps.find((s) => s.id === stepId) : undefined;
	const raw = step ? step.skills : rb ? rb.lesson.skills : record.concepts ?? [];
	const out = raw.flatMap((k) => { const s = skills.find((x) => x.id === k); return s?.concepts?.length ? s.concepts : [k]; });
	return [...new Set(out.map(conceptName).filter(Boolean))];
}

/** What the step stands on, from the record: the concepts it needs (links, the lesson's prerequisites), tagged by what is on record. */
export function usesFor(record: Pick<ChatRecord, "folder" | "lesson" | "concepts">, sessions: readonly ConceptSession[], rb: Runbook | null, stepId: string | undefined): UseItem[] {
	const index = conceptIndex(sessions);
	const own = stepConcepts(record, rb, stepId);
	const need = new Set<string>();
	for (const n of own) for (const l of index.get(n)?.links ?? []) if (l.role === "needs") need.add(conceptName(l.other));
	if (record.folder && record.lesson) for (const p of lessonPrerequisites(record.folder, record.lesson)) need.add(conceptName(p));
	for (const n of own) need.delete(n);
	const names = [...need];
	if (!names.length) return [];
	// Tagged by the learner model (server/learner-model.ts): held only when judged answers in any course or check show it; what they
	// only said is "said, not shown"; partly shown, or missed, is shaky; nothing on record is left out.
	const model = learnerModel({ sessions });
	const items: UseItem[] = [];
	for (const name of names) {
		const k = model.about([name], record.folder)[0];
		if (!k) continue;
		if (k.level === "solid") items.push({ name, tag: "held" });
		else if (k.level === "claim") items.push({ name, tag: "said, not shown" });
		else if (k.level === "familiar" || k.shown) items.push({ name, tag: "shaky" });
	}
	// One thing to build from and one to firm up or to shape the step around, when there are both.
	const held = items.filter((i) => i.tag === "held");
	const rest = items.filter((i) => i.tag !== "held");
	return [...held.slice(0, rest.length ? 1 : 2), ...rest.slice(0, 1)].slice(0, 2);
}

/** One due item within two links of the step: a thing learned before, slipping, that this step can use. */
export function bringBackFor(record: Pick<ChatRecord, "folder" | "lesson" | "concepts">, sessions: readonly ConceptSession[], rb: Runbook | null, stepId: string | undefined, now: Date, key: string): string | undefined {
	const hit = bringBackMemo.get(key);
	if (hit && now.getTime() - hit.at < MEMO_MS) return hit.value;
	let value: string | undefined;
	try {
		const index = conceptIndex(sessions);
		const own = new Set(stepConcepts(record, rb, stepId));
		const near = new Set(own);
		let frontier = [...own];
		for (let d = 0; d < LINKS; d++) {
			const next: string[] = [];
			for (const n of frontier) for (const l of index.get(n)?.links ?? []) { const o = conceptName(l.other); if (!near.has(o)) { near.add(o); next.push(o); } }
			frontier = next;
		}
		const due = retentionFor(index, now).due.filter((i) => !own.has(conceptName(i.name)) && near.has(conceptName(i.name)));
		const top = due[0];
		value = top ? `${top.name}${top.need ? ` (needed for ${top.need.what}, ${top.need.date})` : ""}` : undefined;
	} catch { value = undefined; }
	bringBackMemo.set(key, { at: now.getTime(), value });
	return value;
}

const OTHER_CHATS = 5;

/** The chats whose recent assistant openings the repeat-opener guard also reads, and how many openings of each. */
const GUARD_CHATS = 3;
const GUARD_TURNS = 8;

/**
 * What the other chats said lately (any kind), one getChat each: `openings` is how the five most recently updated opened
 * (the Lately line); `recent` is the openings of the last eight assistant turns of the three newest (the repeat-opener guard,
 * 12 Nov: "Fair." opens replies to complaints in every chat, not only as a chat's first message). Never throws.
 */
export function otherChatLook(chats: readonly { id: string; updatedAt?: string }[], chatId: string, getChat: (id: string) => { messages?: readonly unknown[] } | null): { openings: OtherOpening[]; recent: string[] } {
	const openings: OtherOpening[] = [];
	const recent: string[] = [];
	try {
		const newest = chats.filter((c) => c.id !== chatId).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(0, OTHER_CHATS);
		newest.forEach((c, n) => {
			try {
				const messages = getChat(c.id)?.messages ?? [];
				const o = openingOf(messages);
				if (o) openings.push(o);
				if (n < GUARD_CHATS) recent.push(...ownOpenings(messages, GUARD_TURNS));
			} catch { /* skip this chat */ }
		});
	} catch { /* none */ }
	return { openings, recent };
}

/** How the last few other chats opened (any kind): the five most recently updated, one getChat each. Never throws. */
export function otherChatOpenings(chats: readonly { id: string; updatedAt?: string }[], chatId: string, getChat: (id: string) => { messages?: readonly unknown[] } | null): OtherOpening[] {
	return otherChatLook(chats, chatId, getChat).openings;
}

/** The inputs for one turn. `listening`: the client's read-aloud flag; `sessionContext`: names the open step. */
export function stateInputsFor(record: ChatRecord, chatId: string, sessions: readonly ConceptSession[], opts: { sessionContext?: string; listening?: boolean; now?: Date; getChat?: (id: string) => { messages?: readonly unknown[] } | null }): StateInputs {
	const now = opts.now ?? new Date();
	const look = opts.getChat ? otherChatLook(sessions as readonly { id: string; updatedAt?: string }[], chatId, opts.getChat) : { openings: [], recent: [] };
	const otherChats = { ...(look.openings.length ? { otherChats: look.openings } : {}), ...(look.recent.length ? { recentOpenings: look.recent } : {}) };
	const sr = standingRequests(readPreferences(now));
	const stand = sr.lines.length ? { standing: sr.lines, ...(sr.quiet ? { noQuizzes: true } : {}) } : {};
	// The opening facts, every turn and every chat kind (docs/design/opening-policy.md, item 1): what code knows, never the move.
	const facts = (() => { try { return openingFactsFor(record, { chatId, chats: sessions as never, ...(opts.getChat ? { getChat: opts.getChat } : {}), now }); } catch { return undefined; } })();
	const withFacts = facts ? { facts } : {};
	try {
		const rb = runbookFor(record);
		const stepId = openStepIn(opts.sessionContext)?.id ?? record.runbook?.at;
		const uses = usesFor(record, sessions, rb, stepId);
		const bringBack = bringBackFor(record, sessions, rb, stepId, now, `${chatId}:${stepId ?? ""}`);
		return { ...(uses.length ? { uses } : {}), ...(bringBack ? { bringBack } : {}), ...(opts.listening ? { listening: true } : {}), ...otherChats, ...stand, ...withFacts };
	} catch {
		return { ...(opts.listening ? { listening: true } : {}), ...otherChats, ...stand, ...withFacts };
	}
}
