/**
 * U05: assembles an agenda from the selector's candidates (UNIFIED_MODEL 3.4-3.6 and the opening of 3.8). Pure and
 * deterministic: same input, same agenda. The teacher writes the prose; this decides what, in which order, how long and how.
 */
import { own, setOwn } from "./own.ts";
import { LEVELS, type Level } from "./bkt.ts";
import { expectedGain, type Belief, type ProbeSkill } from "./probe-select.ts";
import { selectCandidates, SELECTOR, learnMinutes, type Candidate, type MoveKind, type SelectorInput, type SelUnit } from "./selector.ts";

const DAY = 86_400_000;

export const AGENDA = {
	probeMin: 2,
	/** Share of the minutes the diagnostic budget may take: 40%, or 25% when the anchor's units already have evidence. */
	diagShare: 0.4,
	diagShareKnown: 0.25,
	/** A probe is kept while its information per unit of mean weight is at least this many bits (as probeNext normalises). */
	eigFloor: 0.25,
	staleDays: 14,
	warmupMax: 3,
	warmupMin: 4,
	anchorShare: 0.6,
	learnPer25: 3,
	retrievalEveryMin: 10,
	tieMin: 45,
	endCheckMin: 25,
	/** A retain or bond move must gain at least this much to be worth Reinforce minutes of its own. */
	residualMinGain: 0.005,
	/** Opening: one foundation check per this many minutes, at most three. */
	checkEveryMin: 10,
	checkMax: 3,
	shortSessionMin: 25,
} as const;

export type EntryKind = "study" | "ask" | "reinforce" | "checkin" | "setup";
export interface Anchor {
	kind: string;
	course: string;
	id: string;
	date: string;
	relation: "missed" | "ahead" | "attended";
	units: string[];
	next?: { date: string; units: string[] };
	graded?: boolean;
}
export interface AgendaInput extends SelectorInput {
	minutes: number;
	channel: "screen" | "audio";
	entry: EntryKind;
	anchor?: Anchor;
	/** Earlier sessions in this folder. */
	earlierSessions: number;
	/** The course already has a frame (the big picture has been told). */
	courseHasFrame?: boolean;
	/** Graded work due within 48 hours that needs a detail. */
	gradedDueSoon?: boolean;
	/** A course assessment (the entry probe, C08) exists. */
	assessed?: boolean;
	/** A pending expedition debrief. */
	debrief?: { id: string; units: string[]; minutes: number };
}

export interface Move {
	kind: MoveKind;
	units: string[];
	method: string;
	minutes: number;
	why: string;
	embedded?: { kind: "bond" | "retain"; units: string[] }[];
	inherited?: string[];
	spoken?: boolean;
}
export interface Leftover { units: string[]; topic: string; minutes: number; rank: number; needBy?: string }
export interface Opening {
	kind: "first-contact" | "reentry";
	/** First contact: what they hold that this rests on, as unit keys. */
	held?: string[];
	orientMin?: number;
	openQuestion?: boolean;
	/** Foundation units no memory settles: one question each. */
	foundationQuestions?: string[];
	/** The question only the person can answer, naming both options. */
	conflict?: { options: [string, string]; default: string };
	/** The course entry probe (C08) is the first part. */
	entryProbe?: boolean;
	/** Foundation checks (probe moves, first in the agenda). */
	checks?: string[];
	/** Reentry: the unit of last time to retrieve first. */
	warmup?: string;
}
export interface Agenda {
	minutes: number;
	frame: { thread: string; why: string };
	moves: Move[];
	leftover: Leftover[];
	residual: { minutes: number; byCourse: Record<string, number> };
	trace: { move: string; priority: number; terms: Record<string, number> }[];
	opening?: Opening;
	/** Audio: self-graded answers count this much (person.selfGradeWeight). */
	observeWeight?: number;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const byKeyAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const label = (u: SelUnit) => u.name ?? u.key;

// --- method table (3.5) ---------------------------------------------------------------------------

const ACTIVITY: Record<Level, string> = { recall: "choice", apply: "number", explain: "explain", connect: "derive", transfer: "derive" };
const SPOKEN_LEVEL = (l: Level): Level => (l === "apply" || l === "connect" || l === "transfer" ? "explain" : l);
const oneUp = (l: Level | undefined): Level => LEVELS[Math.min(LEVELS.length - 1, (l ? LEVELS.indexOf(l) : -1) + 1)]!;

/** The method for a move, by the table of 3.5. `avoid` is the previous move's method: no two in a row are alike. */
export function methodFor(kind: MoveKind, u: SelUnit | undefined, channel: "screen" | "audio", avoid?: string): string {
	const target: Level = u?.targetDepth ?? "apply";
	const fix = (l: Level) => (channel === "audio" ? SPOKEN_LEVEL(l) : l);
	const options: string[] = [];
	switch (kind) {
		case "learn": {
			const first = (u?.p ?? 0.15) < 0.3 ? "predict-then-section" : "section";
			options.push(`${first}:${ACTIVITY[fix(target)]}`, `worked-example:${ACTIVITY[fix(target)]}`);
			break;
		}
		case "retain": {
			const can = u?.can ?? 0;
			const lvl = can >= 0.9 ? oneUp(u?.level) : (u?.level ?? "recall");
			options.push(`retrieve:${ACTIVITY[fix(lvl)]}`, `retrieve:${ACTIVITY[fix(can >= 0.7 ? oneUp(u?.level) : "recall")]}`);
			break;
		}
		case "repair": options.push("counter-case>rebuild>tell-apart", "refutation>rebuild>tell-apart"); break;
		case "bond": options.push("use-A-here", "connect-item", "own-analogy-cue"); break;
		case "probe": options.push(`item:${ACTIVITY[fix(target)]}`, `exam-item:${ACTIVITY[fix(target)]}`); break;
		case "practice": options.push("exam-conditions"); break;
		case "tie": options.push("tell-the-link>synthesis"); break;
		case "expedition": options.push("project-debrief"); break;
	}
	const pick = options.find((o) => o !== avoid) ?? options[0]!;
	return channel === "audio" ? `spoken:${pick}` : pick;
}

// --- the assembly ----------------------------------------------------------------------------------

/** Units within `hops` links of the seeds. */
function within(units: readonly SelUnit[], seeds: Iterable<string>, hops: number): Set<string> {
	const byKey = new Map(units.map((u) => [u.key, u]));
	const out = new Set(seeds);
	let frontier = [...out];
	for (let h = 0; h < hops; h++) {
		const next: string[] = [];
		for (const k of frontier) {
			const u = byKey.get(k);
			const around = [...(u?.links ?? []), ...(u?.requires ?? []), ...units.filter((v) => v.requires.includes(k)).map((v) => v.key)];
			for (const n of around) if (!out.has(n)) { out.add(n); next.push(n); }
		}
		frontier = next;
	}
	return out;
}
function prerequisitesOf(units: readonly SelUnit[], keys: Iterable<string>): Set<string> {
	const byKey = new Map(units.map((u) => [u.key, u]));
	const out = new Set<string>();
	const add = (k: string) => {
		if (out.has(k)) return;
		out.add(k);
		for (const q of byKey.get(k)?.requires ?? []) add(q);
	};
	for (const k of keys) add(k);
	return out;
}

/** How many candidates the greedy probe choice weighs (keeps a 2,000-unit course to a fraction of a second). */
const PROBE_POOL = 40;

/** The units to probe, in the order probe_next would ask them (expected gain on the map, belief = can), while each is worth its bits. */
export function probeOrder(units: readonly SelUnit[], candidates: readonly string[], weightOf: (k: string) => number, max: number): string[] {
	const sorted = [...units].sort((a, b) => byKeyAsc(a.key, b.key));
	const known = new Set(sorted.map((u) => u.key));
	const map: ProbeSkill[] = sorted.map((u) => ({ id: u.key, prerequisites: u.requires.filter((q) => known.has(q)) }));
	const belief: Belief = Object.fromEntries(sorted.map((u) => [u.key, u.can]));
	const raw = sorted.map((u) => weightOf(u.key));
	const meanRaw = sum(raw) / (raw.length || 1);
	const weights: Record<string, number> = Object.fromEntries(sorted.map((u, i) => [u.key, meanRaw > 0 ? raw[i]! / meanRaw + 0.1 : 1]));
	const meanWeight = sum(Object.values(weights)) / (sorted.length || 1) || 1;
	// Expected gain walks the whole map for every candidate, so a course of thousands of units keeps only the
	// candidates with the most to learn (weight x uncertainty) in the running.
	const byKey = new Map(sorted.map((u) => [u.key, u]));
	const pool = new Set([...new Set(candidates)].filter((k) => byKey.has(k)).sort((a, b) => weights[b]! * byKey.get(b)!.uncertainty - weights[a]! * byKey.get(a)!.uncertainty || byKeyAsc(a, b)).slice(0, PROBE_POOL));
	const asked: string[] = [];
	while (asked.length < max) {
		let best: { key: string; gain: number } | undefined;
		for (const s of map) {
			if (!pool.has(s.id) || asked.includes(s.id)) continue;
			const gain = expectedGain(s.id, map, belief, weights, asked);
			if (!best || gain > best.gain + 1e-12) best = { key: s.id, gain };
		}
		if (!best || best.gain / meanWeight < AGENDA.eigFloor) break;
		asked.push(best.key);
	}
	return asked;
}

export function buildAgenda(input: AgendaInput): Agenda {
	const now = input.now.getTime();
	const M = input.minutes;
	const sel = selectCandidates(input);
	const byKey = new Map(input.units.map((u) => [u.key, u]));
	const cands = sel.candidates;
	const course = (slug: string) => input.courses.find((c) => c.slug === slug);
	const anchor = input.anchor;
	const anchorSet = new Set(anchor ? [...anchor.units, ...prerequisitesOf(input.units, anchor.units)] : []);
	const touchesAnchor = (c: Candidate) => c.units.some((k) => anchorSet.has(k));
	const W = (k: string) => sum((byKey.get(k)?.horizons ?? []).filter((h) => Date.parse(h.at) > now).map((h) => h.w));
	const spoken = input.channel === "audio";
	const moves: Move[] = [];
	const used = new Set<string>();
	let lastMethod: string | undefined;
	const push = (kind: MoveKind, units: string[], minutes: number, why: string, extra: Partial<Move> = {}) => {
		const u = byKey.get(units[0]!);
		const method = methodFor(kind, u, input.channel, lastMethod);
		lastMethod = method;
		moves.push({ kind, units, method, minutes, why, ...(spoken ? { spoken: true } : {}), ...extra });
		for (const k of units) used.add(`${kind === "probe" ? "probe" : "m"}:${k}`);
	};
	const pushCand = (c: Candidate) => {
		push(c.kind, c.units, c.minutes, c.why, { ...(c.embedded ? { embedded: c.embedded } : {}), ...(c.inherited ? { inherited: c.inherited } : {}) });
		used.add(c.id);
	};
	const audioOk = (c: Candidate) => !spoken || (c.kind !== "practice" && c.kind !== "expedition");

	const firstSessionUnits = anchor ? [...anchorSet] : [...new Set(input.units.map((u) => u.key))];
	const evidenceOnSession = sum(firstSessionUnits.map((k) => byKey.get(k)?.evidenceCount ?? 0));
	const firstContact = input.earlierSessions === 0 && evidenceOnSession < 2;
	const base = { minutes: M, trace: sel.trace, ...(spoken ? { observeWeight: input.person.selfGradeWeight ?? 0.5 } : {}) };

	// Entries other than study.
	if (input.entry === "ask") return { ...base, frame: frameOf(input, undefined), moves: [], leftover: [], residual: { minutes: 0, byCourse: {} } };
	if (input.entry === "checkin") {
		const strata = new Map<string, SelUnit[]>();
		for (const u of [...input.units].sort((a, b) => a.lastAt.localeCompare(b.lastAt) || byKeyAsc(a.key, b.key))) {
			const s = `${u.course}\u0000${u.module ?? ""}`;
			strata.set(s, [...(strata.get(s) ?? []), u]);
		}
		const lists = [...strata].sort(([a], [b]) => byKeyAsc(a, b)).map(([, us]) => us);
		const n = Math.floor(M / AGENDA.probeMin);
		for (let round = 0; moves.length < n && lists.some((l) => l[round]); round++) for (const l of lists) if (l[round] && moves.length < n) push("probe", [l[round]!.key], AGENDA.probeMin, l[round]!.evidenceCount ? "a spot check" : "no evidence yet");
		return { ...base, frame: frameOf(input, undefined), moves, leftover: [], residual: { minutes: 0, byCourse: {} } };
	}
	if (input.entry === "setup") return { ...base, frame: { thread: "setting the course up", why: "nothing to teach from yet" }, moves: [], leftover: [], residual: { minutes: 0, byCourse: {} } };

	// Residual: retain and bond moves nothing in the next two days will touch.
	const soon = input.courses.flatMap((c) => c.anchors.filter((a) => Date.parse(a.date) - now <= 2 * DAY).flatMap((a) => a.units));
	const touched = within(input.units, [...soon, ...anchorSet], 2);
	const residualCands = cands.filter((c) => (c.kind === "retain" || c.kind === "bond") && c.gain >= AGENDA.residualMinGain && !c.units.some((k) => touched.has(k)));
	if (input.entry === "reinforce") {
		let left = M;
		for (const c of residualCands) if (c.minutes <= left + 1e-9 && audioOk(c)) { pushCand(c); left -= c.minutes; }
		return { ...base, frame: { thread: "keeping what you know", why: moves[0]?.why ?? "nothing is fading yet" }, moves, leftover: [], residual: { minutes: 0, byCourse: {} } };
	}

	// 0. Opening.
	let opening: Opening | undefined;
	let left = M;
	const nextAnchorWithin24h = input.courses.some((c) => c.anchors.some((a) => Date.parse(a.date) > now && Date.parse(a.date) - now <= DAY));
	if (firstContact) {
		const foundation = [...prerequisitesOf(input.units, anchor ? anchor.units : firstSessionUnits)].sort(byKeyAsc);
		const unsettled = foundation.filter((k) => (byKey.get(k)?.evidenceCount ?? 0) === 0 && (byKey.get(k)?.requires.length ?? 0) === 0 && !anchor?.units.includes(k));
		const held = input.units.filter((u) => u.can >= SELECTOR.readyCan && firstSessionUnits.some((k) => byKey.get(k)?.links.includes(u.key) || byKey.get(k)?.requires.includes(u.key))).map((u) => u.key).sort(byKeyAsc);
		const checkN = Math.min(AGENDA.checkMax, Math.floor(M / AGENDA.checkEveryMin));
		const checks = probeOrder(input.units, firstSessionUnits.filter((k) => (byKey.get(k)?.evidenceCount ?? 0) < 2), W, checkN);
		const orientMin = M < AGENDA.shortSessionMin ? Math.min(5, Math.max(2, M * 0.15)) : Math.min(5, Math.max(2, M * 0.08));
		opening = { kind: "first-contact", held, orientMin, openQuestion: true, ...(unsettled.length ? { foundationQuestions: unsettled } : {}), checks, ...(M > 60 && !input.assessed ? { entryProbe: true } : {}) };
		left -= orientMin;
	} else if (input.earlierSessions > 0) {
		const last = input.courses.find((c) => c.slug === (anchor?.course ?? input.units[0]?.course))?.lastSession[0];
		opening = { kind: "reentry", ...(last ? { warmup: last } : {}) };
		left -= Math.min(2, M * 0.1);
	}

	// 1. Must-haves.
	if (input.debrief && !spoken) {
		push("expedition", input.debrief.units, input.debrief.minutes, "the debrief of your last expedition is waiting");
		left -= input.debrief.minutes;
	}
	const nextSession = (slug: string) => Math.min(Infinity, ...(course(slug)?.anchors ?? []).map((a) => Date.parse(a.date)).filter((d) => d > now));
	for (const c of cands) {
		if (c.kind !== "retain" || !audioOk(c) || used.has(c.id)) continue;
		const u = byKey.get(c.units[0]!)!;
		if (!u.S || !u.holdFrom) continue;
		const due = Date.parse(u.holdFrom) + u.S * DAY; // R falls to 0.9 after S days
		if (due < nextSession(u.course) && c.minutes <= left) { pushCand(c); left -= c.minutes; }
	}

	// 2. Diagnostic budget (on first contact the opening's checks are this step).
	const known = anchor ? anchor.units.some((k) => (byKey.get(k)?.evidenceCount ?? 0) >= 2) : false;
	const share = known ? AGENDA.diagShareKnown : AGENDA.diagShare;
	const diagMax = Math.min(Math.floor((M * share) / AGENDA.probeMin), Math.floor(left / AGENDA.probeMin));
	const underEvidenced = input.units.filter((u) => u.evidenceCount < 2).map((u) => u.key);
	const suspected = input.units.filter((u) => u.issues.some((i) => i.status === "suspected")).map((u) => u.key).sort(byKeyAsc);
	const stale = [...anchorSet].filter((k) => (byKey.get(k)?.evidenceCount ?? 0) === 0 || now - Date.parse(byKey.get(k)!.lastAt) > AGENDA.staleDays * DAY);
	const pool = [...new Set([...underEvidenced, ...suspected, ...stale])];
	let probes: string[];
	if (firstContact) probes = opening?.checks ?? [];
	else {
		const first = suspected.slice(0, diagMax);
		const rest = probeOrder(input.units, pool.filter((k) => !first.includes(k)), W, Math.max(0, diagMax - first.length));
		probes = [...first, ...rest];
	}
	for (const k of probes.slice(0, firstContact ? probes.length : Math.max(0, diagMax))) {
		const u = byKey.get(k)!;
		const issue = u.issues.find((i) => i.status === "suspected");
		push("probe", [k], AGENDA.probeMin, issue ? `suspected: "${issue.text}"` : u.evidenceCount === 0 ? "no evidence yet" : "too little evidence to plan on");
		left -= AGENDA.probeMin;
	}

	// 5 (reserved first). Close: a tie when eligible and the session is long enough, then an end check from an older module.
	const long = M >= AGENDA.shortSessionMin;
	const tieCand = long && M >= AGENDA.tieMin ? cands.find((c) => c.kind === "tie" && !used.has(c.id)) : undefined;
	const reserve = (tieCand?.minutes ?? 0) + (long ? SELECTOR.retainMin : 0);

	// 3. Warm-up: up to 3 retain or bond moves (at most 4 minutes) near the core.
	const coreSeeds = anchor ? [...anchorSet] : cands.filter((c) => c.kind === "learn").slice(0, 3).flatMap((c) => c.units);
	const near = within(input.units, coreSeeds, 2);
	let warm = 0, warmN = 0;
	if (long) {
		for (const c of cands) {
			if (warmN >= AGENDA.warmupMax || !["retain", "bond"].includes(c.kind) || used.has(c.id) || !audioOk(c) || !c.units.every((k) => near.has(k))) continue;
			if (warm + c.minutes > AGENDA.warmupMin + 1e-9 || c.minutes > left - reserve) continue;
			pushCand(c); warm += c.minutes; warmN++; left -= c.minutes;
		}
	}

	// 4. Core.
	const coreMinutes = Math.max(0, left - reserve);
	let spent = 0, anchored = 0, sinceRetrieval = 0, learns = 0;
	const maxLearns = Math.max(1, Math.ceil((coreMinutes * AGENDA.learnPer25) / 25));
	const beyond = (c: Candidate) => c.units.every((k) => { const u = byKey.get(k); return !!u?.level && !!u.targetDepth && LEVELS.indexOf(u.level) >= LEVELS.indexOf(u.targetDepth); });
	const depthLeft = (c: Candidate) => c.units.every((k) => (input.person.depthBudgetLeftMin?.[byKey.get(k)?.course ?? ""] ?? 0) >= c.minutes);
	const eligible = (c: Candidate) => !used.has(c.id) && audioOk(c) && c.kind !== "tie" && !(beyond(c) && !depthLeft(c));
	const prereqOrder = (list: Candidate[]): Candidate[] => {
		// A prerequisite's move comes before its dependent's.
		const out: Candidate[] = [];
		const place = (c: Candidate) => {
			if (out.includes(c)) return;
			for (const q of c.units.flatMap((k) => byKey.get(k)?.requires ?? [])) { const qc = list.find((x) => x.units.includes(q) && x !== c); if (qc) place(qc); }
			out.push(c);
		};
		list.forEach(place);
		return out;
	};
	let prevUnits: string[] = [];
	const modOf = (c: Candidate) => c.units.map((k) => `${byKey.get(k)?.course}:${byKey.get(k)?.module ?? ""}`);
	while (spent < coreMinutes - 1e-9) {
		let pool2 = cands.filter((c) => eligible(c) && c.minutes <= coreMinutes - spent + 1e-9);
		// At least 60% of the core goes to the anchor's units and their prerequisites, while any of their moves remain.
		if (anchor && pool2.some(touchesAnchor)) pool2 = pool2.filter((c) => touchesAnchor(c) || spent - anchored + c.minutes <= (1 - AGENDA.anchorShare) * coreMinutes + 1e-9);
		if (pool2.length && learns >= maxLearns) pool2 = pool2.filter((c) => c.kind !== "learn");
		pool2 = pool2.filter((c) => c.kind !== "learn" || c.units.every((k) => (byKey.get(k)?.requires ?? []).every((q) => (byKey.get(q)?.can ?? 1) >= SELECTOR.readyCan)));
		// A retrieval comes at least every 10 minutes, preferably from another module or course.
		let pick: Candidate | undefined;
		if (sinceRetrieval >= AGENDA.retrievalEveryMin) {
			const retr = pool2.filter((c) => c.kind === "retain" || c.kind === "bond");
			pick = retr.find((c) => !modOf(c).some((m) => prevUnits.map((k) => `${byKey.get(k)?.course}:${byKey.get(k)?.module ?? ""}`).includes(m))) ?? retr[0];
		}
		if (!pick) pick = prereqOrder(pool2)[0] ?? undefined;
		if (!pick) break;
		pushCand(pick);
		spent += pick.minutes;
		if (touchesAnchor(pick)) anchored += pick.minutes;
		if (pick.kind === "learn") learns++;
		sinceRetrieval = pick.kind === "retain" || pick.kind === "bond" ? 0 : sinceRetrieval + pick.minutes;
		prevUnits = pick.units;
	}
	left -= spent;

	// 5. Close.
	if (tieCand && tieCand.minutes <= left + 1e-9) { pushCand(tieCand); left -= tieCand.minutes; }
	if (long) {
		const coreModules = new Set(moves.flatMap((m) => m.units.map((k) => byKey.get(k)?.module).filter(Boolean)));
		const older = cands
			.filter((c) => c.kind === "retain" && !used.has(c.id) && audioOk(c) && !coreModules.has(byKey.get(c.units[0]!)?.module))
			.sort((a, b) => (byKey.get(a.units[0]!)?.moduleIndex ?? 0) - (byKey.get(b.units[0]!)?.moduleIndex ?? 0) || b.priority - a.priority || byKeyAsc(a.id, b.id))[0];
		if (older && older.minutes <= left + 1e-9) { pushCand(older); left -= older.minutes; }
	}

	// 6. Leftover: the anchor's units not reached.
	const reached = new Set(moves.filter((m) => m.kind !== "probe").flatMap((m) => m.units));
	const needBy = anchor ? (anchor.relation === "ahead" ? anchor.date : anchor.next?.date) : undefined;
	const leftoverUnits = anchor ? [...anchorSet].filter((k) => !reached.has(k) && !(byKey.get(k)?.mastered)).sort(byKeyAsc) : [];
	const leftover: Leftover[] = leftoverUnits
		.map((k) => ({ k, c: cands.find((c) => c.id === `learn:${k}`) }))
		.sort((a, b) => (b.c?.priority ?? 0) - (a.c?.priority ?? 0) || byKeyAsc(a.k, b.k))
		.map(({ k, c }, i) => {
			const u = byKey.get(k)!;
			return { units: [k], topic: label(u), minutes: c?.minutes ?? learnMinutes(u, course(u.course)?.cpi ?? 1, undefined), rank: i + 1, ...(needBy ? { needBy } : {}) };
		});

	// 7. Residual: what nothing this session or the next two days touches.
	const reachedNow = new Set(moves.flatMap((m) => m.units));
	const byCourse: Record<string, number> = {};
	for (const c of residualCands) {
		if (c.units.some((k) => reachedNow.has(k))) continue;
		const slug = byKey.get(c.units[0]!)?.course ?? "";
		setOwn(byCourse, slug, (own(byCourse, slug) ?? 0) + c.minutes);
	}
	const residual = { minutes: sum(Object.values(byCourse)), byCourse };

	return { ...base, frame: frameOf(input, moves[0]), moves, leftover, residual, ...(opening ? { opening: withConflict(opening, input, leftover, nextAnchorWithin24h) } : {}) };
}

/** The conflict question: two goals only the person can weigh, and too few minutes for both. */
function withConflict(o: Opening, input: AgendaInput, leftover: readonly Leftover[], anchorTomorrow: boolean): Opening {
	if (o.kind !== "first-contact" || !leftover.length) return o;
	const frameFirst = anchorTomorrow && !input.courseHasFrame;
	if (!frameFirst && !input.gradedDueSoon) return o;
	const options: [string, string] = frameFirst
		? ["the big picture of the course now", `the details of ${leftover[0]!.topic}`]
		: ["the big picture now", `the detail the graded work needs: ${leftover[0]!.topic}`];
	return { ...o, conflict: { options, default: options[0] } };
}

function frameOf(input: AgendaInput, first: Move | undefined): Agenda["frame"] {
	const a = input.anchor;
	const thread = a ? `${a.kind} ${a.id} (${a.relation})` : first ? first.units.map((k) => input.units.find((u) => u.key === k)?.name ?? k).join(", ") : "where you left off";
	return { thread, why: first?.why ?? (a ? `${a.kind} ${a.id} is ${a.relation === "ahead" ? "coming up" : a.relation}` : "nothing is pressing") };
}
