import assert from "node:assert/strict";
import { it } from "node:test";
import { keepByLift } from "../src/core/group-links.ts";

it("keeps only pairs clearly above what sizes predict, a few per group", () => {
	const groups = Array.from({ length: 10 }, (_, i) => `g${i}`);
	const pairs: { a: string; b: string; n: number }[] = [];
	for (let i = 0; i < 10; i++) for (let j = i + 1; j < 10; j++) pairs.push({ a: groups[i]!, b: groups[j]!, n: 5 });
	pairs.push({ a: "g0", b: "g1", n: 60 }, { a: "g2", b: "g3", n: 40 });
	const merged = new Map<string, { a: string; b: string; n: number }>();
	for (const p of pairs) { const k = p.a + p.b; const m = merged.get(k); if (m) m.n += p.n; else merged.set(k, { ...p }); }
	const degree = new Map(groups.map((g) => [g, 0]));
	let total = 0;
	for (const p of merged.values()) { degree.set(p.a, degree.get(p.a)! + p.n); degree.set(p.b, degree.get(p.b)! + p.n); total += p.n; }
	const kept = keepByLift([...merged.values()], degree, total);
	assert.ok(kept.length >= 2 && kept.length <= 6, `kept ${kept.length}`);
	assert.ok(kept.some((k) => k.a === "g0" && k.b === "g1"));
	const per = new Map<string, number>();
	for (const k of kept) for (const g of [k.a, k.b]) per.set(g, (per.get(g) ?? 0) + 1);
	assert.ok([...per.values()].every((n) => n <= 3));
	const t = performance.now();
	for (let i = 0; i < 200; i++) keepByLift([...merged.values()], degree, total);
	assert.ok(performance.now() - t < 500);
});
