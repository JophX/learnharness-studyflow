/**
 * The facts every turn opens on (docs/design/opening-policy.md, "What code tells the tutor"): where they are going, what the app
 * has SEEN of what comes next kept apart from what was only SAID, whether a plan is fitted to evidence, the time, the history here
 * and the tools this chat has. Code states these and never names the move: the model reads their words and applies the principle
 * (shared/13-opening.md). Pure: the IO side is src/server/opening-facts.ts.
 *
 * Three invariants live here, never an order: a plan is not "fitted" without shown evidence (planFact); a map is not sent twice
 * (mapShownIn, the course_map tool and the delivery guard read it); a level stated about them comes from shown evidence only
 * (the evidence line is labelled shown or said, item by item).
 */

/** What the app knows of one part of what comes next, from the learner model (server/learner-model.ts), labelled by basis. */
export interface EvidenceItem {
	name: string;
	/** Judged answers: how many right of how many, and when the last one was. */
	shown?: { right: number; answers: number; lastAt: string };
	/** Their own words only (a claim): the newest. */
	said?: { level: string; at: string };
	/** Shown outside the app (a StudyFlow pass, graded work). */
	outside?: string;
	/** Level 1 (solid): never asked again. */
	solid?: boolean;
}

/** Whether the plan for what comes next was written on evidence they showed. Derived, never a label the planner sets. */
export type PlanFact =
	| { state: "none" }
	| { state: "prepared"; title?: string }
	| { state: "fitted"; title?: string; on: string[] }
	| { state: "stale"; title?: string; changed: string[] };

/** A unit a plan rests on: its name and the times of the judged answers on it (from the learner model). */
export interface PlanUnit { name: string; shownAt: readonly string[] }

/**
 * planFact: a plan rests on its units (its skills and their prerequisites). It is FITTED when some of them had judged answers
 * before it was written (and on which); PREPARED when none had (its start was not chosen from evidence); STALE when it was fitted
 * and a unit got new judged answers after it was written, before the plan was started. A course plan fitted to the course check
 * passes `check` (the check's date) as its evidence.
 */
export function planFact(plan: { title?: string; writtenAt: string; units: readonly PlanUnit[]; started?: boolean; check?: { at: string } } | null): PlanFact {
	if (!plan) return { state: "none" };
	const at = Date.parse(plan.writtenAt);
	const title = plan.title ? { title: plan.title } : {};
	if (!Number.isFinite(at)) return { state: "prepared", ...title };
	const before = plan.units.filter((u) => u.shownAt.some((t) => Date.parse(t) <= at)).map((u) => u.name);
	const on = [...(plan.check && Date.parse(plan.check.at) <= at ? ["the course check"] : []), ...before];
	if (!on.length) return { state: "prepared", ...title };
	const changed = plan.started ? [] : plan.units.filter((u) => u.shownAt.some((t) => Date.parse(t) > at)).map((u) => u.name);
	return changed.length ? { state: "stale", ...title, changed } : { state: "fitted", ...title, on };
}

export interface OpeningFacts {
	/** The course folder the facts are about, when there is one. */
	slug?: string;
	/** "Computer Graphics: exam 15 Jan (in 64 days)", a task, a topic, or none. */
	destination: string;
	/** The parts in order with where they are; absent when the course has none known. */
	parts?: string;
	/** The next thing due, with its date. */
	nextDue?: string;
	evidence: EvidenceItem[];
	/** Units of what comes next with nothing on record, not listed one by one. */
	evidenceQuiet?: number;
	plan: PlanFact;
	/** Their stated time, when they said it. */
	timeSaid?: string;
	history: { here: "first time" | "mid-lesson" | "back" | "continuing"; daysAway?: number; step?: string; mapSeen?: string; levelFoundOut?: string };
}

const day = (iso: string) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : iso; };

function evidenceText(e: EvidenceItem): string {
	const parts: string[] = [];
	if (e.shown) parts.push(`SHOWN ${e.shown.right} of ${e.shown.answers} right, last ${day(e.shown.lastAt)}${e.solid ? " (solid: never ask it)" : ""}`);
	if (e.outside) parts.push(`shown outside the app: ${e.outside}`);
	if (e.said) parts.push(`only SAID ("${e.said.level}", ${day(e.said.at)}): a claim, not evidence`);
	return `${e.name}: ${parts.length ? parts.join("; ") : "nothing on record"}`;
}

function planText(p: PlanFact): string {
	const t = "title" in p && p.title ? ` ("${p.title}")` : "";
	switch (p.state) {
		case "none": return "none for what comes next";
		case "prepared": return `prepared${t}, its start not yet chosen from evidence: a plan is only fitted once they have shown where they are`;
		case "fitted": return `fitted${t} on ${p.on.slice(0, 3).join(", ")}${p.on.length > 3 ? ` and ${p.on.length - 3} more` : ""}`;
		case "stale": return `stale${t}: ${p.changed.slice(0, 3).join(", ")} changed since it was written`;
	}
}

function historyText(h: OpeningFacts["history"]): string {
	const here = h.here === "first time" ? "first time here" : h.here === "mid-lesson" ? `mid-lesson${h.step ? ` (at ${h.step})` : ""}` : h.here === "back" ? `back after ${h.daysAway} day${h.daysAway === 1 ? "" : "s"}` : "continuing from earlier today";
	return `${here}; course map seen: ${h.mapSeen ? day(h.mapSeen) : "never"}; level last found out: ${h.levelFoundOut ? day(h.levelFoundOut) : "never"}`;
}

/** The facts as State block lines, in a fixed order. Every evidence item says SHOWN or SAID; nothing here names a move. */
export function factsLines(f: OpeningFacts, tools: readonly string[] = []): string[] {
	const ev = f.evidence.length ? f.evidence.slice(0, 5).map(evidenceText).join(" | ") : "nothing on record";
	const quiet = f.evidenceQuiet ? ` (${f.evidenceQuiet} more with nothing on record)` : "";
	return [
		`- Destination: ${f.destination}`,
		...(f.parts ? [`- Its parts (the course's own facts): ${f.parts}`] : []),
		`- Next due: ${f.nextDue ?? "nothing dated"}${f.timeSaid ? `; they said: ${f.timeSaid}` : ""}`,
		`- Evidence for what comes next: ${ev}${quiet}`,
		`- Plan: ${planText(f.plan)}`,
		`- History here: ${historyText(f.history)}`,
		...(tools.length ? [`- Can do here: ${tools.join(", ")}`] : []),
	];
}

/** The tools the moves need, in the order the facts list them (what the chat has of them, by name). */
export const MOVE_TOOLS = ["course_map", "probe_next", "create_course", "start_studying", "look_up", "course_info", "lab_write", "demo", "research"] as const;

/** The comment every course map carries (core/course-map.ts): how a delivered map is found again in any chat. */
export const COURSE_MAP_MARK = "%% course-map";

/** When this course's map was last delivered to the learner in these chats (send_to_user messages that carry its mark). */
export function mapShownIn(chats: readonly { messages: readonly unknown[] }[], slug: string): string | undefined {
	const mark = `${COURSE_MAP_MARK} ${slug}`;
	let last: number | undefined;
	for (const c of chats) {
		const failed = new Set<string>();
		for (const m of c.messages as { role?: string; isError?: boolean; toolCallId?: string }[]) if (m.role === "toolResult" && m.isError && m.toolCallId) failed.add(m.toolCallId);
		for (const m of c.messages as { role?: string; timestamp?: number; content?: unknown }[]) {
			if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
			for (const b of m.content as { type?: string; name?: string; id?: string; arguments?: { message?: unknown } }[]) {
				if (b.type === "toolCall" && b.name === "send_to_user" && !failed.has(b.id ?? "") && String(b.arguments?.message ?? "").includes(mark)) {
					const t = typeof m.timestamp === "number" ? m.timestamp : 0;
					if (last === undefined || t > last) last = t;
				}
			}
		}
	}
	return last !== undefined ? new Date(last).toISOString() : undefined;
}
