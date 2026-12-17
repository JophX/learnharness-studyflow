/**
 * Catch-up (DESIGN 5.6, D02; user rule 31): a session on something the learner missed, for a given number of minutes.
 * What was missed can be a lecture, seminar, lab, exercise session, study block, reading or piece of work; each kind is
 * caught up differently. Pure helpers: the link's contract (old lecture names still read), matching the item to the
 * folder's documents (by number, date and title words), the brief lines, the first message and the timer target.
 */

import { fmtDay } from "./when.ts";

export const CATCH_UP_KINDS = ["lecture", "seminar", "lab", "exercise", "block", "reading", "work", "other"] as const;
export type CatchUpKind = (typeof CATCH_UP_KINDS)[number];
export interface CatchUpItem { id: string; kind: CatchUpKind; title: string; date: string }
export interface CatchUpNext { id?: string; title: string; date: string }
/** What /study?purpose=catch-up carries. */
export interface CatchUp { course: string; item: CatchUpItem; minutes: number; next?: CatchUpNext; /** StudyFlow Focus block this catch-up was opened from. */ block?: string }
/** One part of the item there was no time for. importance 1 = the most exam-important; minutes = estimate. */
export interface StillToDoItem { topic: string; minutes: number; importance: number }
/** What the session record keeps (ChatRecord.catchUp). `stillToDo` is the shape a later StudyFlow sync reads.
 *  Records written before rule 31 carry `lecture` / `nextLecture`; read them through catchUpItemOf / catchUpNextOf. */
export interface CatchUpRecord {
	item: CatchUpItem;
	minutes: number;
	next?: CatchUpNext;
	stillToDo?: StillToDoItem[];
	stillToDoAt?: string;
}
/** A record as it may sit in the store: the current shape or the one from before rule 31. */
export type StoredCatchUp = Partial<CatchUpRecord> & { minutes: number; lecture?: { id: string; title: string; date: string }; nextLecture?: { title: string; date: string } };

/** How each kind is named and what it needs to be caught up. */
interface Profile {
	noun: string;
	/** The ask when the folder has no document for it: what to drop here. */
	ask: string;
	/** The words that number it in a file name ("Lab 2", "Chapter 4"). */
	numbered: string;
	/** What was not reached, in the wrap-up. */
	left: string;
}
const PROFILE: Record<CatchUpKind, Profile> = {
	lecture: { noun: "lecture", ask: "drop the slides or PDF here, paste the page or text", numbered: "lecture|lec|föreläsning|forelasning|fl|l|f", left: "not covered" },
	seminar: { noun: "seminar", ask: "drop the seminar questions, readings or handout here, or paste them", numbered: "seminar|seminarium|sem", left: "not covered" },
	lab: { noun: "lab", ask: "drop the lab instructions or handout here, with your code, data or results if you have any, or paste the instructions", numbered: "laboration|laboratory|lab", left: "not covered" },
	exercise: { noun: "exercise session", ask: "drop the problem sheet or the exercises here, with any solutions you have, or paste them", numbered: "exercises?|övning|ovning|räkneövning|tutorial|problem set|ps|ex", left: "not covered" },
	block: { noun: "study block", ask: "tell me what the block was planned for, or drop the material it was meant to cover", numbered: "block", left: "not covered" },
	reading: { noun: "reading", ask: "drop the text or chapter here, or tell me the pages, or paste the passage", numbered: "chapter|ch|kapitel|reading|section", left: "not covered" },
	work: { noun: "piece of work", ask: "drop the assignment text or requirements here, with what you have so far, or paste them", numbered: "assignment|assign|inlämning|inlamning|uppgift|hand-in|project|hw", left: "not done" },
	other: { noun: "item", ask: "drop whatever it was about here, or tell me what it covered", numbered: "item", left: "not covered" },
};
export const catchUpNoun = (kind: CatchUpKind) => PROFILE[kind].noun;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : "");
const kindOf = (v: unknown, fallback: CatchUpKind): CatchUpKind => ((CATCH_UP_KINDS as readonly string[]).includes(str(v)) ? (str(v) as CatchUpKind) : fallback);

/** The request body's catch-up object, validated; null when it is not one. A date that is not YYYY-MM-DD is dropped.
 *  `item` (with `kind`) is the contract; `lecture` / `nextLecture` are the old names and mean a lecture. */
export function parseCatchUp(raw: unknown): CatchUp | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	const legacy = !(r.item && typeof r.item === "object");
	const i = (legacy ? (r.lecture && typeof r.lecture === "object" ? r.lecture : {}) : r.item) as Record<string, unknown>;
	const course = str(r.course).slice(0, 120);
	const id = str(i.id).slice(0, 200);
	const title = (str(i.title) || id).slice(0, 200);
	const minutes = Math.round(Number(r.minutes));
	if (!course || !id || !title || !Number.isFinite(minutes) || minutes < 1 || minutes > 600) return null;
	const n = (r.next && typeof r.next === "object" ? r.next : r.nextLecture && typeof r.nextLecture === "object" ? r.nextLecture : {}) as Record<string, unknown>;
	const nextTitle = str(n.title).slice(0, 200);
	const nextId = str(n.id).slice(0, 200);
	return {
		course,
		item: { id, kind: kindOf(i.kind, legacy ? "lecture" : "other"), title, date: day(i.date) },
		minutes,
		...(nextTitle ? { next: { ...(nextId ? { id: nextId } : {}), title: nextTitle, date: day(n.date) } } : {}),
		...(str(r.block) ? { block: str(r.block).slice(0, 200) } : {}),
	};
}

/** The /study link's query: kind, item, itemTitle, itemDate, course, minutes, block, next, nextTitle, nextDate.
 *  The old lecture, lectureTitle, lectureDate, nextLectureTitle and nextLectureDate are still read (as a lecture). */
export function catchUpFromParams(q: { get(name: string): string | null }): CatchUp | null {
	const g = (k: string) => q.get(k) ?? "";
	const legacy = !g("item") && Boolean(g("lecture"));
	return parseCatchUp({
		course: g("course"),
		minutes: Number(g("minutes")),
		block: g("block"),
		item: { id: legacy ? g("lecture") : g("item"), kind: legacy ? "lecture" : g("kind"), title: legacy ? g("lectureTitle") : g("itemTitle"), date: legacy ? g("lectureDate") : g("itemDate") },
		next: { id: g("next"), title: g("nextTitle") || g("nextLectureTitle"), date: g("nextDate") || g("nextLectureDate") },
	});
}

/** The item of a stored record, whichever shape it was written in. */
export function catchUpItemOf(rec: Pick<StoredCatchUp, "item" | "lecture">): CatchUpItem {
	return rec.item ?? { id: rec.lecture?.id ?? "", kind: "lecture", title: rec.lecture?.title ?? "", date: rec.lecture?.date ?? "" };
}
export function catchUpNextOf(rec: Pick<StoredCatchUp, "next" | "nextLecture">): CatchUpNext | undefined {
	return rec.next ?? rec.nextLecture;
}
/** A stored record in the current shape (what is written from now on). */
export function normalizeCatchUpRecord(rec: StoredCatchUp): CatchUpRecord {
	const { lecture: _l, nextLecture: _n, item: _i, next: _x, ...rest } = rec;
	const next = catchUpNextOf(rec);
	return { ...rest, item: catchUpItemOf(rec), ...(next ? { next } : {}) };
}

const STOP = new Set(["and", "the", "with", "for", "from", "into", "over", "part", "intro", "lecture", "seminar", "slides", "handout", "och", "med", "för", "del"]);
const numberRe = (kind: CatchUpKind) => new RegExp(`(?:^|[^a-z0-9])(?:${PROFILE[kind].numbered})[\\s._#-]*(?:(?:set|sheet|notes?|slides?|handout)[\\s._#-]*)?0*(\\d{1,2})(?![0-9])`, "i");
const prefixRe = (kind: CatchUpKind) => new RegExp(`^\\s*(?:${PROFILE[kind].numbered})\\s*\\.?\\s*#?\\d+\\s*[:.\\-–]?`, "i");
const words = (s: string, kind: CatchUpKind) => [...new Set(s.toLowerCase().replace(prefixRe(kind), "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !STOP.has(w)))];

/** The documents that belong to this item: its number in the name (by its own kind's words), its date, or its title words in the name or the text. */
export function matchItemDocs<T extends { id: string; title: string; fileName?: string; text?: string }>(docs: readonly T[], item: CatchUpItem): T[] {
	const re = numberRe(item.kind);
	const n = re.exec(item.title)?.[1];
	const want = words(item.title, item.kind);
	const need = Math.min(2, want.length);
	const hits = (s: string) => need > 0 && want.filter((w) => s.includes(w)).length >= need;
	return docs.filter((d) => {
		const name = `${d.title} ${d.fileName ?? ""}`;
		const lower = name.toLowerCase();
		const dn = re.exec(name)?.[1];
		if (n && dn) return dn === n;
		if (n && dn === undefined && hits(lower)) return true;
		if (item.date && (name.includes(item.date) || (d.text ?? "").includes(item.date))) return true;
		return hits(lower) || hits((d.text ?? "").toLowerCase());
	});
}

/** The brief's lines (session brief, M01): the item, its kind and the minutes, what comes next, and what material there is for it. */
export function catchUpBriefLines(c: { item: CatchUpItem; minutes: number; /** true when `minutes` is the time left in the running block */ left?: boolean; material?: string[]; next?: CatchUpNext }): string[] {
	const when = c.item.date ? ` (${fmtDay(c.item.date)})` : "";
	const noun = PROFILE[c.item.kind].noun;
	const lines = [`Catch-up (${c.item.kind}): ${c.item.title}${when}, ${c.minutes} min${c.left ? " left" : ""}.`];
	if (c.next) lines.push(`Next: ${c.next.title}${c.next.date ? ` (${fmtDay(c.next.date)})` : ""}.`);
	if (c.material) lines.push(c.material.length ? `Material for this ${noun}: ${c.material.map((m) => `"${m}"`).join(", ")}.` : `There is no material for this ${noun} in the folder yet.`);
	return lines;
}

/** A folder with fewer documents than this is thin: the learner is offered course setup. */
export const THIN_FOLDER_DOCS = 3;
/** The one line that points a learner with an empty or thin folder at course setup (all the material, once). */
export function courseSetupOffer(folder: string): string {
	return `offer course setup as a link, "[set up this course from all its material, once](/course/new?folder=${folder})" (slides, handouts, exercises, old exams, a zip of the course material all go in there), next to the option of dropping just this item's slides.`;
}

/** What the model reads as the session's first (learner-less) message. The item is a scheduling fact (what the time
 *  was for), never the lesson's order or opening (10 Nov: a catch-up taught the slides in slide order and opened on a
 *  worksheet). `carryIn` is the learner's last words when the session grew out of a conversation: what they mean in
 *  that situation is part of where to start. */
export function catchUpStartText(c: { item: CatchUpItem; minutes: number }, hasMaterial: boolean, setup?: { folder: string; docs: number }, carryIn?: string): string {
	const p = PROFILE[c.item.kind];
	const what = `the ${p.noun} "${c.item.title}"${c.item.date ? ` of ${fmtDay(c.item.date)}` : ""}`;
	const carry = carryIn?.replace(/\s+/g, " ").trim().slice(0, 300);
	const said = carry ? `My last words: «${carry}». Read them against what came before them. ` : "";
	return hasMaterial
		? `Begin now. Teach the subject of ${what}, never the calendar around it: not a word about missing it, catching up or the day it was. ${said}Draw what is true and what the course stresses from the ${p.noun} material named in the session brief, in the order that makes it land for me: the material's order is not the lesson's. ` +
			`On a first contact, welcome me in a sentence and say why this matters for me now, then the big picture of what the ${p.noun} is for, shown through one thing I can see or picture rather than a summary of its parts, placed in my course and in what I already hold, ending on one thing to look at or try that needs nothing I have not been given. ` +
			`No dates, no list of what fits, no question about me and no graded question yet. Under 250 words.`
		: `Begin the catch-up now for ${what}. The folder has no document for this ${p.noun}, so your first message is ONLY a short request for the material, in one message: ${p.ask}, or say "teach from the course topic without material". ` +
			(setup && setup.docs < THIN_FOLDER_DOCS ? `In that same message add one line: ${courseSetupOffer(setup.folder)} ` : "") +
			`Teach nothing yet and ask nothing else. When they send material, work from it. If they say to go without, work from the ${p.noun} title and the course, and say plainly that you are not following their own material.`;
}

/** The study timer's target for the session: the item is the label, the minutes the target, the chat its owner. */
export function catchUpTimerTarget(made: { id: string; folder: string }, link: CatchUp) {
	return { label: link.item.title, folder: made.folder, chat: made.id, minutes: link.minutes, studyflow: { course: link.course, ...(link.block ? { blockId: link.block } : {}) } };
}

/** The one-time nudge when the minutes are up (or Finish is pressed) and no still-to-do list is stored yet. */
export function catchUpWrapUpText(kind: CatchUpKind): string {
	const p = PROFILE[kind];
	return "The learner's catch-up time is up, or they are finishing. Do this now in one short message: give the \"Still to do\" list " +
		`(the parts of the ${p.noun} ${p.left}, ranked by exam importance, each with estimated minutes), then call lesson_report with those parts as stillToDo. ` +
		"Do not start teaching anything new.";
}
/** The wrap-up for a lecture, kept for callers that have no item. */
export const CATCH_UP_WRAPUP_TEXT = catchUpWrapUpText("lecture");
