import type { ConceptSummary } from "@/src/core";

export const READY_ORDER = ["solid", "learning", "shaky", "planned"] as const;
export const READY_BAR: Record<(typeof READY_ORDER)[number], string> = { solid: "bg-know-solid", learning: "bg-know-learning/35", shaky: "bg-know-shaky", planned: "bg-know-none/25" };

export function readinessCount(concepts: readonly Pick<ConceptSummary, "state">[]): Record<(typeof READY_ORDER)[number], number> {
	return Object.fromEntries(READY_ORDER.map((k) => [k, concepts.filter((c) => c.state === k).length])) as Record<(typeof READY_ORDER)[number], number>;
}

/** In-progress reads as unfinished: a pale striped segment, never a solid fill, so 0 solid never looks full. */
const STRIPES = { backgroundImage: "repeating-linear-gradient(135deg, var(--know-learning) 0 2px, transparent 2px 5px)" } as const;

/** A course's concepts as one bar: solid, learning, shaky, not studied. */
export function ReadinessBar({ concepts, className = "h-1.5" }: { concepts: readonly Pick<ConceptSummary, "state">[]; className?: string }) {
	const n = concepts.length;
	const count = readinessCount(concepts);
	return (
		<div className={`flex w-full overflow-hidden rounded-full bg-muted ${className}`} role="img" aria-label={`${count.solid} of ${n} concepts solid, ${count.learning} learning`}>
			{n > 0 && READY_ORDER.map((k) => (count[k] ? <span key={k} className={READY_BAR[k]} style={{ width: `${(count[k] / n) * 100}%`, ...(k === "learning" ? STRIPES : {}) }} /> : null))}
		</div>
	);
}
