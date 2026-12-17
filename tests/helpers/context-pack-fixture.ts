/**
 * The semester memory fixture as context-pack input: the gold concept list and its prerequisite pairs
 * (tests/fixtures/semester-gold) as the graph, plus the hand-written learner memory beside them.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { PackConcept, PackNote } from "../../src/core/context-pack.ts";

const FIX = path.join(import.meta.dirname, "..", "fixtures");
const read = (...p: string[]) => JSON.parse(fs.readFileSync(path.join(FIX, ...p), "utf8"));

export const NOW = new Date("2026-11-05T12:00:00Z");
const day = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString();

export function semesterMemory() {
	const mem = read("context-pack", "memory.json");
	const gold = read("semester-gold", "concepts.json") as { real: string[] };
	const pre = read("semester-gold", "prerequisites.json") as { positive: [string, string][] };
	const stats = new Set<string>(mem.stats);
	const controlAt = gold.real.indexOf(mem.controlFrom);
	const folderOf = (name: string, i: number) => (i >= controlAt ? "reglerteknik" : stats.has(name) ? "probability-and-statistics" : "machine-learning");
	const concepts = new Map<string, PackConcept>();
	const add = (name: string, folder: string) => {
		if (!concepts.has(name)) concepts.set(name, { name, state: mem.states[name] ?? "planned", folders: mem.folders[name] ?? [folder], links: [] });
	};
	gold.real.forEach((name, i) => add(name, folderOf(name, i)));
	for (const e of mem.extra) add(e.name, e.folder);
	const link = (a: string, b: string, how: string, type: string, source: string, strength?: number) => {
		const x = concepts.get(a), y = concepts.get(b);
		if (!x || !y) throw new Error(`fixture link names an unknown concept: ${a} / ${b}`);
		const role = (selfIsA: boolean) => (type === "prerequisite" ? (selfIsA ? "leads-to" : "needs") : type);
		x.links.push({ other: b, how, type: type as never, role: role(true), source: source as never, ...(strength !== undefined ? { strength } : {}) });
		y.links.push({ other: a, how, type: type as never, role: role(false), source: source as never, ...(strength !== undefined ? { strength } : {}) });
	};
	for (const [a, b] of pre.positive) if (concepts.has(a) && concepts.has(b)) link(a, b, "", "prerequisite", "text", 0.7);
	for (const l of mem.weakText) link(l.a, l.b, l.how, l.type, "text", l.strength);
	for (const l of mem.written) link(l.a, l.b, l.how, l.type, l.source);
	for (const [name, r] of Object.entries(mem.reviews as Record<string, { dueDaysAgo: number; lapses: number }>)) {
		const c = concepts.get(name);
		if (c) c.review = { due: day(r.dueDaysAgo), lapses: r.lapses };
	}
	const notes: PackNote[] = (mem.notes as ({ daysAgo: number } & Omit<PackNote, "at">)[]).map(({ daysAgo, ...rest }) => ({ ...rest, at: day(daysAgo) }));
	return { concepts: [...concepts.values()], notes, folderTitles: mem.titles as Record<string, string> };
}
