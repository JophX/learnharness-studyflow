/**
 * Trust, but probe (user feedback, 7 Nov 2026): a self-report is a CLAIM, never evidence. Two quantities per skill are kept
 * apart, and the app can say which it is looking at:
 *   claimed: what the learner said they know (latest self-report row and when);
 *   shown:   BKT p from evidence only (Corbett and Anderson 1994; claims are skipped by traceSkill).
 * A large claimed - shown gap is "claimed, not yet shown": a reason to probe it, quietly, inside the work. Never to deny it.
 *
 * How far to trust THIS learner's claims is learned. Prior: SELF_R = 0.39, the mean correlation between self-assessment
 * and performance (Falchikov and Boud 1989). Each pair (a claim, the first real answer after it) updates a Beta posterior
 * over P(first answer right | claimed), with the prior as pseudo-counts, weighted by how strongly the claim was made.
 * That probability is mapped back to a shrink factor by undoing the answer noise (slip, guess): P(right) = r (1 - slip) + (1 - r) guess.
 * With no pairs the factor is exactly SELF_R. Over-claimers drift down, honest claimers up; the cap keeps a claim from
 * ever reaching HELD alone (0.15 + 0.8 x 0.7 = 0.71 < 0.85), and isHeld still demands the unit's own evidence.
 */
import { BKT, isClaim, traceSkill, type Evidence } from "./bkt.ts";
import { movesP } from "./learner-basis.ts";
import { SELF_R } from "./know-check.ts";

/** What a claim's level says, as a probability the skill is held (the same scale as CLAIMED in know-check.ts). */
export const CLAIM_LEVEL: Record<string, number> = { recall: 0.3, explain: 0.7, apply: 0.85 };
/** Pseudo-observations behind the prior, in claim-weight units: about six typical claims. */
export const PRIOR_STRENGTH = 2;
export const RELIABILITY_MIN = 0.05;
export const RELIABILITY_MAX = 0.8;
/** Smallest claimed - shown (or shown - claimed) that counts as a gap. */
export const GAP_MIN = 0.25;
export const PROBE_MAX = 3;

/** The level a claim row states: a "new to me" row is 0, a shaky one is a low claim, else by its level. */
export function claimLevel(e: Pick<Evidence, "correct" | "level" | "issue">): number {
	if (e.issue || !e.correct) return e.level ? CLAIM_LEVEL.recall! : 0;
	return CLAIM_LEVEL[e.level ?? "explain"] ?? CLAIM_LEVEL.explain!;
}

export interface ClaimPair { claimed: number; right: boolean }

/** The prior belief a claim of this level gives, at reliability r: base + r x (claimed - base), the same line as markPrior. */
export const claimPrior = (claimed: number, r: number, base: number = BKT.prior): number => Math.min(1, Math.max(0, base + r * (claimed - base)));

/**
 * The shrink factor for this learner: SELF_R until their own pairs say otherwise. A grid posterior over r with a Beta prior
 * (mean = prior, pseudo-count `strength`) and the BKT likelihood of each first answer: a claim at level x implies the skill is
 * held with probability claimPrior(x, r), and the answer is right with that x (1 - slip) + the rest x guess. A slip or a lucky
 * guess is therefore weighed as such, not scored as a flat hit or miss. Posterior mean, capped.
 */
export function reliabilityFrom(pairs: readonly ClaimPair[], prior = SELF_R, strength = PRIOR_STRENGTH): number {
	if (!pairs.length) return prior;
	const g = BKT.guess.free;
	const a = Math.max(prior * strength, 1e-3), b = Math.max((1 - prior) * strength, 1e-3);
	const N = 200;
	let wsum = 0, rsum = 0;
	for (let i = 1; i < N; i++) {
		const r = i / N;
		let ll = (a - 1) * Math.log(r) + (b - 1) * Math.log(1 - r);
		for (const p of pairs) {
			const pi = claimPrior(p.claimed, r);
			const pr = pi * (1 - BKT.slip) + (1 - pi) * g;
			ll += Math.log(p.right ? pr : 1 - pr);
		}
		const w = Math.exp(ll);
		wsum += w; rsum += w * r;
	}
	return Math.min(RELIABILITY_MAX, Math.max(RELIABILITY_MIN, rsum / wsum));
}

export type GapKind = "claimed-not-shown" | "shown-not-claimed" | "none";
export interface KnowledgeView {
	claimed?: { level: number; at: string };
	/** BKT p from evidence only, from the plain prior: a claim never moves it. */
	shown: number;
	/** The fused estimate: the claim as a prior at this learner's reliability, then the evidence by BKT. What to teach and probe is chosen on this; "held" is still gated on evidence. */
	belief: number;
	/** Real observations (claims excluded). */
	evidence: number;
	gap: { kind: GapKind; size: number };
}

/**
 * The two quantities and the gap between them. claimed-not-shown: claimed - shown >= GAP_MIN, its size halved for every
 * wrong answer already seen (a claim the evidence has contradicted is known, not in need of a probe). shown-not-claimed:
 * the evidence is clearly above what they said (two or more answers), which is modesty, never a reason to probe.
 */
export function knowledgeView(skill: { evidence: readonly Evidence[] }, reliability = SELF_R): KnowledgeView {
	const real = skill.evidence.filter(movesP);
	const claims = skill.evidence.filter(isClaim);
	const last = claims[claims.length - 1];
	const shown = traceSkill(BKT.prior, skill.evidence).p;
	const claimed = last ? { level: claimLevel(last), at: last.at } : undefined;
	let gap: KnowledgeView["gap"] = { kind: "none", size: 0 };
	if (claimed) {
		const diff = claimed.level - shown;
		if (diff >= GAP_MIN) gap = { kind: "claimed-not-shown", size: diff * 0.5 ** real.filter((e) => !e.correct || e.hinted).length };
		else if (-diff >= GAP_MIN && real.length >= 2) gap = { kind: "shown-not-claimed", size: -diff };
	}
	const belief = traceSkill(claimed ? claimPrior(claimed.level, reliability) : BKT.prior, skill.evidence).p;
	return { ...(claimed ? { claimed } : {}), shown, belief, evidence: real.length, gap };
}

export interface ProbeCandidate { id: string; name: string; view: KnowledgeView }

/**
 * The silent-probe queue for one session: the skills with the largest "claimed, not yet shown" gap, at most PROBE_MAX,
 * among those the session touches (its units and their prerequisites). Never one already probed this session.
 */
export function probeQueue(cands: readonly ProbeCandidate[], opts: { relevant?: ReadonlySet<string>; max?: number; probed?: ReadonlySet<string> } = {}): ProbeCandidate[] {
	return cands
		.filter((c) => c.view.gap.kind === "claimed-not-shown" && (!opts.relevant || opts.relevant.has(c.id)) && !opts.probed?.has(c.id))
		.sort((a, b) => b.view.gap.size - a.view.gap.size || a.id.localeCompare(b.id))
		.slice(0, opts.max ?? PROBE_MAX);
}

/** The brief line the teacher reads; empty when nothing is claimed beyond what is shown. */
export function claimedLine(names: readonly string[]): string {
	return names.length ? `Claimed, not yet shown: ${names.join(", ")}.` : "";
}

/**
 * Pairs (claim, first real answer after it) from time-ordered rows of one skill. A later claim starts a new pair. The answer must
 * be a judged one (shown, core/learner-basis.ts) of at least half weight, and later than the claim: a self-graded card, a note's
 * verdict written in the same moment as the claim, or a pass outside the app is no test of what they said.
 */
export function claimPairs(evidence: readonly (Pick<Evidence, "source" | "correct" | "hinted" | "level" | "issue" | "weight"> & Partial<Pick<Evidence, "at" | "item" | "basis">>)[]): ClaimPair[] {
	const out: ClaimPair[] = [];
	let open: { level: number; at?: string } | undefined;
	for (const e of evidence) {
		if (isClaim(e)) { open = { level: claimLevel(e as Pick<Evidence, "correct" | "level" | "issue">), ...(e.at ? { at: e.at } : {}) }; continue; }
		if (open === undefined || e.weight < 0.5 || !movesP(e)) continue;
		if (open.at && e.at && e.at <= open.at) continue;
		out.push({ claimed: open.level, right: e.correct && !e.hinted });
		open = undefined;
	}
	return out;
}

/** The words for a claimed level, the learner's own scale ("new to me" is 0). */
export function saidWords(level: number): string {
	if (level >= CLAIM_LEVEL.apply!) return "can use it";
	if (level >= CLAIM_LEVEL.explain!) return "can explain it";
	if (level > 0) return "heard of it";
	return "new to me";
}

/**
 * One area's two quiet lines from its units' knowledgeView: what they said (the claim, left as said) and what has been shown
 * (evidence only). "Shown" never reads a claim; a claim without evidence is "nothing yet".
 */
export function areaLines(views: readonly KnowledgeView[]): { said: string; shown: string } {
	const claims = views.flatMap((v) => (v.claimed ? [v.claimed.level] : []));
	const said = claims.length ? saidWords(claims.reduce((a, b) => a + b, 0) / claims.length) : "nothing said yet";
	const seen = views.filter((v) => v.evidence > 0);
	const n = seen.reduce((a, v) => a + v.evidence, 0);
	if (!n) return { said, shown: "nothing yet" };
	const p = seen.reduce((a, v) => a + v.shown, 0) / seen.length;
	return { said, shown: `${n} ${n === 1 ? "answer" : "answers"}, ${p >= 0.7 ? "going well" : p < 0.4 ? "shaky so far" : "mixed"}` };
}
