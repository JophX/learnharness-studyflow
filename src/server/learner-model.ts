/**
 * One learner model, the read door and the write door for what is learnt outside the app (docs/design/one-learner-model.md 4.2;
 * grown from the old trust ladder's ladderRaw/ladderFor, now gone).
 * Everything the app knows about the learner, from every course, check, lesson, review, StudyFlow pass, note, remembered fact and the
 * knowledge graph, read fresh on every call and kept in its parts (core/learner-model.ts has the rules). Synchronous: StudyFlow's side
 * is the kept read (studyflowFactsKept); learnerModelFresh() refreshes it first for the callers that can wait (the course check).
 *
 *   learnerModel().unit(folder, id)   one course unit or concept, as everything the app holds connects to it
 *   .about(names, folder)             concepts or skill ids by name, from any course
 *   .course(slug)                     the course's check units
 *   .ladder(slug)                     the labelled list and block the course check and the course plan read
 *   .claimedNotShown(...)             the silent-probe queue, minus what another course or check already showed
 *
 * A thing reaches a unit when it IS that unit: its id or name, a plan skill and the skill-map ids it maps, a same-as concept link,
 * or the prober's stored judgement (store/model-links.ts). A concept the unit only uses reaches it in part (familiar at most), and so
 * does an idea a part-of link ties to a course unit (recordIdeaLinks: "Convert between robot and world coordinate systems" is part
 * of CG's "Construct translation, scaling and rotation matrices"). Evidence a course recorded under an older or loose name (a
 * lesson's concept "topics", a graph node of one of its chats or files) reaches the unit of that course the name means
 * (store/know-check.ts unitMeant): the whole unit when it is the unit's name, else in part; a graph node is only ever met.
 * Tests: tests/learner-model.test.ts (with the over- and under-claimer simulations); tests/learner-model-guard.test.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { BKT, traceSkill, type Evidence } from "../core/bkt.ts";
import { allSkills, type CoursePlan } from "../core/contracts/course-plan.ts";
import { shownCourseCode, shownCourseName } from "../core/course-name.ts";
import { ASK_FOR_LEARNER, bestShown, issuesFrom, judge, LADDER_NUMBER, LEVEL_FOR_LEARNER, metOf, outsideOf, plainWhy, saidOf, selfGradedOf, shownOf, viewState, type Knowledge, type MetPart, type OutsidePart, type SaidPart, type SelfGradedPart, type ShownPart } from "../core/learner-model.ts";
import type { ConceptSummary } from "../core/contracts/chat.ts";
import { rowBasis } from "../core/learner-basis.ts";
import { mentions } from "../core/note-rows.ts";
import { parseNotes } from "../core/memory.ts";
import { movedToday as movedFrom } from "../core/moved-today.ts";
import { observationLog, observe } from "../store/observe.ts";
import { phraseKey } from "../core/study-text.ts";
import { ladderBlock, type LadderItem, type LadderUnit } from "../core/trust-ladder.ts";
import type { CourseAssessment } from "../core/probe-select.ts";
import { addLink, conceptCatalog, conceptName, conceptResolver, storedLinks, type ConceptSession } from "../store/concepts.ts";
import { getFolder, getPlan, isCourseFolder, listFolders } from "../store/folders.ts";
import { graphStore } from "../store/graph.ts";
import { getDoc, listDocs } from "../store/library.ts";
import type { GraphNode } from "../core/contracts/graph.ts";
import { readFactBook } from "../store/learner-facts.ts";
import { readAssessment, skillStates, unitsFor, type SkillRecord } from "../store/learner.ts";
import { checkResult, courseUnits, knowCheckAnswered, unitMeant } from "../store/know-check.ts";
import { statMemo } from "../store/stat-memo.ts";
import { addModelLink, modelLinks } from "../store/model-links.ts";
import { memoryRecall, type Mem } from "../store/unit-memory.ts";
import { readSkillMap } from "./course-setup/skill-map.ts";
import { studyflowFacts, studyflowFactsKept } from "./course-facts.ts";
import { topicsPassed } from "../core/passport-facts.ts";

export type { Knowledge } from "../core/learner-model.ts";

const CONCEPTS = "@concept";
/** The knowledge graph's nodes as units: an answer can target one (folder "@graph", unit = the node id) like any unit. */
export const GRAPH = "@graph";
const implicit = (folder: string) => folder.startsWith("@");
const norm = (s: string): string => phraseKey(s, "en");
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** One thing the app holds: a recorded unit of any course or concept, a StudyFlow pass, a note, a fact, a graph node. */
interface Source {
	/** Stable across calls (what store/model-links.ts keeps). */
	key: string;
	name: string;
	/** Normalized ids and names it is known by. */
	keys: string[];
	/** The course folder (absent for concepts, notes, facts, the graph). */
	folder?: string;
	/** Where, in words: a course's name, "lessons and checks here", "StudyFlow", "their notes". */
	label: string;
	shown?: ShownPart;
	selfGraded?: SelfGradedPart;
	outside: OutsidePart[];
	said: SaidPart[];
	met: MetPart[];
	issues: Knowledge["issues"];
	/** A course unit's plan skill teaches these concepts (normalized): what it showed reaches each of them (the concept index's old U03 rule). */
	teaches?: string[];
	/** The courses it was recorded in (a lesson concept's chats and ledger rows, a graph node's chats and files), and the name it
	 *  goes by there: read against that course's current units by meaning (unitMeant). */
	courses?: string[];
	named?: string;
}

interface CourseInfo {
	slug: string; label: string; plan: CoursePlan | null; names: Map<string, string>;
	/** The skill map's units (empty: the course's units are concepts). */
	map: { id: string; name: string; description: string }[];
}

export interface ModelOptions { sessions?: readonly ConceptSession[]; now?: Date }

export interface LearnerModel {
	unit(folder: string, id: string, opts?: { name?: string }): Knowledge;
	about(names: readonly string[], folder?: string): Knowledge[];
	course(slug: string): Knowledge[];
	ladder(slug: string): ModelLadder;
	claimedNotShown(record: { folder?: string; concepts: readonly string[] }, max?: number, matters?: (concept: string) => boolean): string[];
	/** A unit's own record as the selector reads it: its judged rows only (claims, cards and passes never move p), p and mastery traced
	 *  from them alone (from the plain prior), its open issues and its memory card. */
	record(folder: string, id: string): OwnRecord | undefined;
	/** Every unit's own record in a folder, as record() reads it. */
	records(folder: string): Record<string, OwnRecord>;
	/** The concept units the app has anything on (after old word-merged rows are read under their own concept). */
	concepts(): string[];
	/** Every knowledge-graph node as a unit (step 9), by node id: met, said, or what a concept of the same name showed. */
	graph(): Map<string, Knowledge>;
	/** The course check's record (the assessment) and its result in words, read through the model. */
	check(slug: string): { assessment: CourseAssessment | null; result: ReturnType<typeof checkResult> };
}

export interface OwnRecord {
	evidence: Evidence[];
	mem?: Mem;
	lastAt: string;
	/** BKT p from judged rows only, from the plain prior: never a claim's prior (gap 5). */
	p: number;
	mastered: boolean;
	/** When it was mastered (the store's own date), only while judged rows still master it. */
	masteredAt?: string;
	issues: Knowledge["issues"];
}

export interface ModelLadder {
	/** Things from elsewhere, labelled 1 (solid), 2 (familiar), 3 (claim); `key` is what a `related` judgement stores. */
	items: (LadderItem & { key: string })[];
	units: LadderUnit[];
	/** This course's units as the model knows them. */
	knowledge: Knowledge[];
	block: string;
	/** The block's part from outside this course, without live percentages: what decides whether the course check gets it again. */
	outside: string;
}

function mindNotes(): { said: string; means?: string; concepts: string[]; at: string }[] {
	try {
		return fs.readFileSync(path.join(PATHS.data, "mind", "notes.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).flatMap((l) => {
			try {
				const r = JSON.parse(l) as { kind?: string; said?: string; means?: string; concepts?: string | string[]; at?: string };
				if (r.kind !== "known" || typeof r.said !== "string") return [];
				const concepts = (Array.isArray(r.concepts) ? r.concepts : String(r.concepts ?? "").split(",")).map((c) => c.trim()).filter(Boolean);
				return [{ said: r.said, ...(r.means ? { means: r.means } : {}), concepts, at: r.at ?? "" }];
			} catch { return []; }
		});
	} catch { return []; }
}

/** The memory card's lines (learner/profile.md), read without seeding it. */
function cardLines(root: string = PATHS.data): string[] {
	try { return parseNotes(fs.readFileSync(path.join(root, "learner", "profile.md"), "utf8")); } catch { return []; }
}

/** The stored concept links the model reads: a confirmed same-as (the same idea: reaches in full); part-of and a suggested same-as
 *  (either way: in part, familiar at most). */
function linkIndex(): { same: Map<string, string[]>; part: Map<string, string[]>; guess: Map<string, string[]> } {
	const same = new Map<string, string[]>();
	const part = new Map<string, string[]>();
	const guess = new Map<string, string[]>();
	const add = (m: Map<string, string[]>, a: string, b: string) => m.set(norm(a), [...(m.get(norm(a)) ?? []), norm(b)]);
	try {
		for (const l of storedLinks()) {
			if (l.removed) continue;
			// A suggested same-as (a model's guess across courses, not yet confirmed) is never proof: it reaches in part, like part-of.
			if (l.type === "same-as" && l.evidence !== "suggested") { add(same, l.a, l.b); add(same, l.b, l.a); }
			else if (l.type === "same-as") { add(guess, l.a, l.b); add(guess, l.b, l.a); }
			else if (l.type === "part-of") { add(part, l.a, l.b); add(part, l.b, l.a); }
		}
	} catch { /* no links */ }
	return { same, part, guess };
}

/** The folder a chat was filed in (the chat file's own field, parsed once per change of the file). */
function chatFolder(id: string): string | undefined {
	if (!/^[\w-]+$/.test(id)) return undefined;
	const file = path.join(PATHS.chats, `${id}.json`);
	return statMemo(file, () => {
		try { const f = (JSON.parse(fs.readFileSync(file, "utf8")) as { folder?: unknown }).folder; return typeof f === "string" ? f : undefined; } catch { return undefined; }
	}, `learner-model:chat-folder:${id}`);
}

/** The parts of one recorded unit's evidence. */
function partsOf(rec: SkillRecord, label: string, now: Date, folder?: string): Pick<Source, "shown" | "selfGraded" | "outside" | "said" | "met" | "issues"> {
	const ev: Evidence[] = rec.evidence;
	const shown = shownOf(ev, memoryRecall(rec, now), label, folder);
	const sg = selfGradedOf(ev);
	return { ...(shown ? { shown } : {}), ...(sg ? { selfGraded: sg } : {}), outside: outsideOf(ev, label), said: saidOf(ev, label), met: metOf(ev, `a lesson or check in ${label}`), issues: issuesFrom(ev, label) };
}

/** Builds the model over a fresh read of the stores. Cheap enough per call; nothing is cached across calls. */
export function learnerModel(opts: ModelOptions = {}): LearnerModel {
	const now = opts.now ?? new Date();
	const sessions = opts.sessions ?? [];
	const courses = new Map<string, CourseInfo>();
	for (const f of listFolders()) {
		if (!isCourseFolder(f)) continue;
		const plan = getPlan(f.slug);
		const map = (readSkillMap(f.slug)?.skills ?? []).map((s) => ({ id: s.id, name: s.name, description: s.description ?? "" }));
		const names = new Map<string, string>([...map.map((s) => [s.id, s.name] as const), ...(plan ? allSkills(plan).map((s) => [s.id, s.statement] as const) : [])]);
		const code = shownCourseCode(f);
		courses.set(f.slug, { slug: f.slug, label: `${shownCourseName(f)}${code ? ` (${code})` : ""}`, plan, names, map });
	}
	const labelOf = (folder: string) => (folder === CONCEPTS ? "lessons and checks here" : folder === GRAPH ? "their knowledge graph" : courses.get(folder)?.label ?? getFolder(folder)?.title ?? folder);
	const { same, part: partOf, guess } = linkIndex();
	const expand = (keys: readonly string[]) => { const out = new Set<string>(); for (const k of keys) { const n = norm(k); if (!n) continue; out.add(n); for (const s of same.get(n) ?? []) out.add(s); } return [...out]; };
	/** The ideas a part-of link ties to these keys (and their same-as twins): what those showed reaches in part. */
	// Part-of links are read for course units (recordIdeaLinks writes them there); a suggested same-as for every unit.
	const linkedParts = (keys: Iterable<string>, course: boolean) => { const out = new Set<string>(); for (const k of keys) for (const p of [...(course ? partOf.get(k) ?? [] : []), ...(guess.get(k) ?? [])]) for (const x of expand([p])) out.add(x); return out; };
	const isCourse = (slug: string | undefined): slug is string => Boolean(slug && courses.has(slug));
	const folderOfChat = (id: string) => sessions.find((x) => x.id === id)?.folder ?? chatFolder(id);
	// The course each lesson concept was recorded in: its ledger rows' course, and the chats its rows came from.
	const conceptCourses = new Map<string, Set<string>>();
	const addCourse = (id: string, slug: string | undefined) => { if (isCourse(slug)) conceptCourses.set(id, (conceptCourses.get(id) ?? new Set<string>()).add(slug)); };
	for (const l of observationLog()) for (const t of l.targets ?? []) if (t.folder === CONCEPTS) addCourse(t.unit, l.folder ?? (l.ref?.startsWith("chat_") ? folderOfChat(l.ref) : undefined));

	// Claims an old mind_note wrote for concepts the learner never mentioned (before 12 Nov; gap 3): read as nothing.
	const notes = mindNotes();
	// The note and its claims were written in the same tool call, a few milliseconds apart.
	const noteTimes = notes.map((n) => ({ ms: Date.parse(n.at), said: n.said })).filter((n) => Number.isFinite(n.ms));
	const artefact = (e: Evidence) => {
		if (e.basis || e.source !== "self-report" || !e.item.startsWith(`claim:${CONCEPTS}:`)) return false;
		const ms = Date.parse(e.at);
		const note = noteTimes.find((n) => Math.abs(n.ms - ms) <= 2000);
		return note !== undefined && !mentions(note.said, e.item.slice(`claim:${CONCEPTS}:`.length));
	};

	// ─── Every source, once per model ───
	const sources: Source[] = [];
	const byKey = new Map<string, Source>();
	const push = (s: Source) => { sources.push(s); byKey.set(s.key, s); };
	const recordFolders = [...courses.keys(), CONCEPTS, GRAPH];
	// Rows the old resolver merged onto another concept by shared words alone (gap 12, live 12 Nov: "scaling matrix" onto "matrix",
	// CG's "materials" onto MATRIS's "material (matris)"): a claim or an old note verdict names its concept in its item, so it is read
	// under the concept the resolver gives that name today. Read-time only; the ledger and skills.json stay as they are.
	const resolveNow = (() => { try { return conceptResolver(); } catch { return conceptName; } })();
	const namedIn = (e: Evidence): string | undefined => e.item.startsWith(`claim:${CONCEPTS}:`) ? e.item.slice(`claim:${CONCEPTS}:`.length) : /^held:(.+):\d{4}-\d\d-\d\dT[\d:.]+Z$/.exec(e.item)?.[1];
	const splitOf = (id: string) => /^(.*) \(([a-z0-9-]+)\)$/.exec(id)?.[2];
	const homeOf = (id: string, e: Evidence): string => {
		const named = namedIn(e);
		if (!named) return id;
		const now = resolveNow(named);
		if (now === id) return id;
		const slug = splitOf(id);
		if (slug) { try { if (conceptResolver(slug)(named) === id) return id; } catch { /* no such course */ } }
		return now;
	};
	for (const folder of recordFolders) {
		const info = courses.get(folder);
		const states = skillStates(folder);
		const rehomed = new Map<string, SkillRecord>();
		if (folder === CONCEPTS) {
			for (const [id, rec] of Object.entries(states)) for (const e of rec.evidence) {
				const home = homeOf(id, e);
				if (home === id) continue;
				const into = rehomed.get(home) ?? { ...(states[home] ?? { ...rec, mem: undefined }), evidence: [...(states[home]?.evidence ?? [])] };
				into.evidence.push(e);
				rehomed.set(home, into);
				const from = rehomed.get(id) ?? { ...rec, evidence: [...rec.evidence] };
				from.evidence = from.evidence.filter((x) => x !== e);
				rehomed.set(id, from);
			}
		}
		const recs = { ...states, ...Object.fromEntries(rehomed) };
		for (const [id, rec] of Object.entries(recs)) {
			if (!rec.evidence.length && !rec.mem) continue;
			const name = info?.names.get(id) ?? id;
			const sk = info?.plan ? allSkills(info.plan).find((s) => s.id === id) : undefined;
			const clean = rec.evidence.some(artefact) ? { ...rec, evidence: rec.evidence.filter((e) => !artefact(e)) } : rec;
			const teaches = (sk?.concepts ?? []).map((c) => norm(conceptName(c))).filter(Boolean);
			if (folder === CONCEPTS) for (const e of clean.evidence) if (e.ref?.startsWith("chat_")) addCourse(id, folderOfChat(e.ref));
			const recorded = folder === CONCEPTS ? [...(conceptCourses.get(id) ?? [])] : [];
			push({ key: `unit:${folder}:${id}`, name, keys: expand([id, name, ...(sk?.map ?? [])]), ...(!implicit(folder) ? { folder } : {}), label: labelOf(folder), ...partsOf(clean, labelOf(folder), now, implicit(folder) ? undefined : folder), ...(teaches.length ? { teaches } : {}), ...(recorded.length ? { courses: recorded, named: id } : {}) });
		}
	}
	// A course StudyFlow shows passed in full, or whose exam it shows passed: every topic of it (its units: the skill map's, else the
	// concepts filed under it) is shown outside the app, familiar. Read here, so it holds for every passed course with nothing written,
	// and for topics the course gains later. A passed assignment alone covers what it exercised: the material step judges that.
	const topicPass = new Map<string, OutsidePart>();
	for (const [slug, info] of courses) {
		const kept = studyflowFactsKept(slug)?.value;
		const r = kept?.reading;
		if (!r || !(kept!.link === "linked" || kept!.link === "created-here") || !r.passed.length) continue;
		const what = `passed ${clip(r.passed.join("; "), 200)}${r.unpassed.length ? `; not passed: ${clip(r.unpassed.join("; "), 120)}` : ""}`;
		push({ key: `studyflow:${slug}`, name: `${info.label}: ${what}`, keys: [], folder: slug, label: `StudyFlow, ${info.label}`, outside: [{ what, from: `StudyFlow pass in ${info.label} (a bare pass shows the topics are familiar, not well known)`, passed: true }], said: [], met: [], issues: [] });
		const all = topicsPassed(r);
		if (all) topicPass.set(slug, { what: `passed ${clip(all.what, 120)}`, from: `StudyFlow: passed ${all.how === "course" ? "the course" : clip(all.what, 80)} in ${info.label} (a bare pass shows the topics are familiar, not well known)`, passed: true });
	}
	let passedConcepts: Map<string, OutsidePart[]> | null = null;
	/** The passes that cover a concept unit: a passed course whose units are its concepts. */
	const conceptPasses = (id: string): OutsidePart[] => {
		if (!passedConcepts) {
			passedConcepts = new Map();
			for (const [slug, o] of topicPass) {
				let cu: ReturnType<typeof courseUnits>;
				try { cu = courseUnits(slug, sessions); } catch { continue; }
				if (cu.folder !== CONCEPTS) continue;
				for (const u of cu.units) passedConcepts.set(u.id, [...(passedConcepts.get(u.id) ?? []), o]);
			}
		}
		return passedConcepts.get(id) ?? [];
	};
	for (const f of readFactBook().facts) {
		if (f.kind && !["knows-well", "built", "struggles"].includes(f.kind)) continue;
		// A remembered fact is their words, or a chat in which the work showed it: neither was judged here, so it is said (a claim).
		const where = f.folder ? labelOf(f.folder) : "a chat";
		const from = f.basis === "shown" ? `seen in a chat (${where}), not judged` : `they said (${where})`;
		push({ key: `fact:${f.id}`, name: clip(f.text, 200), keys: [], ...(f.folder ? { folder: f.folder } : {}), label: where, outside: [], said: [{ level: f.kind === "struggles" ? 0.3 : 0.7, words: clip(f.text, 160), at: f.at, from }], met: [], issues: [] });
	}
	// The memory card (learner/profile.md): their words, kept by them and the tutor. Said, never judged (open item of the design).
	for (const line of cardLines()) push({ key: `card:${norm(line).slice(0, 120)}`, name: clip(line, 200), keys: [], label: "their memory card", outside: [], said: [{ level: 0.7, words: clip(line, 160), from: "they said (memory card)" }], met: [], issues: [] });
	for (const n of notes) {
		const named = n.concepts.filter((c) => mentions(n.said, c));
		push({ key: `note:${n.at}`, name: `"${clip(n.said, 160)}"${n.means ? ` (${clip(n.means, 80)})` : ""}`, keys: expand(named), label: "their notes", outside: [], said: [{ level: 0.7, words: clip(n.said, 160), at: n.at, from: "they said (notes)" }], met: [], issues: [] });
	}
	// The knowledge graph (step 9): each node is a unit. It is met where the tutor said it (a session's extraction reads only the
	// tutor's prose, core/coverage.ts) and said where the learner did (their own notes, imported: a "src_" source). It never becomes
	// familiar on its own; it connects to concepts by its name and short aliases, the same key match as everything else.
	const nodeInfo = new Map<string, { name: string; keys: string[] }>();
	try {
		// A material source ("mat_…") was imported from `<folder>/<title> (<doc id>)` (material/graph-stage.ts): the doc's course.
		let sourceFolder: Map<string, string | undefined> | undefined;
		const folderOfSource = (id: string) => (sourceFolder ??= (() => {
			try {
				const docFolder = new Map(listDocs().map((d) => [d.id, d.folder] as const));
				return new Map(graphStore.readSources().map((s) => { const doc = /\(([^()]+)\)\s*$/.exec(s.filePath)?.[1]; return [s.id, (doc ? docFolder.get(doc) : undefined) ?? s.filePath.split("/")[0]] as const; }));
			} catch { return new Map<string, string | undefined>(); }
		})()).get(id);
		for (const n of graphStore.readNodes()) {
			const keys = expand([n.name, ...n.aliases.filter((a) => a.split(/\s+/).length <= 5)]);
			nodeInfo.set(n.id, { name: n.name, keys });
			const fromNotes = n.provenance.some((p) => p.chatId.startsWith("src_"));
			// "mat_" sources are COURSE material imported by the material pipeline: met in material, never said by the learner.
			const fromMaterial = n.provenance.some((p) => p.chatId.startsWith("mat_"));
			const inSession = n.provenance.some((p) => !p.chatId.startsWith("src_") && !p.chatId.startsWith("mat_"));
			// The courses whose chats or files it came from: it is read against their units by its name (met there, never more).
			const sessionCourses = [...new Set(n.provenance.filter((p) => !p.chatId.startsWith("src_") && !p.chatId.startsWith("mat_")).map((p) => folderOfChat(p.chatId)).filter(isCourse))];
			const fileCourses = [...new Set(n.provenance.filter((p) => p.chatId.startsWith("mat_")).map((p) => folderOfSource(p.chatId)).filter(isCourse))];
			const recorded = [...new Set([...sessionCourses, ...fileCourses])];
			const inWhat = (slugs: readonly string[]) => (slugs.length ? ` in ${slugs.map(labelOf).join(", ")}` : "");
			const named = clip(n.name, 80);
			push({
				key: `graph:${n.id}`, name: `${n.name}: ${clip(n.statement, 140)}`, keys, label: "their knowledge graph", outside: [],
				said: fromNotes ? [{ level: 0.5, words: clip(n.statement, 160), at: n.createdAt, from: "their own notes (imported into the graph)" }] : [],
				met: inSession || (!fromNotes && !fromMaterial) ? [{ where: `a session${inWhat(sessionCourses)}: the tutor said "${named}" (their knowledge graph)` }] : fromMaterial ? [{ where: `course material${inWhat(fileCourses)}: "${named}" (read, not yet shown by you)` }] : [], issues: [],
				...(recorded.length ? { courses: recorded, named: n.name } : {}),
			});
		}
	} catch { /* empty, or newer than this build */ }
	const links = modelLinks();

	// Evidence a course recorded under an older or loose name, read against the course's current units by meaning (unitMeant): per
	// course, each source that means a unit, and whether it is the whole unit (its own name) or a part. Only names nothing else connects.
	const meantMemo = new Map<string, Map<string, { unit: string; whole: boolean }>>();
	function meantIn(slug: string): Map<string, { unit: string; whole: boolean }> {
		const hit = meantMemo.get(slug);
		if (hit) return hit;
		const out = new Map<string, { unit: string; whole: boolean }>();
		const info = courses.get(slug);
		if (info?.map.length) {
			const keysHere = new Set(info.map.flatMap((u) => expand([u.id, u.name, ...unitsFor(slug, u.id, info.plan)])));
			for (const s of sources) {
				if (!s.named || !s.courses?.includes(slug) || s.keys.some((k) => keysHere.has(k))) continue;
				const m = unitMeant(info.map, s.named);
				if (m) out.set(s.key, { unit: m.id, whole: m.whole });
			}
		}
		meantMemo.set(slug, out);
		return out;
	}

	// ─── One unit, as everything connects to it ───
	const memo = new Map<string, Knowledge>();
	function unit(folder: string, id: string, o: { name?: string } = {}): Knowledge {
		const memoKey = `${folder}|${id}`;
		const hit = memo.get(memoKey);
		if (hit) return hit;
		const info = courses.get(folder);
		const plan = info?.plan ?? null;
		const skills = plan ? allSkills(plan) : [];
		const node = folder === GRAPH ? nodeInfo.get(id) : undefined;
		const name = o.name ?? info?.names.get(id) ?? node?.name ?? id;
		// The same unit under its other ids: a plan skill and the map ids it refines, a map id and the plan skills that map it.
		const ownIds = new Set<string>([id]);
		if (!implicit(folder)) {
			for (const u of unitsFor(folder, id, plan)) ownIds.add(u);
			for (const s of skills) if (s.id === id) for (const m of s.map ?? []) ownIds.add(m);
		}
		const concepts = implicit(folder) ? [] : skills.filter((s) => ownIds.has(s.id)).flatMap((s) => s.concepts ?? []).map(conceptName);
		const mine = new Set([...expand([id, name, ...ownIds]), ...(node?.keys ?? [])]);
		const partialKeys = new Set(expand(concepts));
		// A course unit's part-of links (recordIdeaLinks): the idea it is part of, and the parts it holds, reach it in part.
		const linkedKeys = linkedParts(mine, !implicit(folder));
		const meant = !implicit(folder) && info ? meantIn(folder) : undefined;
		const linked = new Set(links.filter((l) => l.unit.folder === folder && ownIds.has(l.unit.id)).map((l) => l.source));
		const full: Source[] = [];
		const part: { s: Source; via?: string }[] = [];
		for (const s of sources) {
			const isOwn = (s.key.startsWith(`unit:${folder}:`) && ownIds.has(s.key.slice(`unit:${folder}:`.length))) || (folder === GRAPH && s.key === `graph:${id}`);
			// A concept is reached by every course skill that teaches it: what the skill showed, the concept showed.
			const taught = folder === CONCEPTS && (s.teaches ?? []).some((k) => mine.has(k));
			const m = meant?.get(s.key);
			const means = m && ownIds.has(m.unit) ? m : undefined;
			if (isOwn || linked.has(s.key) || taught || s.keys.some((k) => mine.has(k)) || means?.whole) full.push(s);
			else if (s.keys.some((k) => partialKeys.has(k))) part.push({ s });
			else if (means || s.keys.some((k) => linkedKeys.has(k))) part.push({ s, via: clip(s.named ?? s.name, 80) });
		}
		const shownParts = [...full.flatMap((s) => (s.shown ? [s.shown] : [])), ...part.flatMap(({ s, via }) => (s.shown ? [{ ...s.shown, partial: true as const, ...(via ? { via } : {}) }] : []))];
		const shown = bestShown(shownParts);
		const sg = full.map((s) => s.selfGraded).filter((x): x is SelfGradedPart => !!x).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0];
		const base: Omit<Knowledge, "level" | "why" | "ask"> = {
			id, name, ...(!implicit(folder) ? { course: folder } : {}),
			...(shown ? { shown } : {}), ...(sg ? { selfGraded: sg } : {}),
			outside: [...full.flatMap((s) => s.outside), ...(folder === CONCEPTS ? conceptPasses(id) : !implicit(folder) && topicPass.has(folder) ? [topicPass.get(folder)!] : [])],
			said: full.flatMap((s) => s.said).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")),
			met: [...full, ...part.map((p) => p.s)].flatMap((s) => s.met),
			issues: full.flatMap((s) => s.issues),
		};
		const k: Knowledge = { ...base, ...judge(base) };
		memo.set(memoKey, k);
		return k;
	}

	function about(names: readonly string[], folder?: string): Knowledge[] {
		const plan = folder ? courses.get(folder)?.plan : null;
		const ids = new Set(plan ? allSkills(plan).map((s) => s.id) : []);
		const resolve = (() => { try { return conceptResolver(folder); } catch { return conceptName; } })();
		return [...new Set(names)].map((n) => (folder && ids.has(n) ? unit(folder, n) : unit(CONCEPTS, resolve(n), { name: conceptName(n) })));
	}

	function course(slug: string): Knowledge[] {
		const cu = courseUnits(slug, sessions);
		return cu.units.map((u) => unit(cu.folder === CONCEPTS ? CONCEPTS : slug, u.id, { name: u.name }));
	}

	function ladder(slug: string): ModelLadder {
		const cu = courseUnits(slug, sessions);
		const units: LadderUnit[] = cu.units.map((u) => ({ id: u.id, name: u.name }));
		const knowledge = course(slug);
		const unitFolder = cu.folder === CONCEPTS ? CONCEPTS : slug;
		// What reaches each unit, by source key: the code connection the check reads as a prior.
		const reach = new Map<string, Set<string>>();
		const unitKeys = new Map(cu.units.map((u) => [u.id, new Set(expand([u.id, u.name, ...(unitFolder === CONCEPTS ? [] : unitsFor(slug, u.id))]))]));
		// ...and what reaches a unit only in part: a part-of link, or an older name of this course that means one part of the unit.
		const reachPart = new Map<string, Set<string>>();
		const unitParts = new Map([...unitKeys].map(([uid, ks]) => [uid, linkedParts(ks, unitFolder !== CONCEPTS)] as const));
		const meant = unitFolder === CONCEPTS ? new Map<string, { unit: string; whole: boolean }>() : meantIn(slug);
		const linkOf = new Map<string, string[]>();
		for (const l of links) if (l.unit.folder === unitFolder && unitKeys.has(l.unit.id)) linkOf.set(l.source, [...(linkOf.get(l.source) ?? []), l.unit.id]);
		for (const s of sources) {
			const ids = new Set<string>(linkOf.get(s.key) ?? []);
			for (const [uid, ks] of unitKeys) if (s.keys.some((k) => ks.has(k))) ids.add(uid);
			const m = meant.get(s.key);
			if (m?.whole) ids.add(m.unit);
			const inPart = new Set<string>();
			if (m && !m.whole && !ids.has(m.unit)) inPart.add(m.unit);
			for (const [uid, ks] of unitParts) if (!ids.has(uid) && s.keys.some((k) => ks.has(k))) inPart.add(uid);
			if (ids.size) reach.set(s.key, ids);
			if (inPart.size) reachPart.set(s.key, inPart);
		}
		const count: Record<number, number> = { 1: 0, 2: 0, 3: 0 };
		const ranked: { level: 1 | 2 | 3; s: Source; why: string; weight?: number }[] = [];
		const met: Source[] = [];
		for (const s of sources) {
			// This course's own records are the check's own state (it reads them itself): not a prior from elsewhere.
			// This course's StudyFlow side reaches the check through the course facts, as before.
			if (s.folder === slug && (s.key.startsWith("unit:") || s.key.startsWith("studyflow:"))) continue;
			if (s.key.startsWith(`unit:${CONCEPTS}:`) && cu.folder === CONCEPTS && unitKeys.has(s.key.slice(`unit:${CONCEPTS}:`.length))) continue;
			const j = judge({ id: s.key, name: s.name, ...(s.shown ? { shown: s.shown } : {}), ...(s.selfGraded ? { selfGraded: s.selfGraded } : {}), outside: s.outside, said: s.said, met: s.met, issues: s.issues });
			if (j.level === "unknown") { if (s.met.length) met.push(s); continue; }
			ranked.push({ level: LADDER_NUMBER[j.level], s, why: j.why, ...(s.outside[0]?.weight !== undefined ? { weight: s.outside[0].weight } : {}) });
		}
		ranked.sort((a, b) => a.level - b.level || a.s.name.localeCompare(b.s.name));
		const items = ranked.map(({ level, s, why, weight }) => ({
			id: `L${level}-${++count[level]!}`, key: s.key, level, text: s.name, from: `${s.label}: ${why}`,
			keys: [s.name], ...(s.folder && s.folder !== slug ? { course: s.label } : {}), unitIds: [...(reach.get(s.key) ?? [])], ...(reachPart.has(s.key) ? { inPart: [...reachPart.get(s.key)!] } : {}), ...(weight !== undefined ? { weight } : {}),
		}));
		const nameOf = new Map(units.map((u) => [u.id, u.name]));
		const lines = knowledge.map((k) => `- ${nameOf.get(k.id) ?? k.name}: ${k.level.toUpperCase()}, ${k.why} (ask: ${k.ask})`);
		// What came up and means one of this course's units first, with the unit it means.
		const reachesHere = (s: Source) => [...(reach.get(s.key) ?? []), ...(reachPart.get(s.key) ?? [])];
		met.sort((a, b) => Number(reachesHere(b).length > 0) - Number(reachesHere(a).length > 0));
		const metLines = met.slice(0, 20).map((s) => { const r = reachesHere(s); return `- ${clip(s.name, 160)}${r.length ? ` => this course: ${r.map((u) => nameOf.get(u) ?? u).join("; ")}` : ""}`; });
		const elsewhere = ladderBlock(items, units);
		const block = [
			elsewhere,
			...(lines.length ? ["### This course's units as the app knows them (level from judged answers only; a claim never makes a unit solid)", ...lines] : []),
			...(metLines.length ? ["### Met before, never judged (no prior: it only came up)", ...metLines, ...(met.length > 20 ? [`- and ${met.length - 20} more`] : [])] : []),
		].filter(Boolean).join("\n");
		// What decides a resend to the course check: the part from outside this course (its own lines move with every answer the
		// check records and reach it as `known`), without the live percentages, which decay by the minute.
		const outside = [elsewhere, ...metLines].join("\n").replace(/,? \d+% so far/g, "");
		return { items, units, knowledge, block, outside };
	}

	/**
	 * The silent-probe queue (trust, but probe; 7 Nov): what they said and nothing anywhere showed, among the session's concepts that
	 * matter and the plan skills that use them with their prerequisites. Strongest claim first. Never a unit shown in another course.
	 */
	function claimedNotShown(record: { folder?: string; concepts: readonly string[] }, max = 3, matters: (concept: string) => boolean = () => true): string[] {
		const out: { name: string; rank: number }[] = [];
		const seen = new Set<string>();
		const add = (k: Knowledge, name: string) => {
			const key = `${k.course ?? CONCEPTS}|${k.id}`;
			if (k.level !== "claim" || seen.has(key)) return;
			seen.add(key);
			out.push({ name, rank: k.said[0]?.level ?? 0 });
		};
		const resolve = (() => { try { return conceptResolver(record.folder); } catch { return conceptName; } })();
		for (const n of record.concepts) { const u = conceptName(n); if (matters(u)) add(unit(CONCEPTS, resolve(u), { name: u }), u); }
		const plan = record.folder ? courses.get(record.folder)?.plan : null;
		if (record.folder && plan) {
			const skills = allSkills(plan);
			const names = new Set(record.concepts.map(conceptName));
			const wanted = new Map<string, string>();
			for (const s of skills.filter((x) => (x.concepts ?? []).some((c) => names.has(conceptName(c))))) {
				wanted.set(s.id, s.statement);
				for (const m of s.map ?? []) wanted.set(m, m.replace(/[-_]+/g, " "));
				for (const r of s.requires ?? []) { const q = skills.find((x) => x.id === r); wanted.set(r, q?.statement ?? r); for (const m of q?.map ?? []) wanted.set(m, m.replace(/[-_]+/g, " ")); }
			}
			for (const [id, nm] of wanted) add(unit(record.folder, id), nm);
		}
		return out.sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name)).slice(0, max).map((x) => x.name);
	}

	const raw = new Map<string, Record<string, SkillRecord>>();
	const ownOf = (rec: SkillRecord, folder: string): OwnRecord => {
		const evidence = rec.evidence.filter((e) => rowBasis(e) === "shown");
		const t = traceSkill(BKT.prior, evidence);
		const mastered = t.state === "mastered";
		return { evidence, ...(rec.mem ? { mem: rec.mem } : {}), lastAt: evidence[evidence.length - 1]?.at ?? rec.lastAt, p: t.p, mastered, ...(mastered && rec.masteredAt ? { masteredAt: rec.masteredAt } : {}), issues: issuesFrom(rec.evidence, labelOf(folder)) };
	};
	function records(folder: string): Record<string, OwnRecord> {
		if (!raw.has(folder)) raw.set(folder, skillStates(folder));
		return Object.fromEntries(Object.entries(raw.get(folder)!).map(([id, rec]) => [id, ownOf(rec, folder)]));
	}
	function record(folder: string, id: string): OwnRecord | undefined {
		if (!raw.has(folder)) raw.set(folder, skillStates(folder));
		const rec = raw.get(folder)![id];
		return rec ? ownOf(rec, folder) : undefined;
	}

	const check = (slug: string) => checkOf(slug, sessions);

	const graph = () => new Map([...nodeInfo.keys()].map((id) => [id, unit(GRAPH, id)] as const));

	const concepts = () => sources.filter((s) => s.key.startsWith(`unit:${CONCEPTS}:`)).map((s) => s.key.slice(`unit:${CONCEPTS}:`.length));

	return { unit, about, course, ladder, claimedNotShown, record, records, concepts, graph, check };
}

/** The model after StudyFlow's side is read fresh (each linked course's facts): for the callers that can wait, the course check and plan. */
export async function learnerModelFresh(opts: ModelOptions = {}): Promise<LearnerModel> {
	await Promise.all(listFolders().filter(isCourseFolder).map((f) => studyflowFacts(f.slug).catch(() => undefined)));
	return learnerModel(opts);
}

/** The prober's accepted `related` judgements, stored once as links every course and lesson reads. Returns how many were new. */
export function keepRelated(slug: string, items: readonly { id: string; key?: string; text: string }[], accepted: readonly { unit: string; item: string }[], sessions: readonly ConceptSession[] = []): number {
	const cu = courseUnits(slug, sessions);
	const folder = cu.folder === CONCEPTS ? CONCEPTS : slug;
	let n = 0;
	for (const r of accepted) {
		const it = items.find((x) => x.id.toLowerCase() === r.item.trim().toLowerCase());
		if (!it?.key || !cu.units.some((u) => u.id === r.unit)) continue;
		if (addModelLink({ unit: { folder, id: r.unit }, source: it.key, text: it.text })) n++;
	}
	return n;
}

/** What the course check and the course plan read: the labelled list and block, fresh. */
export async function modelLadderFor(slug: string, sessions: readonly ConceptSession[] = []): Promise<ModelLadder> {
	return (await learnerModelFresh({ sessions })).ladder(slug);
}

export const modelLadderText = (slug: string): Promise<string> => modelLadderFor(slug).then((l) => l.block);

/** On globalThis, shared by the prewarm bundle and every route bundle: one model view per catalog build. */
const indexMemo = ((globalThis as { __lhKnownIndex?: { base: object | null; at: number; value: Map<string, ConceptSummary> | null } }).__lhKnownIndex ??= { base: null, at: 0, value: null });

/**
 * The concept index as every reader sees it (Study next, practice, the map, the Concepts page, the context pack, the companion, the
 * course designer, retention): the catalog of where each idea lives (store/concepts.ts: lessons, sessions, documents, notes, links,
 * review card), with what the model knows of it. `state` is viewState() of the model's Knowledge and `known` its level and why; the
 * catalog's own word only says whether anything started. The same Map comes back until the catalog changes or 30 s pass, so callers
 * may key caches on it; callers must not mutate it.
 */
export function conceptIndex(sessions: readonly ConceptSession[] = []): Map<string, ConceptSummary> {
	const base = conceptCatalog(sessions);
	const at = Date.now();
	if (process.env.NODE_ENV !== "test" && indexMemo.base === base && indexMemo.value && at - indexMemo.at < 30_000) return indexMemo.value;
	const model = learnerModel({ sessions });
	const out = new Map<string, ConceptSummary>();
	for (const [name, c] of base) {
		const k = model.unit(CONCEPTS, name, { name });
		out.set(name, { ...c, state: viewState(k, c.state === "planned" ? "planned" : "learning"), known: { level: k.level, why: k.why, ask: k.ask } });
	}
	indexMemo.base = base; indexMemo.at = at; indexMemo.value = out;
	return out;
}

/** The course check's record (the assessment: marks, credits, goal, history) and its result in words. */
export function checkOf(slug: string, sessions: readonly ConceptSession[] = []): { assessment: CourseAssessment | null; result: ReturnType<typeof checkResult> } {
	// The result is worked out only when asked for (the goal alone needs none of it).
	return { assessment: readAssessment(slug), get result() { return checkResult(slug, sessions); } };
}

/** What the course page says the app knows of a course: shown (a check answered, or judged answers here or in another course reach its
 *  units), claimed (only their word, or a pass outside the app), or unknown. A check file holding only a goal is not knowledge. */
export function courseKnowledge(slug: string, sessions: readonly ConceptSession[] = []): "unknown" | "claimed" | "shown" {
	if (knowCheckAnswered(slug, sessions)) return "shown";
	const units = learnerModel({ sessions }).course(slug);
	if (units.some((k) => k.shown && k.shown.answers > 0)) return "shown";
	return units.some((k) => k.said.length > 0 || k.outside.length > 0 || k.level !== "unknown") ? "claimed" : "unknown";
}

/** What the app remembers of the learner in their words: every mind note, every remembered fact, the memory card. Read only. */
export interface Remembered {
	notes: { kind: string; said: string; means?: string; concepts: string[]; topic?: string; at?: string }[];
	facts: ReturnType<typeof readFactBook>["facts"];
	card: string[];
}
export function remembered(root: string = PATHS.data): Remembered {
	let notes: Remembered["notes"] = [];
	try {
		notes = fs.readFileSync(path.join(root, "mind", "notes.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).flatMap((l) => {
			try {
				const r = JSON.parse(l) as { kind?: unknown; said?: unknown; means?: unknown; concepts?: unknown; topic?: unknown; at?: unknown };
				if (typeof r.kind !== "string" || typeof r.said !== "string") return [];
				const concepts = (Array.isArray(r.concepts) ? r.concepts.map(String) : String(r.concepts ?? "").split(",")).map((c) => c.trim()).filter(Boolean);
				return [{ kind: r.kind, said: r.said, ...(typeof r.means === "string" ? { means: r.means } : {}), concepts, ...(typeof r.topic === "string" ? { topic: r.topic } : {}), ...(typeof r.at === "string" ? { at: r.at } : {}) }];
			} catch { return []; }
		});
	} catch { /* no notes yet */ }
	let facts: Remembered["facts"] = [];
	if (root === PATHS.data) facts = readFactBook().facts;
	else try { facts = (JSON.parse(fs.readFileSync(path.join(root, "learner", "facts.json"), "utf8")) as { facts?: Remembered["facts"] }).facts ?? []; } catch { /* none there */ }
	return { notes, facts, card: cardLines(root) };
}

/** What moved today (Today's line): ideas judged or reviewed today, and those a right unhelped answer strengthened. A claim, a pass
 *  in StudyFlow or an idea that only came up is not "checked". */
export function movedToday(now: Date = new Date()): { checked: number; strengthened: number } {
	const lines = observationLog().filter((l) => { const b = rowBasis(l); return b === "shown" || b === "self-graded"; });
	const shown = movedFrom(lines.filter((l) => rowBasis(l) === "shown"), now);
	return { checked: movedFrom(lines, now).checked, strengthened: shown.strengthened };
}

// ─── The write door for what the material lifecycle learns (answers go through observe()) ───

/**
 * What the material lifecycle learnt about the learner from outside the app: a unit their own graded work exercises, a unit a
 * part they passed in StudyFlow exercises, or every unit of a course StudyFlow says they passed. Written ONLY through
 * recordShownOutside, as ledger rows (observe(), sources "material" and "studyflow", basis "outside" by the one table in
 * core/learner-basis.ts): no p moves; learnerModel() (server/learner-model.ts) reads them as shown outside the app, familiar.
 * The learner model's write door for what was shown outside the app (12 Nov, migration step 8): the material lifecycle's only
 * writer of learner knowledge, beside observe() for answers.
 */
export interface ShownOutside {
	/** The course folder the unit belongs to, and the unit (a skill-map id, or a concept unit when the course has no map). */
	folder: string;
	unit: string;
	kind: "graded-work" | "passed-part" | "passed-course";
	/** graded-work: the document id; passed-part: the StudyFlow part's name; passed-course: unused. */
	ref?: string;
	outcome: "passed" | "partly" | "failed" | "unknown";
}

const OUTSIDE_WEIGHT: Record<ShownOutside["outcome"], number> = { passed: 1, partly: 0.6, unknown: 0.6, failed: 1 };
const outsideItem = (r: ShownOutside) => ["outside", r.folder, r.kind, r.ref ?? "", r.unit].map((x, i) => (i ? encodeURIComponent(x) : x)).join(":");

/** Writes each row once: a row the ledger already holds unchanged (same item, verdict and weight) is not written again. Returns how many were written. */
export function recordShownOutside(rows: readonly ShownOutside[]): number {
	const latest = new Map<string, { correct: boolean; weight?: number }>();
	for (const l of observationLog()) if (l.item.startsWith("outside:")) latest.set(l.item, { correct: l.correct, weight: l.targets[0]?.weight });
	let written = 0;
	for (const r of rows) {
		const item = outsideItem(r);
		const correct = r.outcome !== "failed";
		const weight = OUTSIDE_WEIGHT[r.outcome];
		const was = latest.get(item);
		if (was && was.correct === correct && was.weight === weight) continue;
		observe({
			item, source: r.kind === "graded-work" ? "material" : "studyflow", kind: "free", correct, folder: r.folder,
			ref: r.kind === "graded-work" ? `doc:${r.ref ?? ""}` : r.kind === "passed-part" ? `part:${r.ref ?? ""}` : "course",
			targets: [{ folder: r.folder, unit: r.unit, role: "primary", weight }],
		});
		latest.set(item, { correct, weight });
		written++;
	}
	return written;
}

/**
 * The model's judgement that a course unit IS an idea of the knowledge graph or the concept store ("same"), or is part of one
 * ("part"), stored once as a concept link (suggested, by Claude) so the ladder, the map and every course read it. The only writer
 * of these links for the material lifecycle, behind the learner model's write door with recordShownOutside.
 */
export function recordIdeaLinks(links: readonly { unitName: string; idea: string; relation: "same" | "part"; how: string }[]): number {
	const have = new Set(storedLinks().filter((l) => !l.removed).map((l) => `${l.a}\u0000${l.b}\u0000${l.type ?? ""}`));
	let n = 0;
	for (const l of links) {
		const type = l.relation === "same" ? "same-as" : "part-of";
		const key = `${conceptName(l.unitName)}\u0000${conceptName(l.idea)}\u0000${type}`;
		if (have.has(key)) continue;
		addLink(l.unitName, l.idea, l.how, type, "claude", "suggested");
		have.add(key);
		n++;
	}
	return n;
}

// ─── The knowledge graph, read through the model ───

/** The graph's nodes (propositions met in sessions or their notes), for the practice tools and a chat's picked nodes. */
export function graphNodes(): GraphNode[] {
	try { return graphStore.readNodes(); } catch { return []; }
}
/** How many nodes the graph holds (the graph tools open only once it holds something). */
export const graphSize = (): number => graphNodes().length;
/** What the model knows of each node, by id: the graph view colours a node from this (solid, familiar, only said, unknown). */
export function graphLevels(): Record<string, Knowledge["level"]> {
	return Object.fromEntries([...learnerModel().graph()].map(([id, k]) => [id, k.level]));
}

// ─── What the app thinks you know (Profile, step 10) ───

export interface KnownIdea {
	id: string;
	name: string;
	level: Knowledge["level"];
	/** solid, familiar, only said, unknown. */
	levelWords: string;
	/** Why, in their words: "you answered 2 of 2 right on 12 Nov". */
	why: string;
	/** What it will ask about it. */
	asks: string;
	/** "That's wrong": the first message of a short check in chat (never a self-rating form). */
	check: string;
}
export interface KnownCourse { slug?: string; title: string; ideas: KnownIdea[]; /** Units with nothing on record, not listed one by one. */ quiet: number }

const RANK: Record<Knowledge["level"], number> = { solid: 0, familiar: 1, claim: 2, unknown: 3 };
const onRecord = (k: Knowledge) => k.level !== "unknown" || Boolean(k.shown || k.selfGraded || k.outside.length || k.said.length || k.issues.length);

/**
 * Per course and idea, what the learner model holds: the level, the plain why, what it will ask, and the chat check that corrects it.
 * The course's own units (its skill map or concepts); then the ideas outside any course the app has something on. Read only.
 */
export function knownView(sessions: readonly ConceptSession[] = [], now: Date = new Date()): { courses: KnownCourse[] } {
	const model = learnerModel({ sessions, now });
	const docTitle = (id: string) => { try { return getDoc(id)?.title; } catch { return undefined; } };
	const idea = (k: Knowledge, course?: string): KnownIdea => {
		const levelWords = LEVEL_FOR_LEARNER[k.level];
		const why = plainWhy(k, docTitle, k.course);
		return {
			id: k.id, name: k.name, level: k.level, levelWords, why, asks: ASK_FOR_LEARNER[k.ask],
			check: `The app thinks my level on "${k.name}"${course ? ` (${course})` : ""} is ${levelWords}: ${why}. I think that's wrong. Check it with one or two short questions, record what you find, and tell me in one line what the app now thinks.`,
		};
	};
	const group = (title: string, ks: readonly Knowledge[], slug?: string): KnownCourse => {
		const listed = ks.filter(onRecord).sort((a, b) => RANK[a.level] - RANK[b.level] || a.name.localeCompare(b.name));
		return { ...(slug ? { slug } : {}), title, ideas: listed.map((k) => idea(k, title)), quiet: ks.length - listed.length };
	};
	const courses: KnownCourse[] = [];
	const seen = new Set<string>();
	for (const f of listFolders().filter(isCourseFolder)) {
		const ks = model.course(f.slug);
		for (const k of ks) seen.add(norm(k.name));
		if (ks.length) courses.push(group(shownCourseName(f), ks, f.slug));
	}
	const others = model.concepts().map((id) => model.unit(CONCEPTS, id)).filter((k) => !seen.has(norm(k.name)));
	const other = group("Other ideas", others);
	if (other.ideas.length) courses.push(other);
	return { courses };
}
