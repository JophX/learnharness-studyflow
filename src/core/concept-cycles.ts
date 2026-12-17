/**
 * Loops in "needs" links. A concept that needs another that needs it back cannot be learned in order, so the map shows
 * such a strongly connected group as one "learned together" node, and a new prerequisite that would close a loop is
 * reported when it is written (store/concepts.ts addLink) instead of being stored silently.
 */

/** Tarjan's strongly connected components (iterative, so a long chain cannot overflow the stack). Every item is in exactly one component; a lone item is a component of one. */
export function stronglyConnected<T>(items: readonly T[], next: (x: T) => Iterable<T>): T[][] {
	const index = new Map<T, number>(), low = new Map<T, number>(), onStack = new Set<T>(), stack: T[] = [], out: T[][] = [];
	let counter = 0;
	for (const root of items) {
		if (index.has(root)) continue;
		const work: { v: T; it: Iterator<T> }[] = [];
		const open = (v: T) => { index.set(v, counter); low.set(v, counter); counter++; stack.push(v); onStack.add(v); work.push({ v, it: next(v)[Symbol.iterator]() }); };
		open(root);
		while (work.length) {
			const top = work[work.length - 1]!, step = top.it.next();
			if (!step.done) {
				const w = step.value;
				if (!index.has(w)) open(w);
				else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
				continue;
			}
			work.pop();
			const parent = work[work.length - 1];
			if (parent) low.set(parent.v, Math.min(low.get(parent.v)!, low.get(top.v)!));
			if (low.get(top.v) === index.get(top.v)) {
				const comp: T[] = [];
				let w: T;
				do { w = stack.pop()!; onStack.delete(w); comp.push(w); } while (w !== top.v);
				out.push(comp.reverse());
			}
		}
	}
	return out;
}

/** The groups of two or more that need each other, from directed prerequisite pairs (a comes before b). */
export function prerequisiteLoops(pairs: readonly { a: string; b: string }[]): string[][] {
	const out = new Map<string, string[]>(), ids = new Set<string>();
	for (const p of pairs) { (out.get(p.a) ?? out.set(p.a, []).get(p.a)!).push(p.b); ids.add(p.a); ids.add(p.b); }
	return stronglyConnected([...ids], (x) => out.get(x) ?? []).filter((c) => c.length > 1);
}

/**
 * Would "a comes before b" close a loop with the prerequisites already known? Returns the loop as names, starting at b and
 * ending at a (b needs ... needs a, and now a would need b back), or null when the new link is fine.
 */
export function prerequisiteCycle(existing: readonly { a: string; b: string }[], a: string, b: string): string[] | null {
	if (a === b) return [a];
	const out = new Map<string, string[]>();
	for (const p of existing) (out.get(p.a) ?? out.set(p.a, []).get(p.a)!).push(p.b);
	// Walk forward from b along "comes before": reaching a means a already comes after b.
	const from = new Map<string, string | null>([[b, null]]), q = [b];
	while (q.length) {
		const x = q.shift()!;
		if (x === a) { const path: string[] = []; for (let c: string | null = x; c !== null; c = from.get(c) ?? null) path.push(c); return path.reverse(); }
		for (const y of out.get(x) ?? []) if (!from.has(y)) { from.set(y, x); q.push(y); }
	}
	return null;
}
