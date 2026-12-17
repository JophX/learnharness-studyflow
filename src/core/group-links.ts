/**
 * Which group-to-group connections are worth drawing. A raw link count mostly measures group size (two big groups always share
 * many links), so each pair is scored by lift: its links divided by what the groups' sizes alone predict (the configuration model:
 * degree(a) * degree(b) / 2L). Only pairs clearly above that baseline survive, and each group keeps at most a few.
 */
export interface GroupPair { a: string; b: string; n: number }
export interface KeptPair extends GroupPair { /** Observed links over expected links; 1 is what sizes predict. */ lift: number; /** 0..1 strength among the kept pairs, for width and opacity. */ w: number }

export function keepByLift(pairs: readonly GroupPair[], degree: ReadonlyMap<string, number>, total: number, opts: { minLinks?: number; minLift?: number; perGroup?: number } = {}): KeptPair[] {
	const { minLinks = 3, minLift = 2, perGroup = 3 } = opts;
	const scored = pairs
		.filter((p) => p.n >= minLinks && total > 0)
		.map((p) => ({ ...p, lift: p.n / Math.max(1e-9, ((degree.get(p.a) ?? 0) * (degree.get(p.b) ?? 0)) / (2 * total)) }))
		.filter((p) => p.lift >= minLift)
		.sort((x, y) => y.lift * Math.log1p(y.n) - x.lift * Math.log1p(x.n));
	const used = new Map<string, number>(), kept: KeptPair[] = [];
	for (const p of scored) {
		if ((used.get(p.a) ?? 0) >= perGroup || (used.get(p.b) ?? 0) >= perGroup) continue;
		used.set(p.a, (used.get(p.a) ?? 0) + 1); used.set(p.b, (used.get(p.b) ?? 0) + 1);
		kept.push({ ...p, w: 0 });
	}
	const top = Math.max(1e-9, ...kept.map((p) => p.lift * Math.log1p(p.n)));
	for (const p of kept) p.w = Math.min(1, (p.lift * Math.log1p(p.n)) / top);
	return kept;
}
