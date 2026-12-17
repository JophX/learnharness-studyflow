/**
 * The context pack (DESIGN 9.4): what a turn is told about this learner, chosen by code and bounded by a
 * token budget. Pure: the IO side (src/server/context-pack.ts) gathers the graph and the notes.
 *
 * Parts, in output order: 1 brief (StudyFlow, passed in), 2 held (the session's concepts and what they need),
 * 3 words (the learner's own notes), 4 misconceptions (open ones), 5 bridges (true cross-course links),
 * 6 due (reviews that touch today's topic), 7 last time.
 *
 * Scoring follows Generative Agents (Park et al., 2023): relevance, importance and recency.
 *  - relevance: graph distance to the session's concepts (a same-as twin costs nothing, any other link one
 *    step, three steps at most), plus a small text-match bonus against the session's words;
 *  - importance: by note kind (an open misconception counts most);
 *  - recency: half-life 14 days.
 * An open misconception on a session concept is forced into the pack whatever the budget says (at most 5).
 * Bridges are scored separately (see bridgeCandidates): a link is only a bridge when it crosses into another
 * course, is true (written by someone with its explanation, or a typed link found in the documents), and the
 * score weighs its trust, its type, how many steps it is from the session, and whether the learner holds the
 * other end. Same input, same output: ties break by key.
 */

import { levelTag } from "./learner-model.ts";

export type PackPurpose = "lesson" | "ask" | "checkin" | "plan";
/** Tokens per purpose (DESIGN 9.4). */
export const PACK_BUDGET: Readonly<Record<PackPurpose, number>> = { lesson: 2500, ask: 1200, checkin: 4000, plan: 6000 };
export const HALF_LIFE_DAYS = 14;
const DAY_MS = 86_400_000;

export type PackPart = "brief" | "agenda" | "held" | "words" | "misconceptions" | "bridges" | "due" | "last";
const PART_ORDER: PackPart[] = ["brief", "agenda", "held", "words", "misconceptions", "bridges", "due", "last"];
const PART_CAP: Record<PackPart, number> = { brief: 1, agenda: 1, held: 8, words: 8, misconceptions: 5, bridges: 3, due: 3, last: 1 };
const HEADINGS: Record<PackPart, string> = {
	brief: "Where you are",
	agenda: "The agenda (code chose it from what they hold; teach it as one story)",
	held: "What they hold (held = shown in judged answers; familiar = shown in part or outside the app; said, not shown = their word only, never build on it as held)",
	words: "Their words (use theirs, quoted and credited)",
	misconceptions: "Open misconceptions (repair these, do not build on them)",
	bridges: "Bridges to their other courses (true links; say how far each holds)",
	due: "Due for review and tied to today's topic",
	last: "Last time",
};

export interface PackLink {
	other: string;
	how: string;
	type?: "prerequisite" | "same-as" | "contrast" | "application" | "part-of" | "related";
	role?: string;
	source?: "you" | "teacher" | "claude" | "text";
	strength?: number;
}
export interface PackConcept {
	name: string;
	state: "solid" | "learning" | "shaky" | "planned";
	/** The learner model's level and why (server/learner-model.ts): what the pack says they hold. Absent: the state word stands. */
	level?: "solid" | "familiar" | "claim" | "unknown";
	why?: string;
	/** The courses (folder slugs) whose documents or lessons hold this concept. */
	folders?: string[];
	links: PackLink[];
	review?: { due: string; lapses?: number };
	lastSeen?: string;
}
export interface PackNote {
	kind: string;
	said: string;
	means?: string;
	concepts: string[];
	topic?: string;
	/** The course (folder slug) the note is about, when it names one (mind_note's `course`, or a topic that is a course). */
	course?: string;
	held?: "solid" | "shaky";
	at?: string;
}
export interface PackInput {
	purpose: PackPurpose;
	now: Date;
	session: { concepts: string[]; folder?: string; /** Title and lesson words, for the text match. */ query?: string };
	concepts: readonly PackConcept[];
	notes: readonly PackNote[];
	folderTitles?: Record<string, string>;
	/** Part 1, already formatted (src/server/session-brief.ts). */
	brief?: string;
	/** U06: the session's agenda, already formatted (src/server/agenda.ts). Forced, right after the brief. */
	agenda?: string;
	/** U06: open misconceptions from the unit ledger (openIssues), one line each; they join the notes' and are forced. */
	issues?: readonly { text: string; unit: string; at?: string }[];
	/** Part 7, already formatted. */
	lastTime?: string;
	/** Overrides the purpose's budget (tests). */
	budget?: number;
	/** How bridges are chosen (E12): Personalized PageRank over the concept graph (default), or the older
	 *  graph-distance scorer, kept for an A/B over real use. */
	bridgeScorer?: "ppr" | "distance";
}
export interface PackItem {
	part: PackPart;
	key: string;
	text: string;
	score: number;
	/** The score's parts, in words. */
	why: string;
	tokens: number;
	forced?: boolean;
}
export interface Pack {
	text: string;
	tokens: number;
	budget: number;
	items: PackItem[];
	dropped: PackItem[];
	/** Which bridge scorer ran, so the A/B can be read from real use. */
	scorer: "ppr" | "distance";
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
export const recency = (ageDays: number): number => Math.pow(0.5, Math.max(0, ageDays) / HALF_LIFE_DAYS);
const norm = (s: string) => s.trim().toLowerCase();
const r2 = (n: number) => n.toFixed(2);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const NOTE_IMPORTANCE: Record<string, number> = { misconception: 1, clicked: 0.8, analogy: 0.7, link: 0.6, framing: 0.5, known: 0.4 };
const DIST_RELEVANCE = [1, 0.6, 0.3, 0.12];
const MAX_DIST = 3;
/** The least relevance a note from the session's own course has, whatever the links say (the course's neighbours, not strangers). */
const SAME_COURSE_RELEVANCE = 0.3;
const HOLD: Record<PackConcept["state"], number> = { solid: 1, shaky: 0.9, learning: 0.8, planned: 0.5 };
const TYPE_WEIGHT: Record<string, number> = { "same-as": 1, application: 0.9, contrast: 0.85, prerequisite: 0.8, "part-of": 0.6 };

const isTwin = (l: PackLink) => l.type === "same-as" || l.role === "same-as";

/** How the pack names what they hold: the model's level in plain words (a claim is "said, not shown", never held), else the state. */
export const holdWord = (c: Pick<PackConcept, "state" | "level">): string => (c.level ? levelTag({ level: c.level }) : c.state);

/** How far to trust one link, 0 = not a true link (not a bridge). */
function trust(l: PackLink): number {
	if (l.source === "you") return l.how ? 1 : 0.5;
	if (l.source === "teacher") return l.how ? 0.9 : 0.5;
	if (l.source === "claude") return l.how ? 0.85 : 0.5;
	// Found in the documents: typed links count, a bare "related" only when the text is strong about it.
	if (l.type && l.type !== "related") return 0.55 + 0.2 * (l.strength ?? 0);
	return (l.strength ?? 0) >= 0.6 ? 0.35 : 0;
}
const typeWeight = (l: PackLink) => (l.type && l.type !== "related" ? (TYPE_WEIGHT[l.type] ?? 0.5) : l.source && l.source !== "text" ? 0.65 : 0.3);

const tokenSet = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4));

export function buildContextPack(input: PackInput): Pack {
	const budget = input.budget ?? PACK_BUDGET[input.purpose];
	const nowMs = input.now.getTime();
	const byName = new Map(input.concepts.map((c) => [norm(c.name), c]));
	const sessionNames = [...new Set(input.session.concepts.map(norm).filter(Boolean))].sort();
	const titleOf = (slug: string) => input.folderTitles?.[slug] ?? slug;
	const ageDays = (at?: string) => (at && Number.isFinite(Date.parse(at)) ? (nowMs - Date.parse(at)) / DAY_MS : undefined);

	// Graph distance from the session's concepts: 0-1 search, a same-as twin costs 0.
	const dist = new Map<string, number>();
	const queue: string[] = [];
	for (const n of sessionNames) { dist.set(n, 0); queue.push(n); }
	// Level by level so the order never depends on the input order.
	for (let d = 0; d <= MAX_DIST; d++) {
		let frontier = [...dist.entries()].filter(([, v]) => v === d).map(([k]) => k).sort();
		const seen = new Set(frontier);
		while (frontier.length) {
			const next: string[] = [];
			for (const name of frontier) {
				for (const l of byName.get(name)?.links ?? []) {
					const o = norm(l.other);
					if (isTwin(l)) {
						if (!dist.has(o) || dist.get(o)! > d) { dist.set(o, d); }
						if (!seen.has(o)) { seen.add(o); next.push(o); }
					} else if (d + 1 <= MAX_DIST && !dist.has(o) && trust(l) > 0) dist.set(o, d + 1); // a guess from the text is not a path
				}
			}
			frontier = next.sort();
		}
	}
	const session0 = new Set([...dist.entries()].filter(([, v]) => v === 0).map(([k]) => k));
	const home = new Set(input.session.folder ? [input.session.folder] : [...session0].flatMap((n) => byName.get(n)?.folders ?? []));
	const queryTokens = tokenSet(`${input.session.query ?? ""} ${sessionNames.join(" ")}`);

	const items: PackItem[] = [];
	const push = (part: PackPart, key: string, text: string, score: number, why: string, forced = false) =>
		items.push({ part, key, text, score, why, tokens: estimateTokens(text), ...(forced ? { forced: true } : {}) });

	// 1. brief
	if (input.brief?.trim()) push("brief", "brief", input.brief.trim(), 2, "StudyFlow brief, always kept", true);

	if (input.agenda?.trim()) push("agenda", "agenda", input.agenda.trim(), 2, "the session's agenda, always kept", true);

	// 2. held: each session concept and what it needs, weakest first
	for (const name of sessionNames) {
		const c = byName.get(name);
		if (!c) continue;
		const twins = [c, ...c.links.filter(isTwin).map((l) => byName.get(norm(l.other))).filter((x): x is PackConcept => Boolean(x))];
		const needs = new Map<string, PackConcept>();
		for (const t of twins) for (const l of t.links) if (l.role === "needs") { const o = byName.get(norm(l.other)); if (o && !session0.has(norm(o.name))) needs.set(norm(o.name), o); }
		const ranked = [...needs.values()].sort((a, b) => HOLD[a.state] - HOLD[b.state] || a.name.localeCompare(b.name)).slice(0, 5);
		const weakest = ranked.length ? 1 - Math.min(...ranked.map((n) => HOLD[n.state])) : 0;
		const text = `- ${c.name} (${holdWord(c)}${c.why ? `: ${clip(c.why, 120)}` : ""})${ranked.length ? `; needs: ${ranked.map((n) => `${n.name} (${holdWord(n)})`).join(", ")}` : ""}`;
		push("held", name, text, 0.75 + 0.25 * weakest, `session concept; weakest prerequisite gap ${r2(weakest)}`);
	}

	// 3 + 4. notes
	const sortedNotes = [...input.notes].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
	const solidAfter = (n: PackNote) => sortedNotes.some((m) => m.held === "solid" && (m.at ?? "") > (n.at ?? "") && m.concepts.some((c) => n.concepts.map(norm).includes(norm(c))));
	// One note is one quote: a note split per verdict (store/pack-input.ts) is read with all its concepts and shown once.
	const quoteOf = (n: PackNote) => `${n.kind}|${norm(n.said)}`;
	const quoteConcepts = new Map<string, string[]>();
	for (const n of sortedNotes) quoteConcepts.set(quoteOf(n), [...new Set([...(quoteConcepts.get(quoteOf(n)) ?? []), ...n.concepts.map(norm)])]);
	/** The course a note is about: the one it names, else the courses most of its concepts live in (none when they live nowhere). */
	const coursesOf = (n: PackNote): string[] => {
		if (n.course) return [n.course];
		const placed = (quoteConcepts.get(quoteOf(n)) ?? []).map((c) => byName.get(c)?.folders ?? []).filter((f) => f.length);
		const count = new Map<string, number>();
		for (const fs of placed) for (const f of new Set(fs)) count.set(f, (count.get(f) ?? 0) + 1);
		return [...count].filter(([, k]) => 2 * k >= placed.length).map(([f]) => f);
	};
	const words = new Map<string, { score: number; why: string; n: PackNote; names: string[]; when: string }>();
	for (const n of sortedNotes) {
		const names = n.concepts.map(norm);
		const d = Math.min(...names.map((c) => dist.get(c) ?? Infinity));
		const nTokens = tokenSet(`${n.said} ${n.means ?? ""} ${n.topic ?? ""} ${names.join(" ")}`);
		let overlap = 0;
		for (const t of queryTokens) if (nTokens.has(t)) overlap++;
		const text = Math.min(1, overlap / 3);
		const relBase = d <= MAX_DIST ? DIST_RELEVANCE[d]! : 0;
		// What the learner showed in THIS course is never "unrelated": a new session of the course (a study path for one
		// topic, a lecture) must see how they explained its neighbours minutes ago, even with no link path between them.
		// A note about another course comes only when a link path ties it to this session: a shared concept name ("camera" in CG
		// and MB) or shared words ("course") are no reason to quote CG's 3D object in a Mobile Robotics lesson (12 Nov).
		const courses = coursesOf(n);
		const sameCourse = home.size > 0 && ((n.topic !== undefined && home.has(n.topic)) || courses.some((f) => home.has(f)));
		const foreign = home.size > 0 && courses.length > 0 && !sameCourse;
		const rel = foreign
			? (relBase > 0 ? Math.min(1, relBase + 0.3 * text) : 0)
			: Math.min(1, Math.max(relBase + 0.3 * text, sameCourse && n.kind !== "misconception" ? SAME_COURSE_RELEVANCE : 0));
		if (rel <= 0) continue;
		const imp = NOTE_IMPORTANCE[n.kind] ?? 0.4;
		const age = ageDays(n.at);
		const rec = age === undefined ? 0.5 : recency(age);
		const score = 0.5 * rel + 0.3 * imp + 0.2 * rec;
		const when = age === undefined ? "" : age < 1 ? ", today" : `, ${Math.round(age)} d ago`;
		const why =`rel ${r2(rel)} (${d <= MAX_DIST ? `${d} step${d === 1 ? "" : "s"}` : "no path"}${text ? `, text ${r2(text)}` : ""}) x0.5 + imp ${r2(imp)} (${n.kind}) x0.3 + rec ${r2(rec)}${age === undefined ? "" : ` (${Math.round(age)} d)`} x0.2`;
		if (n.kind === "misconception") {
			if (solidAfter(n) || d > 2) continue; // repaired, or too far from today's topic
			push("misconceptions", `${n.at ?? ""}|${n.said}`, `- "${clip(n.said, 220)}"${n.means ? ` = ${clip(n.means, 140)}` : ""} (${names.slice(0, 3).join(", ")}${when})`, score, why, d === 0);
		} else {
			const was = words.get(quoteOf(n));
			const all = [...new Set([...(was?.names ?? []), ...names])];
			if (!was || score > was.score) words.set(quoteOf(n), { score, why, n, names: all, when });
			else was.names = all;
		}
	}
	for (const [key, { score, why, n, names: near, when }] of words) {
		const names = [...new Set([...near, ...(quoteConcepts.get(key) ?? [])])];
		const line = `[${n.kind}] "${clip(n.said, 220)}"${n.means ? ` = ${clip(n.means, 140)}` : ""} (${names.slice(0, 3).join(", ")}${when})`;
		push("words", key, `- ${line}`, score, why);
	}

	// 4b. open issues of the unit ledger: a confirmed misconception is repaired, not built on
	for (const i of input.issues ?? []) push("misconceptions", `issue|${i.unit}|${i.text}`, `- "${clip(i.text, 220)}" (${clip(i.unit, 60)})`, 1.5, "open issue in the unit ledger", true);

	// 5. bridges
	for (const b of bridgeCandidates(input, byName, session0, home, titleOf, nowMs)) push("bridges", b.key, b.text, b.score, b.why);

	// 6. due reviews that touch the topic
	for (const c of [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))) {
		const key = norm(c.name);
		if (session0.has(key) || !c.review || Date.parse(c.review.due) > nowMs) continue;
		const d = dist.get(key);
		if (d === undefined || d > 2) continue;
		const overdue = Math.min(1, (nowMs - Date.parse(c.review.due)) / (7 * DAY_MS));
		const score = DIST_RELEVANCE[d]! * (0.6 + 0.4 * overdue) + (c.review.lapses ? 0.1 : 0);
		const home0 = (c.folders ?? []).filter((f) => !home.has(f)).map(titleOf);
		push("due", key, `- ${c.name} (${holdWord(c)}${c.review.lapses ? `, forgotten ${c.review.lapses}x` : ""}${home0.length ? `, from ${home0.join(", ")}` : ""})`, score, `rel ${r2(DIST_RELEVANCE[d]!)} (${d} step${d === 1 ? "" : "s"}) x(0.6+0.4 overdue ${r2(overdue)})${c.review.lapses ? " +0.1 lapses" : ""}`);
	}

	// 7. last time
	if (input.lastTime?.trim()) push("last", "last", clip(input.lastTime.trim(), 500), 0.5, "previous lesson's summary");

	return { ...assemble(items, budget), scorer: (input.bridgeScorer ?? "ppr") === "ppr" ? "ppr" : "distance" };
}

interface Bridge { key: string; text: string; score: number; why: string }

const PPR_ALPHA = 0.15;
const PPR_ITERATIONS = 40;
const PPR_MAX_HOPS = 4;
const PPR_TWIN_WEIGHT = 3;

/**
 * Personalized PageRank scores of every node of an undirected weighted graph, restarting at `seeds` (a list, or a map
 * of seed weights). The selector (U04) takes bond candidates from it. Deterministic: names are sorted, no randomness.
 */
export function pprNeighbors(adj: ReadonlyMap<string, ReadonlyMap<string, number>>, seeds: ReadonlyMap<string, number> | readonly string[]): Map<string, number> {
	const nodes = [...adj.keys()].sort();
	const raw = Array.isArray(seeds) ? new Map((seeds as readonly string[]).map((n) => [n, 1])) : new Map(seeds as ReadonlyMap<string, number>);
	const restart = new Map([...raw].filter(([n]) => adj.has(n)).sort(([a], [b]) => (a < b ? -1 : 1)));
	const total = [...restart.values()].reduce((a, b) => a + b, 0);
	if (!total) return new Map(nodes.map((n) => [n, 0]));
	for (const [n, w] of restart) restart.set(n, w / total);
	let p = new Map(nodes.map((n) => [n, restart.get(n) ?? 0]));
	for (let i = 0; i < PPR_ITERATIONS; i++) {
		const next = new Map(nodes.map((n) => [n, PPR_ALPHA * (restart.get(n) ?? 0)]));
		for (const u of nodes) {
			const out = adj.get(u)!;
			const sum = [...out.values()].reduce((a, b) => a + b, 0);
			const mass = p.get(u)!;
			if (!sum) { for (const [n, w] of restart) next.set(n, next.get(n)! + (1 - PPR_ALPHA) * mass * w); continue; }
			for (const [v, w] of [...out.entries()].sort()) next.set(v, next.get(v)! + (1 - PPR_ALPHA) * mass * (w / sum));
		}
		p = next;
	}
	return p;
}

/** Personalized PageRank from the session's concepts over the trusted links (HippoRAG's retrieval step on the graph we
 *  already have). Seeds are weighted by their mastery gap; same-as twins and strong typed links carry most mass.
 *  Candidates are concepts they can answer (not merely planned) that live in another course, boosted when their review
 *  is due soon so the bridge also serves review. Deterministic: names are sorted, no randomness. */
function pprOffers(
	byName: Map<string, PackConcept>, session0: Set<string>, crossFolders: (c: PackConcept) => string[], nowMs: number,
	titleOf: (slug: string) => string, offer: (key: string, folder: string, score: number, text: string, why: string) => void,
): void {
	const nodes = [...byName.keys()].sort();
	const adj = new Map<string, Map<string, number>>(nodes.map((n) => [n, new Map()]));
	const edge = (a: string, b: string, w: number) => {
		if (!adj.has(a) || !adj.has(b) || a === b) return;
		adj.get(a)!.set(b, Math.max(adj.get(a)!.get(b) ?? 0, w));
		adj.get(b)!.set(a, Math.max(adj.get(b)!.get(a) ?? 0, w));
	};
	for (const n of nodes) for (const l of byName.get(n)!.links) {
		const t = trust(l);
		if (t > 0 || isTwin(l)) edge(n, norm(l.other), isTwin(l) ? PPR_TWIN_WEIGHT : Math.max(0.05, t * typeWeight(l)));
	}
	const seeds = [...session0].filter((n) => byName.has(n)).sort();
	if (!seeds.length) return;
	const restart = new Map(seeds.map((n) => [n, 1 + (1 - HOLD[byName.get(n)!.state])]));
	const total = [...restart.values()].reduce((a, b) => a + b, 0);
	for (const [n, w] of restart) restart.set(n, w / total);
	const p = pprNeighbors(adj, restart);
	// Shortest path from the seeds, for the words of the bridge.
	const parent = new Map<string, string>();
	const hops = new Map<string, number>(seeds.map((n) => [n, 0]));
	let frontier = [...seeds];
	for (let h = 1; h <= PPR_MAX_HOPS && frontier.length; h++) {
		const next: string[] = [];
		for (const u of frontier) for (const v of [...adj.get(u)!.keys()].sort()) if (!hops.has(v)) { hops.set(v, h); parent.set(v, u); next.push(v); }
		frontier = next.sort();
	}
	const youLinked = (n: string) => byName.get(n)!.links.some((l) => l.source === "you") || nodes.some((m) => byName.get(m)!.links.some((l) => l.source === "you" && norm(l.other) === n));
	const cands = nodes.filter((n) => {
		const c = byName.get(n)!;
		// Planned concepts are excluded, unless the learner wrote a link to them themselves: that is evidence they hold the connection.
		const own = c.state !== "planned" || youLinked(n);
		return !session0.has(n) && own && crossFolders(c).length > 0 && hops.has(n) && (p.get(n) ?? 0) > 0;
	});
	if (!cands.length) return;
	const pmax = Math.max(...cands.map((n) => p.get(n)!));
	// One idea under two names (same-as) is one bridge: only the best-ranked name is offered.
	const root = new Map(nodes.map((n) => [n, n]));
	const find = (n: string): string => (root.get(n) === n ? n : (root.set(n, find(root.get(n)!)), root.get(n)!));
	for (const n of nodes) for (const l of byName.get(n)!.links) if (isTwin(l) && root.has(norm(l.other))) root.set(find(n), find(norm(l.other)));
	const best = new Map<string, string>();
	for (const n of cands) {
		const k = find(n), had = best.get(k);
		if (!had || p.get(n)! > p.get(had)! || (p.get(n)! === p.get(had)! && n < had)) best.set(k, n);
	}
	for (const n of cands) {
		if (best.get(find(n)) !== n) continue;
		const c = byName.get(n)!;
		const rel = p.get(n)! / pmax;
		const t = c.lastSeen ? Date.parse(c.lastSeen) : NaN;
		const recent = Number.isFinite(t) ? recency((nowMs - t) / DAY_MS) : 0.5;
		const dueIn = c.review ? (Date.parse(c.review.due) - nowMs) / DAY_MS : undefined;
		const dueBoost = dueIn !== undefined && dueIn <= 7 ? 1.25 : 1;
		const score = 0.5 * rel * HOLD[c.state] * (0.8 + 0.2 * recent) * dueBoost;
		const path = [n];
		while (parent.has(path[0]!)) path.unshift(parent.get(path[0]!)!);
		const last = byName.get(path[path.length - 2]!)!.links.find((l) => norm(l.other) === n);
		const seed = byName.get(path[0]!)!.name;
		const where = crossFolders(c).map(titleOf).join(", ");
		const how = last?.how || "linked";
		const meta = `[${last?.type ?? "related"}, ${last?.source ?? "text"}]${c.state === "planned" ? " (a link you wrote yourself)" : ""}`;
		const text = path.length === 2
			? `- "${seed}" and "${c.name}" (${where}; they hold it: ${holdWord(c)}): ${how} ${meta}`
			: `- "${seed}" reaches "${c.name}" (${where}; they hold it: ${holdWord(c)}) through ${path.slice(1, -1).map((m) => `"${byName.get(m)!.name}"`).join(" then ")}: ${how} ${meta}`;
		offer(`to|${n}`, crossFolders(c)[0]!, score, text,
			`ppr ${p.get(n)!.toFixed(3)} (${r2(rel)} of the best, ${path.length - 1} step${path.length === 2 ? "" : "s"}) x0.5 x hold ${r2(HOLD[c.state])} (${c.state}) x recency ${r2(0.8 + 0.2 * recent)}${dueBoost > 1 ? " x1.25 due soon" : ""}`);
	}
}

/** Cross-course links from the session's concepts: direct links and links through one other concept (a step
 *  down in weight), plus the same idea simply living in another course. Best first, one per target, with a
 *  mild preference for variety of courses. */
function bridgeCandidates(
	input: PackInput, byName: Map<string, PackConcept>, session0: Set<string>, home: Set<string>,
	titleOf: (slug: string) => string, nowMs: number,
): Bridge[] {
	const out = new Map<string, Bridge & { folder: string }>();
	const crossFolders = (c: PackConcept) => (c.folders ?? []).filter((f) => !home.has(f));
	const hold = (c: PackConcept) => HOLD[c.state];
	const recent = (c: PackConcept) => {
		const t = c.lastSeen ? Date.parse(c.lastSeen) : NaN;
		return Number.isFinite(t) ? recency((nowMs - t) / DAY_MS) : 0.5;
	};
	const offer = (key: string, folder: string, score: number, text: string, why: string) => {
		const had = out.get(key);
		if (!had || had.score < score || (had.score === score && had.text > text)) out.set(key, { key, text, score, why, folder });
	};
	const usePpr = (input.bridgeScorer ?? "ppr") === "ppr";
	if (usePpr) pprOffers(byName, session0, crossFolders, nowMs, titleOf, (key, folder, score, text, why) => offer(key, folder, score, text, why));
	for (const sName of [...session0].sort()) {
		const s = byName.get(sName);
		if (!s) continue;
		// The same idea taught in another course.
		const there = crossFolders(s);
		if (there.length) {
			const score = 1 * 0.7 * 0.8 * hold(s) * (0.8 + 0.2 * recent(s));
			offer(`shared|${sName}`, there[0]!, score, `- "${s.name}" is also a topic in ${there.map(titleOf).join(", ")}: the same idea, met there as well (they hold it: ${holdWord(s)}).`,
				`shared term: rel 1.00 x trust 0.70 (in the documents of both courses) x type 0.80 x hold ${r2(hold(s))}`);
		}
		for (const l1 of usePpr ? [] : s.links) {
			const t1 = trust(l1);
			if (t1 <= 0) continue;
			const m = byName.get(norm(l1.other));
			if (!m || session0.has(norm(m.name))) continue;
			const w1 = typeWeight(l1);
			const cross = crossFolders(m);
			if (cross.length) {
				const score = 1 * t1 * w1 * hold(m) * (0.8 + 0.2 * recent(m));
				offer(`to|${norm(m.name)}`, cross[0]!, score,
					`- "${s.name}" and "${m.name}" (${cross.map(titleOf).join(", ")}; they hold it: ${holdWord(m)}): ${l1.how || `${l1.type ?? "related"} link`} [${l1.type ?? "related"}, ${l1.source ?? "text"}]`,
					`1 step: rel 1.00 x trust ${r2(t1)} (${l1.source ?? "text"}) x type ${r2(w1)} x hold ${r2(hold(m))} (${m.state}) x recency ${r2(0.8 + 0.2 * recent(m))}`);
			}
			// One more step through m.
			for (const l2 of m.links) {
				const t2 = trust(l2);
				if (t2 <= 0) continue;
				const o = byName.get(norm(l2.other));
				if (!o || session0.has(norm(o.name)) || norm(o.name) === norm(m.name)) continue;
				const cross2 = crossFolders(o);
				if (!cross2.length || (crossFolders(m).length && !isTwin(l1))) continue;
				const w2 = typeWeight(l2);
				const step = isTwin(l1) ? 1 : 0.5;
				const score = step * t1 * t2 * w1 * w2 * hold(o) * 0.7;
				offer(`to|${norm(o.name)}`, cross2[0]!, score,
					`- "${s.name}" reaches "${o.name}" (${cross2.map(titleOf).join(", ")}; they hold it: ${holdWord(o)}) through "${m.name}": ${l2.how || l1.how || "linked"} [${l2.type ?? "related"}, ${l2.source ?? "text"}]`,
					`2 steps via ${m.name}: rel ${r2(step)} x trust ${r2(t1)}x${r2(t2)} x type ${r2(w1)}x${r2(w2)} x hold ${r2(hold(o))} x0.7`);
			}
		}
	}
	// Best first; each further bridge into an already-used course counts a fifth less.
	const pool = [...out.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
	const picked: Bridge[] = [];
	const used = new Map<string, number>();
	while (pool.length && picked.length < PART_CAP.bridges) {
		let best = 0;
		const adj = (p: (typeof pool)[number]) => p.score * Math.pow(0.8, used.get(p.folder) ?? 0);
		for (let i = 1; i < pool.length; i++) if (adj(pool[i]!) > adj(pool[best]!)) best = i;
		const p = pool.splice(best, 1)[0]!;
		const adjusted = adj(p);
		used.set(p.folder, (used.get(p.folder) ?? 0) + 1);
		picked.push({ key: p.key, text: p.text, score: adjusted, why: `${p.why}${adjusted !== p.score ? ` (x0.8 per earlier bridge into the same course)` : ""}` });
	}
	return picked;
}

/** Cap per part, forced items first, then drop the lowest score until the text fits. */
function assemble(all: PackItem[], budget: number): Omit<Pack, "scorer"> {
	const kept: PackItem[] = [];
	const dropped: PackItem[] = [];
	const order = (a: PackItem, b: PackItem) => b.score - a.score || a.key.localeCompare(b.key);
	for (const part of PART_ORDER) {
		const mine = all.filter((i) => i.part === part).sort((a, b) => Number(!!b.forced) - Number(!!a.forced) || order(a, b));
		kept.push(...mine.slice(0, PART_CAP[part]));
		dropped.push(...mine.slice(PART_CAP[part]));
	}
	const render = (list: PackItem[]) => {
		const lines: string[] = ["# What you know of this learner (context pack)"];
		for (const part of PART_ORDER) {
			const mine = list.filter((i) => i.part === part).sort((a, b) => order(a, b));
			if (!mine.length) continue;
			if (part === "last") lines.push(`${HEADINGS[part]}: ${mine[0]!.text}`);
			else if (part === "brief" || part === "agenda") lines.push(`${HEADINGS[part]}:`, mine[0]!.text);
			else lines.push(`${HEADINGS[part]}:`, ...mine.map((i) => i.text));
		}
		lines.push("More on any idea: call `mind_search` with its name. Nothing here is a reason to invent a link.");
		return lines.join("\n");
	};
	let text = render(kept);
	while (estimateTokens(text) > budget) {
		const optional = kept.filter((i) => !i.forced);
		if (!optional.length) break;
		const lowest = optional.reduce((a, b) => (order(a, b) > 0 ? a : b));
		kept.splice(kept.indexOf(lowest), 1);
		dropped.push(lowest);
		text = render(kept);
	}
	const items = PART_ORDER.flatMap((part) => kept.filter((i) => i.part === part).sort(order));
	return { text, tokens: estimateTokens(text), budget, items, dropped: dropped.sort(order) };
}
