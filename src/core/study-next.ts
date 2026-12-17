/**
 * "Study next" on Today: what to study because of what is coming up in StudyFlow, and what is missing underneath it. Pure.
 *
 * StudyFlow owns the dates (rule 45): today's lectures, labs and work blocks, and the assignments and exams to come.
 * For each, the course's ideas the learner does not hold yet are ranked, and the ones the item names come first
 * (a work block "Implement OBJ parser" names "obj parser"). Where an idea needs another one that is not held (a
 * verified "needs" link inside the course), the prerequisite is what to study. Generic words ("array", "mapping")
 * never lead (genericConcepts). Every item says why, in plain words. When the course's agenda (core/agenda.ts) has
 * moves, the ideas they name come before the course's general ranking and their own reason is kept.
 */
import { blockLabel } from "./block-title.ts";
import { genericConcepts, specificFirst, verifiedNeed as verifiedNeedLink, wordsOf, type ConceptLike } from "./know-check.ts";

type State = "solid" | "learning" | "shaky" | "planned";

export interface NextConcept extends ConceptLike {
	state: State;
	folders?: string[];
	/** Per course: what ranks it there (rankInput): its documents, a section titled for it, its exam weight. */
	rank?: Record<string, { docs: number; titled: boolean; defined?: boolean; weight?: number }>;
	links: { other: string; role?: string; source?: string; evidence?: string }[];
}
export type ComingKind = "lecture" | "lab" | "workshop" | "work" | "assignment" | "exam";
export interface Coming {
	/** Folder slug. */
	course: string;
	kind: ComingKind;
	title: string;
	/** Start of a block today, ms. */
	whenMs?: number;
	/** Days until a deadline or exam. */
	daysLeft?: number;
}
export interface AgendaMove { name: string; why: string }
export interface NextIdea { name: string; state: State; courses: string[]; reasons: string[] }

const MAX_HOPS = 3;
const PER_COURSE = 3;

const verifiedNeed = verifiedNeedLink;

const dayWord = (d: number) => (d < 1 ? "today" : d < 2 ? "tomorrow" : `in ${Math.round(d)} days`);

/** A StudyFlow task or block title as a learner reads it: the step ("Paper selection") when it has one, else the task's own name before the dash ("Assignment 2"). */
export function shortTask(title: string, courseTitle: string): string {
	const l = blockLabel(title.includes(`${courseTitle}: `) ? title : `${courseTitle}: ${title}`, courseTitle);
	return l.context ? l.title : title.split(/\s*[-–]\s+|-\s/)[0]!.trim() || title;
}

/** The words that lead a reason: what the item is, in plain words. */
export function contextOf(c: Coming, courseTitle: string, named = true): string {
	// An item is only given as the reason when the idea is about it: the title names the idea (`named`), or the item is the
	// whole course (its exam) or a session of it (a lecture, lab or workshop today). Any other idea gets the one thing that is true, that it is a core idea of the course; a nearby
	// deadline that has nothing to do with it ("pure pursuit; Assignment 2 is due tomorrow", a paper presentation) is not a reason.
	if (!named && (c.kind === "work" || c.kind === "assignment")) return `Core idea of ${courseTitle}`;
	switch (c.kind) {
		case "lecture": return `Before today's ${courseTitle} lecture`;
		case "lab": return `Before today's ${courseTitle} lab`;
		case "workshop": return `Before today's ${courseTitle} workshop`;
		case "exam": return `${courseTitle} exam ${dayWord(c.daysLeft ?? 99)}`;
		case "work": return `For ${shortTask(c.title, courseTitle)}`;
		default: return `Needed for ${shortTask(c.title, courseTitle)}, due ${dayWord(c.daysLeft ?? 99)}`;
	}
}

/** StudyFlow's blocks and work as upcoming items, nearest first. Blocks already over or done are not upcoming. */
export function comingFrom(
	sf: {
		blocks: { title: string; kind: string; startMs: number; isPast?: boolean; done?: boolean; folder?: string; taskId?: string }[];
		work: { taskId: string; title: string; kind?: string; daysLeft?: number; folder?: string }[];
	},
	horizonDays = 45,
): Coming[] {
	const workOf = new Map(sf.work.map((w) => [w.taskId, w]));
	const out: Coming[] = [];
	const seen = new Set<string>();
	for (const b of [...sf.blocks].sort((a, b) => a.startMs - b.startMs)) {
		if (!b.folder || b.isPast || b.done || b.kind === "exam" || b.kind === "deadline" || b.kind === "event") continue;
		const task = b.taskId ? workOf.get(b.taskId) : undefined;
		if (task) {
			seen.add(task.taskId);
			out.push({ course: b.folder, kind: "work", title: task.title, whenMs: b.startMs, ...(task.daysLeft !== undefined ? { daysLeft: task.daysLeft } : {}) });
			continue;
		}
		const kind: ComingKind = /labor|\blab\b/i.test(b.title) ? "lab" : /workshop/i.test(b.title) ? "workshop" : b.kind === "lecture" ? "lecture" : "work";
		out.push({ course: b.folder, kind, title: b.title, whenMs: b.startMs });
	}
	const ahead = sf.work.filter((w) => w.folder && !seen.has(w.taskId) && w.daysLeft !== undefined && w.daysLeft >= 0 && w.daysLeft <= horizonDays).sort((a, b) => a.daysLeft! - b.daysLeft!);
	for (const w of ahead) out.push({ course: w.folder!, kind: w.kind === "exam" ? "exam" : "assignment", title: w.title, daysLeft: w.daysLeft! });
	return out;
}

export function studyNextFor(input: {
	coming: readonly Coming[];
	concepts: readonly NextConcept[];
	titleOf: (folder: string) => string;
	/** Per course: the ideas its agenda's moves name, with the move's own reason. */
	moves?: Readonly<Record<string, readonly AgendaMove[]>>;
	limit?: number;
}): NextIdea[] {
	const { coming, concepts, titleOf, moves = {}, limit = 6 } = input;
	const byName = new Map(concepts.map((c) => [c.name, c]));
	const out: NextIdea[] = [];
	const taken = new Set<string>();
	const perCourse = new Map<string, number>();
	const memo = new Map<string, { mine: NextConcept[]; generic: Set<string>; place: Map<string, number> }>();
	const course = (slug: string) => {
		let m = memo.get(slug);
		if (!m) {
			const mine = concepts.filter((c) => (c.folders ?? []).includes(slug));
			// The course's one importance order (specificFirst); the general fallback below follows it.
			m = { mine, generic: genericConcepts(mine), place: new Map(specificFirst(mine.map((c) => ({ ...c, ...(c.rank?.[slug] ?? {}) }))).map((c, i) => [c.name, i])) };
			memo.set(slug, m);
		}
		return m;
	};
	/** How many unheld ideas of the course build on this one (a verified "needs" pointing at it). */
	const dependents = (c: NextConcept, slug: string) => course(slug).mine.filter((o) => o.state !== "solid" && o.links.some((l) => verifiedNeed(l) && l.other === c.name)).length;
	/** The deepest unheld prerequisite below c (verified, same course), a few hops; c itself when none. */
	const foundation = (c: NextConcept, slug: string): { at: NextConcept; via?: NextConcept } => {
		let at = c;
		const seen = new Set([c.name]);
		for (let i = 0; i < MAX_HOPS; i++) {
			const need = at.links.filter(verifiedNeed).map((l) => byName.get(l.other))
				.filter((o): o is NextConcept => o !== undefined && !seen.has(o.name) && o.state !== "solid" && (o.folders ?? []).includes(slug) && !course(slug).generic.has(o.name))
				.sort((a, b) => (b.docs ?? 0) - (a.docs ?? 0) || a.name.localeCompare(b.name))[0];
			if (!need) break;
			seen.add(need.name);
			at = need;
		}
		return at === c ? { at } : { at, via: c };
	};
	const facts = (c: NextConcept, slug: string, via?: NextConcept): string[] => {
		const f: string[] = [];
		if (via) f.push(`you need it for ${via.name}`);
		if (c.state === "shaky") f.push("shaky");
		else if (c.state === "learning") f.push("started, not solid yet");
		const n = dependents(c, slug);
		if (n > 0) f.push(`${n} idea${n === 1 ? "" : "s"} in ${titleOf(slug)} build on it`);
		return f;
	};

	for (const item of coming) {
		if (out.length >= limit) break;
		if ((perCourse.get(item.course) ?? 0) >= PER_COURSE) continue;
		const { mine, generic, place } = course(item.course);
		const pool = mine.filter((c) => c.state !== "solid" && !taken.has(c.name));
		const title = new Set(wordsOf(item.title));
		const named = pool.filter((c) => !generic.has(c.name) && wordsOf(c.name).length > 0 && wordsOf(c.name).every((w) => title.has(w)));
		const moved = (moves[item.course] ?? []).flatMap((m) => { const c = byName.get(m.name); return c && pool.includes(c) ? [{ c, why: m.why }] : []; });
		const rank = (a: NextConcept, b: NextConcept) => dependents(b, item.course) - dependents(a, item.course) || Number(b.state === "shaky") - Number(a.state === "shaky") || (b.docs ?? 0) - (a.docs ?? 0) || a.name.localeCompare(b.name);
		// What the item names, then what the course's agenda wants, then the course's most important specific ideas; never a generic word.
		const order: { c: NextConcept; why?: string }[] = [
			...named.sort(rank).map((c) => ({ c })),
			...moved.map((m) => ({ c: m.c, why: m.why })),
			...pool.filter((c) => !generic.has(c.name)).sort((a, b) => place.get(a.name)! - place.get(b.name)!).map((c) => ({ c })),
		];
		for (const o of order) {
			const ctx = contextOf(item, titleOf(item.course), named.includes(o.c));
			const { at, via } = foundation(o.c, item.course);
			if (taken.has(at.name)) continue;
			taken.add(at.name);
			perCourse.set(item.course, (perCourse.get(item.course) ?? 0) + 1);
			out.push({ name: at.name, state: at.state, courses: [titleOf(item.course)], reasons: [ctx, ...(o.why ? [o.why] : []), ...facts(at, item.course, via)] });
			break;
		}
	}
	return out;
}
