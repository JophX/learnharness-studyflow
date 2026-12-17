/**
 * C07: the exam blueprint (DESIGN 5.2), aggregated by code from skill-tagged exam items. An item's points are split
 * equally between its skills. Gives each skill its share of the exam points across the years (its exam weight), the
 * recurring templates (skills on most exams), and the grade ladder: for each grade, the heaviest skills that, taken
 * together, cover the points that grade needs on a typical exam. Pure.
 */

export interface BlueprintItem {
	points: number;
	skills: readonly string[];
}
export interface BlueprintExam {
	id: string;
	/** The exam's total points; the items' sum when left out. */
	total?: number;
	items: readonly BlueprintItem[];
}

export interface SkillWeight {
	skill: string;
	/** Points over all exams. */
	points: number;
	/** Points on a typical exam. */
	avgPoints: number;
	/** Share of all exam points, 0 to 1. */
	share: number;
	/** On how many exams the skill appears. */
	exams: number;
}
export interface LadderTier {
	grade: string;
	/** Points the grade needs. */
	points: number;
	/** The skills this grade adds to those of the grades below. */
	skills: string[];
	/** Points on a typical exam that the skills so far cover. */
	cumulative: number;
	/** cumulative / typical total. */
	share: number;
	/** The tagged skills cover the points this grade needs. */
	reachable: boolean;
}
export interface Blueprint {
	exams: number;
	totalPoints: number;
	/** Typical exam total. */
	avgTotal: number;
	untaggedShare: number;
	skills: SkillWeight[];
	recurring: SkillWeight[];
	ladder: LadderTier[];
}

const EPS = 1e-9;
const byWeight = (a: SkillWeight, b: SkillWeight) => (Math.abs(b.points - a.points) > EPS ? b.points - a.points : a.skill.localeCompare(b.skill, "en", { sensitivity: "base" }));

/** A skill that is on at least this many of n exams recurs: 60%, and never fewer than two. */
export const recurrenceThreshold = (n: number): number => Math.max(2, Math.ceil(0.6 * n - EPS));

export function computeBlueprint(exams: readonly BlueprintExam[], thresholds: Record<string, number> = {}): Blueprint {
	const points = new Map<string, number>();
	const onExams = new Map<string, number>();
	let totalPoints = 0;
	let untagged = 0;
	for (const e of exams) {
		totalPoints += e.total ?? e.items.reduce((a, i) => a + i.points, 0);
		const seen = new Set<string>();
		for (const item of e.items) {
			const skills = [...new Set(item.skills)];
			if (!skills.length) { untagged += item.points; continue; }
			for (const s of skills) {
				points.set(s, (points.get(s) ?? 0) + item.points / skills.length);
				seen.add(s);
			}
		}
		for (const s of seen) onExams.set(s, (onExams.get(s) ?? 0) + 1);
	}
	const n = exams.length;
	const avgTotal = n ? totalPoints / n : 0;
	const skills: SkillWeight[] = [...points].map(([skill, p]) => ({ skill, points: p, avgPoints: p / n, share: totalPoints ? p / totalPoints : 0, exams: onExams.get(skill) ?? 0 })).sort(byWeight);
	const need = recurrenceThreshold(n);
	const recurring = n < 2 ? [] : skills.filter((s) => s.exams >= need);

	const ladder: LadderTier[] = [];
	let next = 0;
	let cumulative = 0;
	for (const [grade, needed] of Object.entries(thresholds).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))) {
		const added: string[] = [];
		while (cumulative < needed - EPS && next < skills.length) {
			cumulative += skills[next]!.avgPoints;
			added.push(skills[next]!.skill);
			next++;
		}
		ladder.push({ grade, points: needed, skills: added, cumulative, share: avgTotal ? cumulative / avgTotal : 0, reachable: cumulative >= needed - EPS });
	}
	return { exams: n, totalPoints, avgTotal, untaggedShare: totalPoints ? untagged / totalPoints : 0, skills, recurring, ladder };
}
