/**
 * The study library's server side: what the routes call. Uploads, the
 * reader's payload, and "Deepen with Claude" (or the copy-paste fallback):
 * one prompt, one validated answer, saved as concepts and typed links.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Type, type Static } from "typebox";
import { PATHS } from "../../config.ts";
import { lessonAnswers } from "../store/lesson-answers.ts";
import { hasAnswer } from "../core/retention.ts";
import { shownCourseName } from "../core/course-name.ts";
import { emit } from "../core/events.ts";
import { keysOf, type StudyLang } from "../core/study-text.ts";
import { courseStep, findConceptSpans, sentencesOf, unwrapLines } from "../core/concept-extract.ts";
import { generalFrequencies } from "../store/general-words.ts";
import { daysUntil } from "../core/study-dates.ts";
import type { ConceptDocRef, ConceptLinkType, ConceptSummary, DocSection, LibraryDoc } from "../core/contracts.ts";
import { holds } from "../core/contracts.ts";
import { runSubmitAgent } from "../agent/subagents/submit-agent.ts";
import { addDocument, DEEPEN_DIR, docFile, docSections, docTextPath, fillScannedPages, getDoc, libraryConcepts, listDocs, noteSource, setDeepened } from "../store/library.ts";
import { runPdfReaderAgent } from "../agent/subagents/pdf-reader.ts";
import { addLink, conceptName, LINK_TYPES, pathTo } from "../store/concepts.ts";
import { conceptIndex } from "./learner-model.ts";
import { getPlan, listFolders } from "../store/folders.ts";
import { markReading, type ReadingPlace } from "../store/reading.ts";
import { engineForRole } from "./chat-handler.ts";
import { stores } from "./stores.ts";

export { addDocument, addPasted, deleteDoc, docFile, docSections, getDoc, listDocs, noteSource, saveNote, updateDoc, reassignFolder } from "../store/library.ts";
export { addLink, removeLink, conceptName, pathTo } from "../store/concepts.ts";
export { gradeConcept, allReviews, reviewOf } from "../store/review.ts";
export { claimConcept } from "../store/self-report.ts";
export { setRetentionChoice } from "../store/retention-choice.ts";
import { gradedToday } from "../store/review.ts";
import { retentionFor } from "./retention.ts";
export { updateFolderMeta, ensureFolderSlug } from "../store/folders.ts";
export { readingPlaces } from "../store/reading.ts";

/** Where the reader is in a document: the section at the top of the page. Null for an unknown document or section. */
export function recordReading(id: string, section: string): ReadingPlace | null {
	if (!getDoc(id)) return null;
	const sections = docSections(id);
	const index = sections.findIndex((s) => s.id === section);
	if (index < 0) return null;
	return markReading(id, { section, index, of: sections.length });
}

const sessions = () => stores.chatStore.listChats();

export function conceptMap(): Map<string, ConceptSummary> {
	return conceptIndex(sessions());
}

/** Everything the reader needs for one document: its text, its concepts, and each concept's connections. */
export interface EarlierIdea { name: string; doc: string; docTitle: string; uses: number }

/**
 * Ideas this document uses that an earlier step of the same course teaches (a real term there): "F2" before
 * "F3", "Lecture notes 1" before "Lecture 4", but no exercise before a lecture (courseStep). Each points at the first step that teaches it. A fact, not a guess: it replaced "Before you read",
 * whose text-statistics prerequisites were right 3 times in 11 on the fake semester (5 Nov).
 */
export function earlierInCourse(id: string, lib = libraryConcepts()): EarlierIdea[] {
	const docs = listDocs();
	const doc = docs.find((d) => d.id === id);
	const step = courseStep(doc?.title);
	if (!doc || step === null) return []; // a PM, formula sheet or notes is no step in the course
	const earlier = docs
		.map((d) => ({ d, n: courseStep(d.title) }))
		.filter((x): x is { d: LibraryDoc; n: { series: string; n: number } } => x.d.folder === doc.folder && x.n !== null && x.n.series === step.series && x.n.n < step.n)
		.sort((x, y) => x.n.n - y.n.n)
		.map((x) => x.d);
	const out: EarlierIdea[] = [];
	for (const c of lib.concepts) {
		// Taught here too is fine (Lecture 5 goes on with gradient descent from Lecture 2): the list says
		// where it was taught first.
		const uses = c.occurrences.filter((o) => o.doc === id).reduce((n, o) => n + o.count, 0);
		if (uses < 2) continue;
		const from = earlier.find((e) => c.docs.some((d) => d.doc === e.id));
		if (from) out.push({ name: c.name, doc: from.id, docTitle: from.title, uses });
	}
	return out.sort((a, b) => b.uses - a.uses).slice(0, 8);
}

export function readerPayload(id: string): { doc: LibraryDoc; sections: DocSection[]; source?: string; concepts: ConceptSummary[]; keys: [string, string][]; textPath: string; earlier: EarlierIdea[] } | null {
	const doc = getDoc(id);
	if (!doc) return null;
	const sections = docSections(id);
	const lib = libraryConcepts();
	const here = lib.concepts.filter((c) => c.occurrences.some((o) => o.doc === id));
	const index = conceptMap();
	const concepts = here.map((c) => index.get(c.name)).filter((c): c is ConceptSummary => c !== undefined);
	// Highlight keys: this document's concepts, plus every library concept it mentions.
	const keys: [string, string][] = [];
	for (const c of here) for (const k of c.keys) keys.push([k, c.name]);
	const source = doc.kind === "note" ? noteSource(id) ?? "" : undefined;
	return { doc, sections, ...(source !== undefined ? { source } : {}), concepts, keys, textPath: docTextPath(id), earlier: earlierInCourse(id, lib) };
}

/** One concept's whole picture: the atlas page. */
export function conceptPayload(name: string): { concept: ConceptSummary; path: ConceptSummary[]; neighbours: ConceptSummary[]; definitions: { definition: string; doc: string; docTitle: string; folderTitle: string }[] } | null {
	const index = conceptMap();
	const concept = index.get(conceptName(name)) ?? [...index.values()].find((c) => c.aliases?.includes(conceptName(name)));
	if (!concept) return null;
	const path = pathTo(concept.name, index).filter((c) => c.name !== concept.name);
	const neighbours = [...new Set(concept.links.map((l) => l.other))].map((n) => index.get(n)).filter((c): c is ConceptSummary => c !== undefined);
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const folders = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	const definitions = (deepenedDefinitions().get(concept.name) ?? []).map((d) => ({ ...d, docTitle: docs.get(d.doc)?.title ?? "", folderTitle: folders.get(docs.get(d.doc)?.folder ?? "") ?? "" }));
	return { concept, path, neighbours, definitions };
}

// ─── Learning path: everything a concept needs, across courses ───────────

export interface PathStep {
	name: string;
	state: ConceptSummary["state"];
	/** Course titles it lives in (term documents), and their folder slugs. */
	courses: string[];
	folders: string[];
	/** Not in any of the target's courses: the bridge from another course. */
	fromOtherCourse: boolean;
	/** Why it is on the path: the nearest later step (or the target) that needs it, and how. */
	why: { for: string; how: string; source: string; evidence?: "statistical" | "suggested" } | null;
	/** The best page to read it: where a document defines it, in the target's course first, earliest page first. */
	read: ConceptDocRef | null;
	/** The same idea under other names ("egenvärde"). */
	alsoCalled: string[];
	/** Already held under another name: "eigenvalue" is solid, so "egenvärde" is too. */
	heldAs?: string;
	definition: string | null;
	review?: ConceptSummary["review"];
}

export interface LearningPath {
	target: string;
	targetCourses: string[];
	targetFolders: string[];
	steps: PathStep[];
	/** How many steps are already solid. */
	held: number;
	courses: string[];
}

const PATH_MAX = 24;

/** The document is about the concept: its title names it ("Lecture 3 - Classification and logistic regression", "F3 - Stabilitet och poler"). */
function titleNames(title: string, names: readonly string[]): boolean {
	const t = new Set([` ${keysOf(title, "en")[0]} `, ` ${keysOf(title, "sv").at(-1)} `]);
	return names.some((n) => [...new Set([...keysOf(n, "en"), ...keysOf(n, "sv")])].some((k) => [...t].some((x) => x.includes(` ${k} `))));
}

function bestRead(c: ConceptSummary, targetFolders: ReadonlySet<string>): ConceptDocRef | null {
	const refs = c.docs ?? [];
	if (!refs.length) return null;
	// A definition first, then a document whose title is about it (not the course PM that lists it), then
	// the target's course, then where it comes up most, earliest page first.
	const named = new Map<string, boolean>();
	const about = (r: ConceptDocRef) => {
		if (!named.has(r.doc)) named.set(r.doc, titleNames(r.docTitle, [c.name, ...(c.aliases ?? [])]));
		return named.get(r.doc)!;
	};
	const score = (r: ConceptDocRef) => (r.defines ? 100 : 0) + (about(r) ? 40 : 0) + (targetFolders.has(r.folder) ? 20 : 0) + Math.min(10, r.count) - (r.page ?? 0) * 0.5;
	return [...refs].sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** The prerequisites of a concept in study order (what it needs first), each with where to read it and why. */
export function learningPath(name: string): LearningPath | null {
	const index = conceptMap();
	const target = index.get(conceptName(name)) ?? [...index.values()].find((c) => c.aliases?.includes(conceptName(name)));
	if (!target) return null;
	const order = pathTo(target.name, index);
	// Keep the steps closest to the target when the tree is large (they are the ones it uses directly).
	const steps = order.length > PATH_MAX ? order.slice(order.length - PATH_MAX) : order;
	const folderTitles = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	const targetFolders = new Set(target.folders ?? []);
	const defs = deepenedDefinitions();
	const out: PathStep[] = steps.map((c, i) => {
		// The nearest later step that needs this one explains why it is here.
		let why: PathStep["why"] = null;
		for (let j = i + 1; j < steps.length && !why; j++) {
			const l = steps[j]!.links.find((x) => x.role === "needs" && x.other === c.name);
			if (l) why = { for: steps[j]!.name, how: l.how, source: l.source ?? "text", ...(l.evidence ? { evidence: l.evidence } : {}) };
		}
		const read = bestRead(c, targetFolders);
		const folders = c.folders ?? [];
		const alsoCalled = c.links.filter((l) => l.role === "same-as").map((l) => l.other);
		const twin = (n: string) => index.get(n);
		const heldAs = holds(c) ? undefined : alsoCalled.find((n) => { const t = twin(n); return t !== undefined && holds(t); });
		return {
			name: c.name,
			state: c.state,
			courses: folders.map((f) => folderTitles.get(f) ?? f),
			folders,
			fromOtherCourse: c.name !== target.name && folders.length > 0 && !folders.some((f) => targetFolders.has(f)),
			why,
			read,
			alsoCalled,
			...(heldAs ? { heldAs } : {}),
			definition: defs.get(c.name)?.[0]?.definition ?? (read?.defines ? read.snippet : null),
			...(c.review ? { review: c.review } : {}),
		};
	});
	return {
		target: target.name,
		targetCourses: [...targetFolders].map((f) => folderTitles.get(f) ?? f),
		targetFolders: [...targetFolders],
		steps: out,
		held: out.filter((s) => holds(s) || s.heldAs).length,
		courses: [...new Set(out.flatMap((s) => s.courses))],
	};
}

export interface RouteHop {
	from: string;
	to: string;
	role: string;
	how: string;
	source: string;
	evidence?: "statistical" | "suggested";
	/** Course titles of `to`. */
	courses: string[];
}

/** How much a link says, as a distance: the same idea under another name is closest; plain co-occurrence is farthest. */
function hopCost(l: { role?: string; type?: string; source?: string; evidence?: string }): number {
	if (l.role === "same-as") return 0.3;
	const written = l.source === "claude" || l.source === "you" || l.source === "teacher";
	if (l.role === "related") return written ? 1.2 : 2.5;
	// An inferred "needs" is right about 62% of the time (semester gold set): dearer than a stated link.
	if (l.evidence === "statistical") return 1.6;
	// A model's suggestion across courses: usable, but dearer than a link someone stated until the learner's answers confirm it.
	if (l.evidence === "suggested") return 1.4;
	return written ? 0.8 : 1;
}

/**
 * Why two concepts connect: the cheapest route between them through the typed links (Dijkstra),
 * each hop with what the link says and who made it. Null when they do not connect within 7 hops.
 */
export function connectionRoute(a: string, b: string): { from: string; to: string; hops: RouteHop[]; cost: number; strength: "same idea" | "close" | "some" | "loose" } | null {
	const index = conceptMap();
	const find = (n: string) => index.get(conceptName(n)) ?? [...index.values()].find((c) => c.aliases?.includes(conceptName(n)));
	const start = find(a);
	const goal = find(b);
	if (!start || !goal) return null;
	const title = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	if (start.name === goal.name) return { from: start.name, to: goal.name, hops: [], cost: 0, strength: "same idea" };
	const dist = new Map<string, number>([[start.name, 0]]);
	const prev = new Map<string, { from: string; link: ConceptSummary["links"][number] }>();
	const hopsTo = new Map<string, number>([[start.name, 0]]);
	const done = new Set<string>();
	// The graph is small (hundreds of concepts): a linear scan for the next node is fine.
	while (true) {
		let cur: string | null = null;
		let best = Infinity;
		for (const [n, d] of dist) if (!done.has(n) && d < best) { best = d; cur = n; }
		if (cur === null || cur === goal.name) break;
		done.add(cur);
		if ((hopsTo.get(cur) ?? 0) >= 7) continue;
		for (const l of index.get(cur)?.links ?? []) {
			if (!index.has(l.other) || done.has(l.other)) continue;
			// Passing through a hub ("function", "matrix") says little: the more links a concept has, the dearer it is to cross.
			const degree = index.get(l.other)?.links.length ?? 0;
			const d = best + hopCost(l) + (l.other === goal.name ? 0 : Math.min(1.5, degree / 40));
			if (d < (dist.get(l.other) ?? Infinity)) {
				dist.set(l.other, d);
				prev.set(l.other, { from: cur, link: l });
				hopsTo.set(l.other, (hopsTo.get(cur) ?? 0) + 1);
			}
		}
	}
	if (!prev.has(goal.name)) return null;
	const hops: RouteHop[] = [];
	for (let n = goal.name; n !== start.name; ) {
		const p = prev.get(n)!;
		hops.unshift({ from: p.from, to: n, role: p.link.role ?? "related", how: p.link.how, source: p.link.source ?? "text", ...(p.link.evidence ? { evidence: p.link.evidence } : {}), courses: (index.get(n)?.folders ?? []).map((f) => title.get(f) ?? f) });
		n = p.from;
	}
	const cost = Math.round((dist.get(goal.name) ?? 0) * 100) / 100;
	const strength = hops.every((h) => h.role === "same-as") ? "same idea" : cost <= 2 ? "close" : cost <= 4.5 ? "some" : "loose";
	return { from: start.name, to: goal.name, hops, cost, strength };
}

export interface NextIdea {
	name: string;
	state: ConceptSummary["state"];
	courses: string[];
	reasons: string[];
	score: number;
}

/**
 * What to study next: ideas not held yet that open the most. Each counts for the courses it
 * bridges, the exams coming up in those courses, how many other ideas build on it, and whether
 * what it needs is already held (the next step should be within reach, not three steps away).
 */
export function studyNext(limit = 3, now = new Date()): NextIdea[] {
	const index = conceptMap();
	const folders = listFolders();
	const title = new Map(folders.map((f) => [f.slug, shownCourseName(f)]));
	const examDays = new Map<string, number>();
	for (const f of folders) {
		if (!f.examDate) continue;
		const days = daysUntil(f.examDate, now);
		if (days >= 0) examDays.set(f.slug, days);
	}
	const held = (n: string) => {
		const c = index.get(n);
		return (c !== undefined && holds(c)) || c?.links.some((l) => { const t = l.role === "same-as" ? index.get(l.other) : undefined; return t !== undefined && holds(t); });
	};
	const out: NextIdea[] = [];
	for (const c of index.values()) {
		if (held(c.name) || !(c.docs?.length)) continue;
		const own = c.folders ?? [];
		const reasons: string[] = [];
		let score = 0;
		const bridged = new Set(own);
		for (const l of c.links) if (l.role === "same-as") for (const f of index.get(l.other)?.folders ?? []) bridged.add(f);
		if (bridged.size >= 2) {
			score += 2 * (bridged.size - 1);
			reasons.push(`in ${bridged.size} courses`);
		}
		const soonest = Math.min(...[...bridged].map((f) => examDays.get(f) ?? Infinity));
		if (Number.isFinite(soonest) && soonest <= 21) {
			score += (22 - soonest) / 4;
			const f = [...bridged].find((x) => examDays.get(x) === soonest)!;
			reasons.push(`${title.get(f) ?? f} exam in ${soonest} d`);
		}
		const opens = c.links.filter((l) => l.role === "leads-to").length;
		if (opens > 0) {
			score += Math.min(4, opens) * 0.75;
			reasons.push(`${opens} idea${opens === 1 ? "" : "s"} build on it`);
		}
		const needs = c.links.filter((l) => l.role === "needs").map((l) => l.other);
		const missing = needs.filter((n) => !held(n));
		if (needs.length && !missing.length) {
			score += 1.5;
			reasons.push("you hold what it needs");
		} else if (missing.length) {
			score -= 0.5 * missing.length;
			const stated = missing.filter((n) => c.links.some((l) => l.role === "needs" && l.other === n && l.evidence !== "statistical"));
			reasons.push(stated.length ? `needs ${stated.slice(0, 2).join(", ")} first` : `often used with ${missing.slice(0, 2).join(", ")}, not held yet`);
		}
		if (c.state === "shaky") {
			score += 1;
			reasons.unshift("shaky");
		}
		if (score > 0) out.push({ name: c.name, state: c.state, courses: [...bridged].map((f) => title.get(f) ?? f), reasons, score: Math.round(score * 100) / 100 });
	}
	// One idea, one slot: "eigenvector" and its Swedish twin "egenvektorer" are not two suggestions.
	const picked: NextIdea[] = [];
	const taken = new Set<string>();
	for (const x of out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))) {
		if (taken.has(x.name)) continue;
		picked.push(x);
		taken.add(x.name);
		for (const l of index.get(x.name)?.links ?? []) if (l.role === "same-as") taken.add(l.other);
		if (picked.length >= limit) break;
	}
	return picked;
}

// ─── Deepen with Claude / copy-paste ──────────────────────────────────────

const deepenSchema = Type.Object({
	concepts: Type.Array(Type.Object({
		name: Type.String({ minLength: 1, description: "Short plain name, lowercase. Reuse an existing name exactly when it is the same idea." }),
		aliases: Type.Optional(Type.Array(Type.String(), { description: "Other ways this document writes it: acronym, plural, Swedish term." })),
		definition: Type.String({ minLength: 1, description: "One sentence, in English, that defines it the way this document uses it." }),
	})),
	links: Type.Array(Type.Object({
		a: Type.String({ minLength: 1 }),
		b: Type.String({ minLength: 1 }),
		type: Type.Union([Type.Literal("prerequisite"), Type.Literal("same-as"), Type.Literal("contrast"), Type.Literal("application"), Type.Literal("part-of"), Type.Literal("related")]),
		how: Type.String({ minLength: 1, description: "One sentence: the exact correspondence and how far it holds." }),
	})),
});
export type DeepenAnswer = Static<typeof deepenSchema>;

const MAX_TEXT = 60_000;

/** The prompt, the same for the background model and for copy-paste into any chat. */
export function deepenPrompt(id: string, forPaste: boolean): string {
	const doc = getDoc(id);
	if (!doc) throw new Error("That document is gone (deleted?). Reload the folder page.");
	const sections = docSections(id);
	const lib = libraryConcepts();
	const folders = new Map(listFolders().map((f) => [f.slug, shownCourseName(f)]));
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const mine = lib.concepts.filter((c) => c.docs.some((d) => d.doc === id)).map((c) => c.name);
	const elsewhere = lib.concepts
		.filter((c) => c.docs.some((d) => docs.get(d.doc)?.folder !== doc.folder))
		.slice(0, 300)
		.map((c) => `${c.name} (${[...new Set(c.docs.map((d) => folders.get(docs.get(d.doc)?.folder ?? "") ?? ""))].filter(Boolean).join(", ")})`);
	let text = sections.map((s) => `## ${s.title}${s.page ? ` [page ${s.page}]` : ""}\n${s.text}`).join("\n\n");
	if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n[... the rest of the document is cut here]`;
	return [
		`You are mapping the concepts of one document from a student's course "${folders.get(doc.folder) ?? doc.folder}", and how they connect to the student's other courses. The student studies in English; this document is in ${doc.lang === "sv" ? "Swedish" : "English"}.`,
		"",
		"The student uses your answer in two places: the concept list of this course, where each concept is a card they can open and be quizzed on, and the links between concepts, where the app shows how an idea in this course is the same as, needs, or contrasts with an idea in another. A link is only worth keeping if it teaches the student something they would otherwise miss.",
		"",
		"1. CONCEPTS: list the real concepts this document teaches or uses (not course logistics, not single variable letters). Use short plain lowercase English names; for a Swedish document, name each concept in English and put the Swedish term in its aliases. Reuse an existing name below exactly when it is the same idea. Give each a one-sentence definition as this document uses it. Usually 10 to 40 concepts. Example: name 'spatial locality', aliases ['rumslig lokalitet'], definition 'Programs tend to use addresses near ones they just used, so a cache loads a whole line.' Not concepts: 'lecture 3', 'the exam', 'figure 2', 'x', 'example'.",
		"2. LINKS: give every true, useful link, especially ACROSS courses (to the concepts listed under OTHER COURSES), with one of these types:",
		"   - prerequisite: a must be understood before b (a comes first)",
		"   - same-as: the same idea under another name, notation, field or language",
		"   - contrast: easily confused, or opposite choices; say the difference",
		"   - application: a is used to do b",
		"   - part-of: a is a component of b",
		"   - related: connected, but none of the above",
		"   Each link's `how` is one sentence naming the exact correspondence and how far it holds. No decorative links. Usually 15 to 60 links. Example of a good cross-course link: a 'quadtree' in graphics and 'spatial index' in databases, type same-as, how 'both split a plane into nested rectangles so a lookup visits only the cells near the query; the database version stores keys, the graphics version stores triangles.' Bad: 'cache' related to 'memory' (obvious, says nothing), or any link whose `how` only restates the two names.",
	"   Edge cases: do not link a concept to itself under another spelling (merge it by reusing the name). When the correspondence holds only in part, say how far in `how` and use related, not same-as. Give a prerequisite only when the second idea cannot be understood without the first. If the document is short or thin, return fewer concepts and links: never pad to reach the usual counts, and never invent a link to a concept you do not see in the lists below.",
		"",
		`FOUND IN THIS DOCUMENT BY A SIMPLE EXTRACTOR (keep, rename or drop): ${mine.join(", ") || "none"}`,
		"",
		`OTHER COURSES' CONCEPTS: ${elsewhere.join("; ") || "none yet"}`,
		"",
		`THE DOCUMENT: "${doc.title}"`,
		text,
		...(forPaste
			? ["", "Reply with ONLY one JSON object, no prose, exactly in this shape:", '{"concepts":[{"name":"...","aliases":["..."],"definition":"..."}],"links":[{"a":"...","b":"...","type":"prerequisite","how":"..."}]}']
			: ["", "Submit the whole answer with one call to submit_concept_map."]),
	].join("\n");
}

/** Pull the JSON object out of a pasted reply (it may sit in a code fence or among prose). */
export function parseDeepenReply(text: string): DeepenAnswer {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
	const raw = fenced ? fenced[1]! : text;
	const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
	if (start < 0 || end <= start) throw new Error("No JSON object found in the reply.");
	let value: unknown;
	try {
		value = JSON.parse(raw.slice(start, end + 1));
	} catch (e) {
		throw new Error(`The reply's JSON does not parse: ${e instanceof Error ? e.message : String(e)}`);
	}
	const v = value as Partial<DeepenAnswer>;
	if (!Array.isArray(v.concepts) || !Array.isArray(v.links)) throw new Error('The reply needs "concepts" and "links" arrays.');
	return {
		concepts: v.concepts.filter((c) => c && typeof c.name === "string" && c.name.trim()).map((c) => ({ name: c.name, ...(Array.isArray(c.aliases) ? { aliases: c.aliases.filter((a): a is string => typeof a === "string") } : {}), definition: typeof c.definition === "string" ? c.definition : "" })),
		links: v.links.filter((l) => l && typeof l.a === "string" && typeof l.b === "string" && LINK_TYPES.includes(l.type as ConceptLinkType)).map((l) => ({ a: l.a, b: l.b, type: l.type as ConceptLinkType, how: typeof l.how === "string" ? l.how : "" })),
	};
}

export interface DeepenStored {
	at: string;
	source: "claude" | "paste";
	concepts: { name: string; aliases: string[]; definition: string }[];
}

/** Save an answer: its concepts become terms the extractor looks for in this document; its links are written links. */
export function saveDeepen(id: string, answer: DeepenAnswer, source: "claude" | "paste"): { concepts: number; links: number; skipped: number } {
	const doc = getDoc(id);
	if (!doc) throw new Error("That document is gone (deleted?). Reload the folder page.");
	const concepts = answer.concepts.map((c) => ({ name: conceptName(c.name), aliases: (c.aliases ?? []).map(conceptName).filter(Boolean), definition: c.definition.trim() }));
	const known = new Set<string>([...concepts.map((c) => c.name), ...concepts.flatMap((c) => c.aliases), ...libraryConcepts().concepts.map((c) => c.name), ...conceptMap().keys()]);
	const stored: DeepenStored = { at: new Date().toISOString(), source, concepts };
	fs.mkdirSync(DEEPEN_DIR(), { recursive: true });
	fs.writeFileSync(path.join(DEEPEN_DIR(), `${id}.json`), JSON.stringify(stored, null, 1));
	let links = 0, skipped = 0;
	for (const l of answer.links) {
		const a = conceptName(l.a), b = conceptName(l.b);
		// A link must name concepts that exist somewhere: an invented name has nothing to point at.
		if (a === b || !known.has(a) || !known.has(b) || !l.how.trim()) { skipped++; continue; }
		addLink(a, b, l.how.trim(), l.type, source === "claude" ? "claude" : "you");
		links++;
	}
	setDeepened(id, stored.at);
	return { concepts: concepts.length, links, skipped };
}

/** What Claude (or a pasted answer) said about this document's concepts: definitions by name. */
export function deepenedDefinitions(): Map<string, { definition: string; doc: string }[]> {
	const out = new Map<string, { definition: string; doc: string }[]>();
	if (!fs.existsSync(DEEPEN_DIR())) return out;
	for (const f of fs.readdirSync(DEEPEN_DIR()).filter((x) => x.endsWith(".json"))) {
		try {
			const s = JSON.parse(fs.readFileSync(path.join(DEEPEN_DIR(), f), "utf8")) as DeepenStored;
			for (const c of s.concepts) {
				if (!c.definition) continue;
				const list = out.get(c.name) ?? [];
				list.push({ definition: c.definition, doc: f.slice(0, -5) });
				out.set(c.name, list);
			}
		} catch (e) { console.warn(`Skipped an unreadable concept answer (${f}); deepen that document again to rebuild it.`, e); }
	}
	return out;
}

const running = new Map<string, { status: "queued" | "running" | "done" | "failed"; startedAt: string; error?: string; result?: { concepts: number; links: number; skipped: number } }>();
/** One document at a time: each run is a Claude CLI process, and the PC has other work. */
let queue: Promise<void> = Promise.resolve();

export function deepenStatus(id: string) {
	return running.get(id) ?? null;
}

/** Every document of a folder that Claude has not read yet, queued one after another. */
export function startDeepenFolder(slug: string, all = false): { queued: number; error?: string } {
	let queued = 0;
	for (const d of listDocs(slug)) {
		if (!all && d.deepenedAt) continue;
		const r = startDeepen(d.id);
		if (r.started) queued++;
		else if (r.error && r.error !== "Already running.") return { queued, error: r.error };
	}
	return { queued };
}

/** Run "Deepen with Claude" in the background on the configured extractor model (the user's Claude Code login). */
export function startDeepen(id: string): { started: boolean; error?: string } {
	if (!getDoc(id)) return { started: false, error: "That document is gone (deleted?). Reload the folder page." };
	const now = running.get(id)?.status;
	if (now === "running" || now === "queued") return { started: false, error: "Already running." };
	const engine = engineForRole("extractor");
	if (!engine) return { started: false, error: "No model is set up. Choose one in Settings → Agent → Models (Claude Code works with your Claude login)." };
	running.set(id, { status: "queued", startedAt: new Date().toISOString() });
	emit("chats-changed", {});
	queue = queue.then(async () => {
		running.set(id, { status: "running", startedAt: running.get(id)!.startedAt });
		emit("chats-changed", {});
		try {
			const answer = await runSubmitAgent<DeepenAnswer>({
				role: "extractor",
				toolName: "submit_concept_map",
				toolDescription: "Submit this document's concepts and their typed links, all at once.",
				parameters: deepenSchema,
				fill: (input) => input as DeepenAnswer,
				systemPrompt: "You map course material into concepts and typed links for a student's study app. Be accurate and specific. A concept is a term the course could quiz; a link is a true correspondence between two of them that a student would otherwise miss. Use only concept names from the document or the lists you are given; never invent a link, and never pad.",
				prompt: deepenPrompt(id, false),
				engine,
				signal: undefined,
				onStep: () => {},
				neverSubmitted: "The model did not submit a concept map.",
				maxTurns: 4,
			});
			const result = saveDeepen(id, answer, "claude");
			running.set(id, { status: "done", startedAt: running.get(id)!.startedAt, result });
		} catch (e) {
			running.set(id, { status: "failed", startedAt: running.get(id)!.startedAt, error: e instanceof Error ? e.message : String(e) });
		}
		emit("chats-changed", {});
	});
	return { started: true };
}

// ─── Read scanned pages (Claude transcribes image-only PDF pages) ─────────

const scanning = new Map<string, { status: "queued" | "running" | "done" | "failed"; startedAt: string; error?: string; result?: { pages: number; remaining: number } }>();
const SCAN_BATCH = 6;

export function transcribeStatus(id: string) {
	return scanning.get(id) ?? null;
}

/** The pdf-reader's instructions for a transcription: the text itself, page by page, no brief. */
export function transcribeQuestion(pages: readonly number[]): string {
	return [
		`TRANSCRIBE, do not summarize. Pages ${pages.join(", ")} of this PDF are scanned images with no text layer.`,
		"Render each of them with pdf_render (150 dpi; 200 for small print) and write down everything on the page, word for word, in the page's own language (never translate).",
		"Markdown: headings as headings, lists as lists, equations in LaTeX ($...$), tables as Markdown tables, a figure as one line [Figure: what it shows].",
		`Your whole answer is, for each page in order, a line "## Page N" followed by that page's text. Nothing else: no brief, no commentary, no citations.`,
	].join("\n");
}

/** "## Page N" blocks of a transcription, kept only for the pages that were asked for. */
export function parseTranscription(text: string, asked: readonly number[]): Map<number, string> {
	const out = new Map<number, string>();
	const want = new Set(asked);
	const parts = text.split(/^#{1,3}\s*Page\s+(\d+)\s*$/im);
	for (let i = 1; i + 1 < parts.length; i += 2) {
		const page = Number(parts[i]);
		const body = parts[i + 1]!.trim();
		if (want.has(page) && body && !out.has(page)) out.set(page, body);
	}
	return out;
}

/** Transcribe a PDF's scanned pages with the PDF reader (the user's Claude login), in batches, in the background. */
export function startTranscribe(id: string): { started: boolean; error?: string } {
	const doc = getDoc(id);
	if (!doc || doc.ext !== "pdf") return { started: false, error: "Only a PDF can have scanned pages. Nothing to read in this document." };
	const pages = docSections(id).filter((s) => s.scanned && s.page !== undefined).map((s) => s.page!);
	if (!pages.length) return { started: false, error: "Every page of this document already has text, so there is nothing to read." };
	const now = scanning.get(id)?.status;
	if (now === "running" || now === "queued") return { started: false, error: "Already running." };
	const engine = engineForRole("pdfReader");
	if (!engine) return { started: false, error: "No model is set up. Choose one in Settings → Agent → Models (Claude Code works with your Claude login)." };
	const file = docFile(id)?.file;
	if (!file) return { started: false, error: "The stored copy of this PDF is gone. Delete the document and add the file again." };
	const startedAt = new Date().toISOString();
	scanning.set(id, { status: "queued", startedAt });
	emit("chats-changed", {});
	queue = queue.then(async () => {
		scanning.set(id, { status: "running", startedAt });
		emit("chats-changed", {});
		try {
			const got = new Map<number, string>();
			for (let i = 0; i < pages.length; i += SCAN_BATCH) {
				const batch = pages.slice(i, i + SCAN_BATCH);
				const r = await runPdfReaderAgent({ path: file, question: transcribeQuestion(batch) }, { engine, maxIterations: 4 + batch.length * 2 });
				if (r.brief.startsWith("PDF failed:")) throw new Error(r.brief);
				for (const [p, t] of parseTranscription(r.brief, batch)) got.set(p, t);
				// Save as we go: a long scan shows its first pages while the rest are read.
				if (got.size) fillScannedPages(id, got);
				emit("chats-changed", {});
			}
			const remaining = docSections(id).filter((s) => s.scanned).length;
			if (!got.size) throw new Error("Claude could not read any text from these pages. Try again; if it fails again the scan may be too faint, so scan it again at a higher quality.");
			scanning.set(id, { status: "done", startedAt, result: { pages: got.size, remaining } });
		} catch (e) {
			scanning.set(id, { status: "failed", startedAt, error: e instanceof Error ? e.message : String(e) });
		}
		emit("chats-changed", {});
	});
	return { started: true };
}

/** The language-aware keys of a name, for the client's highlighter. */
export function nameKeys(name: string, lang: StudyLang): string[] {
	return keysOf(name, lang);
}

/** Upload helper for the route: one file into one folder, with a readable error. */
export async function uploadOne(folder: string, file: File): Promise<{ ok: true; doc: LibraryDoc } | { ok: false; fileName: string; error: string }> {
	try {
		const doc = await addDocument({ folder, fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
		return { ok: true, doc };
	} catch (e) {
		return { ok: false, fileName: file.name, error: e instanceof Error ? e.message : String(e) };
	}
}

// ─── Review queue ────────────────────────────────────────────────────────

export interface ReviewItem {
	name: string;
	/** Why it is on the page: "Fading (72% recalled); you need it for Lab 2 on 2026-11-12". */
	why?: string;
	dueAt?: string;
	state: ConceptSummary["state"];
	review?: ConceptSummary["review"];
	folders: string[];
	/** The question: explain it, and how it meets another idea. */
	prompt: string;
	partner?: { other: string; role: string; how: string };
	definitions: { definition: string; docTitle: string }[];
	snippets: NonNullable<ConceptSummary["docs"]>;
	links: ConceptSummary["links"];
	examInDays?: number;
	/**
	 * The answer key to listen to, each part in its own document's language: the defining sentences from
	 * your documents (free), Claude's definition when the document was deepened, and how it meets its
	 * partner idea. Listen mode reads these after the think pause.
	 */
	spoken: { text: string; lang?: StudyLang }[];
	/** The question to listen to: the English frame, and each quoted name in the language its documents use. */
	promptSpoken: { text: string; lang: StudyLang }[];
	/** The ideas a good answer names (the partner, the other name, what the definitions use): a free check of your answer. */
	ideas: { name: string; aliases: string[] }[];
}

const ROLE_ASK: Record<string, (a: string, b: string) => string> = {
	needs: (a, b) => `What does "${a}" need from "${b}"?`,
	"leads-to": (a, b) => `How does "${a}" lead to "${b}"?`,
	"used-for": (a, b) => `How is "${a}" used for "${b}"?`,
	uses: (a, b) => `How does "${a}" use "${b}"?`,
	"same-as": (a, b) => `"${a}" and "${b}" are the same idea. Where does each come from, and what is the same?`,
	contrast: (a, b) => `What is the difference between "${a}" and "${b}"?`,
	"part-of": (a, b) => `What part does "${a}" play in "${b}"?`,
	"has-part": (a, b) => `What does "${b}" do inside "${a}"?`,
	related: (a, b) => `How are "${a}" and "${b}" connected?`,
};

/**
 * Every sentence that names the idea, in every section it occurs in: the answer's candidates. The extractor
 * keeps one sentence per section (the first mention, or the defining one), and the first mention is often a
 * heading ("5. The Poisson distribution") while the next sentence defines it ("The Poisson distribution
 * models the number of events ..."). `names` are the idea's names (its own, its aliases and same-as twins).
 */
export function answerCandidates(occurrences: readonly { doc: string; section: string; snippet: string; defines: boolean }[], names: readonly string[], keyToName: ReadonlyMap<string, string>): { doc: string; section: string; snippet: string; defines: boolean }[] {
	const out: { doc: string; section: string; snippet: string; defines: boolean }[] = [];
	const seen = new Set<string>();
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const want = new Set(names);
	const bySection = new Map<string, DocSection | undefined>();
	for (const o of occurrences) {
		const key = `${o.doc}#${o.section}`;
		if (!bySection.has(key)) bySection.set(key, docSections(o.doc).find((s) => s.id === o.section));
		const sec = bySection.get(key);
		if (!sec?.text) continue;
		const lang: StudyLang = docs.get(o.doc)?.lang === "sv" ? "sv" : "en";
		for (const s of sentencesOf(unwrapLines(sec.text, { blank: true }))) {
			const text = s.text.replace(/\s+/g, " ").replace(/^([-*•▪●◦#]+|\d+[.)])\s+/, "").replace(/\*\*/g, "").trim();
			if (!text || text.length > 400 || seen.has(text)) continue;
			if (!findConceptSpans(text, lang, keyToName).some((sp) => want.has(sp.name))) continue;
			seen.add(text);
			out.push({ doc: o.doc, section: o.section, snippet: text, defines: o.defines && text.startsWith(o.snippet.replace(/…$/, "").slice(0, 60)) });
		}
	}
	return out;
}

/**
 * The sentences to read as an idea's answer, best first: wording that defines ("is called", "is a",
 * "kallas", "definieras", "är en"), where the text defines it, a whole sentence of a readable length, and
 * little formula. Not a heading ("Maximum likelihood estimation"), a question, a formula cut in half
 * ("hat - θ)2] = Var(θ-hat) + ...") or a list of numbers ("Egenvärdena är 3 och -2."). At most two, the
 * second only when it defines too.
 */
export function answerSentences<T extends { snippet: string; defines: boolean; doc?: string }>(occurrences: readonly T[], reference: (doc: string) => boolean = () => false): T[] {
	const score = (o: T) => {
		const t = o.snippet.trim();
		let s = 0;
		// A syllabus line ("Lecture 2: Gradient descent and regularization.", "Assignment 1: ..."): a short
		// numbered label before a colon. A course PM, formula sheet or notes say what is taught, not what it is.
		if (/^[^:.]{0,30}\d[^:]*:/.test(t) && t.indexOf(":") < 32) s -= 3;
		if (o.doc && reference(o.doc)) s -= 1;
		if (/\b(?:is|are)\s+(?:called|defined(?:\s+as)?|said\s+to\s+be|an?|the)\b|\bmeans\b|\b(?:kallas|definieras|betyder|innebär)\b|(?:^|\s)är\s+(?:en|ett|den|det)\s/i.test(t)) s += 3;
		if (o.defines) s += 2;
		if (/^[\p{Lu}"(]/u.test(t) && /[.!]$/.test(t)) s += 1;
		if (/\?$/.test(t)) s -= 3;
		if (t.length < 30 || t.split(/\s+/).length < 6) s -= 2;
		if (t.length >= 40 && t.length <= 230) s += 1;
		if ((t.match(/[=^_\{}[\]|]/g) ?? []).length > 3) s -= 2;
		if (/(?:^|\s)är\s+-?\d/.test(t) || /\bis\s+-?\d/.test(t)) s -= 2;
		return s;
	};
	const seen = new Set<string>();
	return occurrences
		.map((o) => ({ o, s: score(o) }))
		.filter((x) => x.s >= 2 && !seen.has(x.o.snippet) && seen.add(x.o.snippet))
		.sort((a, b) => b.s - a.s)
		// A second sentence only when it defines too (not "Expectation, variance, ... and correlation.").
		.filter((x, i) => i === 0 || (i === 1 && x.s >= 4))
		.map((x) => x.o);
}

/**
 * A name's language, for its voice: å, ä or ö; else which everyday language uses its words (clearly more);
 * else the other language than its same-as twin ("feedback" beside "återkoppling", though the Swedish notes
 * are where it is a term); else most of the documents it is a term of.
 */
function nameLanguage(n: string, index: Map<string, ConceptSummary>, langOfDoc: (doc: string) => StudyLang, general: ReturnType<typeof generalFrequencies>): StudyLang {
	const wordLang = (w0: string): StudyLang | undefined => {
		if (/[åäö]/i.test(w0)) return "sv";
		let en = 0, sv = 0;
		for (const w of w0.split(" ")) {
			en += general.en.get(keysOf(w, "en").at(-1) ?? w) ?? 0;
			sv += general.sv.get(keysOf(w, "sv").at(-1) ?? w) ?? 0;
		}
		return en > 2 * sv ? "en" : sv > 2 * en ? "sv" : undefined;
	};
	const own = wordLang(n);
	if (own) return own;
	const twin = (index.get(n)?.links ?? []).filter((l) => l.role === "same-as").map((l) => wordLang(l.other)).find(Boolean);
	if (twin) return twin === "sv" ? "en" : "sv";
	const refs = index.get(n)?.docs ?? [];
	const sv = refs.filter((r) => langOfDoc(r.doc) === "sv").length;
	return refs.length && sv * 2 > refs.length ? "sv" : "en";
}

export interface GlossaryEntry {
	/** The Swedish name and the English one ("återkoppling", "feedback"). */
	sv: string;
	en: string;
	/** The sentence that defines it, from the course's own documents, with its language and document. */
	definition?: { text: string; lang: StudyLang; doc: string; docTitle: string };
	state: ConceptSummary["state"];
}

/**
 * A course's two-language glossary: every same-as pair the documents give ("återkoppling (feedback)"),
 * Swedish and English, each with the sentence that defines it. For an English-first student in a Swedish
 * course: the exam's words, and their meaning, to read or to listen to (each name in its own voice).
 */
export function courseGlossary(folder: string): GlossaryEntry[] {
	const index = conceptMap();
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const langOf = (doc: string): StudyLang => (docs.get(doc)?.lang === "sv" ? "sv" : "en");
	const general = generalFrequencies();
	const lib = libraryConcepts();
	const occurrencesOf = new Map(lib.concepts.map((c) => [c.name, c.occurrences]));
	const inFolder = (n: string) => (index.get(n)?.folders ?? []).includes(folder);
	const out: GlossaryEntry[] = [];
	const seen = new Set<string>();
	for (const l of lib.links) {
		if (l.type !== "same-as" || !(inFolder(l.a) || inFolder(l.b))) continue;
		const la = nameLanguage(l.a, index, langOf, general), lb = nameLanguage(l.b, index, langOf, general);
		if (la === lb) continue; // the same idea under two names of one language is not a glossary pair
		const [sv, en] = la === "sv" ? [l.a, l.b] : [l.b, l.a];
		const key = `${sv}|${en}`;
		if (seen.has(key)) continue;
		seen.add(key);
		// Its definition from this course's documents first.
		const occ = [...(occurrencesOf.get(sv) ?? []), ...(occurrencesOf.get(en) ?? [])];
		const here = occ.filter((o) => docs.get(o.doc)?.folder === folder);
		const best = answerSentences(here.length ? here : occ)[0];
		const state = index.get(sv)?.state ?? index.get(en)?.state ?? "planned";
		out.push({ sv, en, ...(best ? { definition: { text: best.snippet, lang: langOf(best.doc), doc: best.doc, docTitle: docs.get(best.doc)?.title ?? "" } } : {}), state });
	}
	return out.sort((a, b) => a.sv.localeCompare(b.sv, "sv"));
}

function examDays(examDate: string | undefined, now: Date): number | undefined {
	if (!examDate) return undefined;
	const days = daysUntil(examDate, now);
	return days >= 0 ? days : undefined;
}

export function reviewQueue(folder?: string, now = new Date(), doc?: string): { due: ReviewItem[]; later: number; nextDue?: string; coming: ReviewItem[]; fading: ReviewItem[]; courses: { slug: string; title: string; planned: boolean }[]; exams: { slug: string; title: string; examDate: string; days: number }[]; doc?: { id: string; title: string; folder: string; textPath: string }; today: number } {
	const index = conceptMap();
	const folders = listFolders();
	const exams = folders.flatMap((f) => {
		const days = examDays(f.examDate, now);
		return days !== undefined && f.examDate ? [{ slug: f.slug, title: shownCourseName(f), examDate: f.examDate, days }] : [];
	}).sort((a, b) => a.days - b.days);
	const examBy = new Map(exams.map((e) => [e.slug, e.days]));
	const nameOf = new Map(folders.map((f) => [f.slug, shownCourseName(f)]));
	const taught = lessonAnswers();
	const defs = deepenedDefinitions();
	const docs = new Map(listDocs().map((d) => [d.id, d]));
	const general = generalFrequencies();
	const occurrencesOf = new Map(libraryConcepts().concepts.map((c) => [c.name, c.occurrences]));
	const isReference = (doc: string) => courseStep(docs.get(doc)?.title) === null;
	const keyToName = new Map<string, string>();
	for (const c of libraryConcepts().concepts) for (const k of c.keys) if (!keyToName.has(k)) keyToName.set(k, c.name);
	const item = (c: ConceptSummary): ReviewItem => {
		const cFolders = c.folders ?? [];
		// The partner: a link across courses first, then the strongest typed link. Only links worth a question:
		// Claude's, the other name, a contrast or use the text states, a name built on another. Not a
		// statistical "needs" ("How does maximum likelihood lead to gaussian noise?" asked it backwards).
		const trusted = (l: ConceptSummary["links"][number]) => l.source !== "text" || l.evidence !== "statistical";
		const partners = c.links.filter((l) => ((l.role && l.role !== "related") || l.source !== "text") && trusted(l));
		const cross = partners.find((l) => !(index.get(l.other)?.folders ?? []).some((f) => cFolders.includes(f)));
		const partner = cross ?? partners[0];
		const exam = Math.min(...cFolders.map((f) => examBy.get(f) ?? Infinity));
		const langOf = (doc: string): StudyLang => (docs.get(doc)?.lang === "sv" ? "sv" : "en");
		const spoken: { text: string; lang?: StudyLang }[] = [];
		const say = (text: string, lang?: StudyLang) => {
			const t = text.replace(/\s+/g, " ").trim();
			if (t && !spoken.some((x) => x.text === t)) spoken.push({ text: t, ...(lang ? { lang } : {}) });
		};
		const answers = answerSentences(occurrencesOf.get(c.name) ?? [], isReference);
		for (const x of answers) say(x.snippet, langOf(x.doc));
		for (const d of (defs.get(c.name) ?? []).slice(0, 1)) say(d.definition);
		if (taught[c.name] && !(defs.get(c.name)?.length)) say(taught[c.name]!); // what the lesson itself said // Claude's words: the player detects the language
		// How it meets its partner, when that is words from the text or from Claude; not the app's own account
		// of its statistics ("Your pages on X keep using Y ..."), which is no answer to listen to.
		if (partner?.how && (partner.source !== "text" || /^(Set against each other|The text uses one for the other)/.test(partner.how))) say(partner.how.replace(/^(Set against each other in the text|The text uses one for the other): /, "")); // its language: the player detects it
		const ideaNames: string[] = [];
		const idea = (n: string) => { if (n !== c.name && !ideaNames.includes(n)) ideaNames.push(n); };
		if (partner) idea(partner.other);
		for (const l of c.links) if (l.role === "same-as") idea(l.other);
		for (const p of spoken) if (p.lang) for (const sp of findConceptSpans(p.text, p.lang, keyToName)) idea(sp.name);
		for (const l of c.links) if (l.role && l.role !== "related") idea(l.other);
		const ideas = ideaNames.slice(0, 6).map((n) => ({ name: n, aliases: (index.get(n)?.aliases ?? []).slice(0, 6) }));
		const sameAs = partner?.role === "same-as";
		const prompt = sameAs
			? `Explain "${c.name}" in your own words, and give its ${nameLanguage(c.name, index, langOf, general) === "sv" ? "English" : "Swedish"} name.`
			: `Explain "${c.name}" in your own words.${partner ? ` ${ROLE_ASK[partner.role ?? "related"]!(c.name, partner.other)}` : ""}`;
		const nameLang = (n: string) => nameLanguage(n, index, langOf, general);
		const promptSpoken: { text: string; lang: StudyLang }[] = [];
		for (const t of prompt.split(/("[^"]+")/).filter((x) => x.trim())) {
			const part = /^"[^"]+"$/.test(t) ? { text: t.slice(1, -1), lang: nameLang(t.slice(1, -1)) } : { text: t.trim(), lang: "en" as StudyLang };
			// "?" or "." alone is no speech (the voice refused it): it ends the part before.
			const last = promptSpoken[promptSpoken.length - 1];
			if (last && /^[?.!,;:]+$/.test(part.text)) last.text += part.text;
			else promptSpoken.push(part);
		}
		return {
			name: c.name, state: c.state, ...(c.review ? { review: c.review } : {}), folders: cFolders.map((f) => nameOf.get(f) ?? f),
			prompt,
			promptSpoken,
			...(partner ? { partner: { other: partner.other, role: partner.role ?? "related", how: partner.how } } : {}),
			definitions: [...(defs.get(c.name) ?? []).map((d) => ({ definition: d.definition, docTitle: docs.get(d.doc)?.title ?? "" })), ...(taught[c.name] && !(defs.get(c.name)?.length) ? [{ definition: taught[c.name]!, docTitle: "" }] : [])],
			// The places shown under the answer: where the read sentences are first, then the rest.
			snippets: [...(c.docs ?? [])].sort((x, y) => Number(answers.some((a) => a.doc === y.doc && a.section === y.section)) - Number(answers.some((a) => a.doc === x.doc && a.section === x.section)) || Number(isReference(x.doc)) - Number(isReference(y.doc))).slice(0, 3),
			links: c.links.filter((l) => l.source !== "text" || l.role !== "related").slice(0, 6),
			...(Number.isFinite(exam) ? { examInDays: exam } : {}),
			spoken,
			ideas,
		};
	};
	// One document's ideas ("Review this document", after reading it): its own terms, strongest first.
	const docTerms = doc ? new Map(libraryConcepts().concepts.flatMap((c) => c.docs.filter((d) => d.doc === doc).map((d) => [c.name, d.score] as const))) : null;
	const inScope = (c: ConceptSummary) => (!folder || (c.folders ?? []).includes(folder)) && (!docTerms || docTerms.has(c.name));
	// Retention follows evidence (core/retention.ts): what is held, fading before it is needed, or fading and no longer relevant.
	const plan = retentionFor(index, now);
	const live = (r: { name: string }) => { const c = index.get(r.name); return c && inScope(c) ? c : undefined; };
	const withWhy = (r: { name: string; why: string; dueAt: string }) => { const c = live(r); return c ? { ...item(c), why: r.why, dueAt: r.dueAt } : undefined; };
	// A card with nothing behind it is never shown: no definition, no place in the material, nothing to listen to.
	const answered = <T extends Parameters<typeof hasAnswer>[0]>(x: T | undefined): x is T => !!x && hasAnswer(x);
	const due = plan.due.map(withWhy).filter(answered)
		// An exam within two weeks pulls its course's concepts forward; the risk x importance order stands otherwise.
		.sort((a, b) => (a.examInDays !== undefined && a.examInDays <= 14 ? a.examInDays : 99) - (b.examInDays !== undefined && b.examInDays <= 14 ? b.examInDays : 99));
	const coming = plan.upcoming.map(withWhy).filter(answered);
	const fading = plan.fading.map(withWhy).filter(answered);
	const later = plan.laterNames.filter((n) => { const c = live({ name: n }); return c && answered(item(c)); }).length + coming.length;
	const nextDue = plan.nextDue;
	const scoped = doc ? docs.get(doc) : undefined;
	return { due, later, ...(nextDue ? { nextDue } : {}), coming, fading, courses: folders.filter((f) => f.slug !== "mixed-review" && [...docs.values()].some((d) => d.folder === f.slug)).map((f) => ({ slug: f.slug, title: shownCourseName(f), planned: !!getPlan(f.slug) })), exams, ...(scoped ? { doc: { id: scoped.id, title: scoped.title, folder: scoped.folder, textPath: docTextPath(scoped.id) } } : {}), today: gradedToday(now) };
}
