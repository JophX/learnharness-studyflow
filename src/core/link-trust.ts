/**
 * Which cross-course links the app may state as facts (rule 42: trust depends on evidence). Pure.
 *
 * A link in mind/links.jsonl carries `evidence`:
 *  - none: written by a person or a teacher, or a within-course "needs" Claude's needs run verified. Stands.
 *  - "suggested": a model proposed it across courses and nothing has checked it. It is drawn faint on the concept map,
 *    and is stated in a list only once both of its ends are held (the learner's own answers vouch for the pair).
 *  - "statistical": inferred from where two concepts come up. Never stated.
 *  - source "text" (not statistical): a word match in the documents. Not stated across courses, except "same as".
 */
import { genericConcepts, wordsOf } from "./know-check.ts";

type State = "solid" | "learning" | "shaky" | "planned";

/** May this link be listed as a fact, seen from a concept in `selfState` to one in `otherState`? */
export function linkVouched(l: { evidence?: string; source?: string; role?: string }, selfState: State, otherState: State): boolean {
	if (l.evidence === "statistical") return false;
	// A link the library derived from the text (a shared sentence, a word inside a longer name) only shows that a word
	// recurs; between two courses' concepts it proves nothing ("software cache is used in a reactive fashion"). The one
	// exception is a stated equivalence: the notes giving one term as the name of the other.
	if (l.source === "text" && l.role !== "same-as") return false;
	if (l.evidence === "suggested") return selfState === "solid" && otherState === "solid";
	return true;
}

/**
 * Is there a concrete risk of mixing two concepts up? They share a word of their names ("vector (cg)" and
 * "vector (prestanda)", "cache miss" and "cache hit") or one is an alias of the other. Two names that are merely
 * related ("pipelining", "latency") are not a confusion: a "contrast" a model drew between them is shown as an
 * ordinary link.
 */
export function confusable(a: string, b: string, aliasesA: readonly string[] = [], aliasesB: readonly string[] = []): boolean {
	if (a === b) return false;
	const wa = new Set(wordsOf(a)), wb = wordsOf(b);
	if (wb.some((w) => wa.has(w))) return true;
	const namesA = new Set([a, ...aliasesA].map((x) => x.toLowerCase())), namesB = [b, ...aliasesB].map((x) => x.toLowerCase());
	return namesB.some((x) => namesA.has(x));
}

export interface BridgeConcept {
	name: string;
	state: State;
	folders?: string[];
	aliases?: string[];
	docs?: readonly unknown[];
	/** Judged to mean the same in every course it is in (the curation's homonym pass said "same"). */
	sameMeaning?: boolean;
	links: { other: string; role?: string; source?: string; evidence?: string }[];
}

/**
 * The names that are generic words in some course they live in (see genericConcepts: "array", "mapping", "path" are inside
 * other concepts' names or in far more documents than a typical concept). They recur by name everywhere and say nothing.
 */
export function genericNames(concepts: readonly BridgeConcept[]): Set<string> {
	const slugs = new Set(concepts.flatMap((c) => c.folders ?? []));
	const out = new Set<string>();
	for (const slug of slugs) {
		const mine = concepts.filter((c) => (c.folders ?? []).includes(slug)).map((c) => ({ name: c.name, docs: c.docs?.length ?? 0, links: c.links }));
		for (const n of genericConcepts(mine)) out.add(n);
	}
	return out;
}

/**
 * May a concept in several courses by NAME be shown as a bridge? Only when its meaning is the same in each (judged, not
 * assumed: a name alone proves nothing), it is not a generic word, and there is something to gain (not solid everywhere).
 */
export function sharedNameBridge(c: BridgeConcept, generic: ReadonlySet<string>): boolean {
	return (c.folders ?? []).length >= 2 && c.sameMeaning === true && !generic.has(c.name) && c.state !== "solid";
}
export interface CourseBridge { title: string; pairs: string[]; names: Map<string, string> }

/** The courses a link reaches through its far end: a name in several courses reaches them all only when its meaning is shared. */
export function reach(other: BridgeConcept | undefined, generic: ReadonlySet<string>): readonly string[] {
	const fs = other?.folders ?? [];
	return fs.length < 2 || (other!.sameMeaning === true && !generic.has(other!.name)) ? fs : [];
}

/**
 * "Shared with your other courses" on a course page: the terms this course shares with another, then the links that
 * reach into another course. Only links the app may state (linkVouched); a "contrast" is "vs" only where the two can be
 * confused (confusable), otherwise it is a plain link between the two.
 */
export function courseBridges(concepts: readonly BridgeConcept[], slug: string, titleOf: (folder: string) => string): CourseBridge[] {
	const byName = new Map(concepts.map((c) => [c.name, c]));
	const mine = concepts.filter((c) => (c.folders ?? []).includes(slug));
	const mineNames = new Set(mine.map((c) => c.name));
	const generic = genericNames(concepts);
	const out = new Map<string, CourseBridge>();
	const add = (folder: string, pair: string, name: string) => {
		const title = titleOf(folder);
		const e = out.get(title) ?? { title, pairs: [], names: new Map<string, string>() };
		if (!e.pairs.includes(pair)) { e.pairs.push(pair); e.names.set(pair, name); }
		out.set(title, e);
	};
	for (const c of mine) if (sharedNameBridge(c, generic)) for (const f of c.folders ?? []) if (f !== slug) add(f, c.name, c.name);
	const order: Record<string, (a: string, b: string, risk: boolean) => string> = {
		"same-as": (a, b) => `${a} = ${b}`, needs: (a, b) => `${a} needs ${b}`, uses: (a, b) => `${a} uses ${b}`,
		"used-for": (a, b) => `${a} is used for ${b}`, contrast: (a, b, risk) => (risk ? `${a} vs ${b}` : `${a} and ${b}`), "leads-to": (a, b) => `${a} leads to ${b}`,
	};
	for (const role of Object.keys(order)) {
		for (const c of mine) {
			for (const l of c.links) {
				const other = byName.get(l.other);
				if (l.role !== role || mineNames.has(l.other) || !linkVouched(l, c.state, other?.state ?? "planned")) continue;
				const risk = role === "contrast" && confusable(c.name, l.other, c.aliases, other?.aliases);
				for (const f of reach(other, generic)) if (f !== slug) add(f, order[role]!(c.name, l.other, risk), c.name);
			}
		}
	}
	return [...out.values()].sort((a, b) => b.pairs.length - a.pairs.length);
}

export interface TodayBridge { name: string; state: State; courses: string[]; via: string; shared: number }

/**
 * "Bridges between your courses" on Today: the same rules as courseBridges, seen across all courses. A concept is listed
 * for a name it holds in several courses only when sharedNameBridge allows it, or for a vouched link into another course
 * (through reach). Shaky and unheld ones first.
 */
export function todayBridges(concepts: readonly BridgeConcept[], titleOf: (folder: string) => string, limit = 14): TodayBridge[] {
	const byName = new Map(concepts.map((c) => [c.name, c]));
	const generic = genericNames(concepts);
	const out: TodayBridge[] = [];
	for (const c of concepts) {
		const own = new Set(c.folders ?? []);
		const named = sharedNameBridge(c, generic);
		const courses = new Set(named ? [...own].map(titleOf) : []);
		let via = "";
		for (const l of c.links) {
			// Only links that say something: the same idea under another name, or what a person or Claude wrote.
			if (l.role !== "same-as" && (l.source === "text" || l.role === "related")) continue;
			const other = byName.get(l.other);
			if (!linkVouched(l, c.state, other?.state ?? "planned")) continue;
			for (const f of reach(other, generic)) if (!own.has(f)) { courses.add(titleOf(f)); for (const o of own) courses.add(titleOf(o)); via ||= `${l.role === "same-as" ? "same as" : (l.role ?? "linked").replace("-", " ")} ${l.other}`; }
		}
		if (courses.size >= 2) out.push({ name: c.name, state: c.state, courses: [...courses], via, shared: own.size });
	}
	const rank = (s: State) => (s === "solid" ? 2 : s === "planned" ? 1 : 0);
	return out.sort((a, b) => rank(a.state) - rank(b.state) || b.courses.length - a.courses.length || a.name.localeCompare(b.name)).slice(0, limit);
}

/** A bridge as one readable line: "In PRESTANDA and MB · builds on random variable" (the stored via is "needs random variable"). Pure. */
export function bridgeLine(b: { courses: readonly string[]; via?: string }): string {
	const list = b.courses.length > 1 ? `${b.courses.slice(0, -1).join(", ")} and ${b.courses[b.courses.length - 1]}` : (b.courses[0] ?? "");
	const via = (b.via ?? "").replace(/^needs /, "builds on ").replace(/^uses /, "uses ");
	return `In ${list}${via ? ` · ${via}` : ""}`;
}
