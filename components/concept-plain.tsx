import type { ConceptSummary } from "@/src/core";

/** The one-line meaning of a concept, built only from what the documents say. What it needs and opens is listed once, by the panel. */

const firstSentence = (text: string, max = 240) => {
	const t = text.replace(/\s+/g, " ").trim();
	const cut = /^(.{20,}?[.!?])(\s|$)/.exec(t)?.[1] ?? t;
	return cut.length > max ? `${cut.slice(0, max).trimEnd()}…` : cut;
};

export function ConceptPlain({ definition, definedIn, gloss, line, loading }: {
	/** The personal line is still being fetched/written: say nothing about the documents yet. */
	loading?: boolean;
	concept?: ConceptSummary;
	definition?: string;
	definedIn?: string;
	/** The model's one-line gloss, shown when the documents have no defining sentence. */
	gloss?: string;
	/** The personal line (what it is and why it matters for this learner's exam), written from their course material; it replaces the generic account when there is one. */
	line?: string;
}) {
	return (
		<div className="font-prose text-[0.95rem] leading-snug" data-testid="concept-plain">
			<p data-testid="concept-plain-what">
				{line
					? <span data-testid="concept-line">{line}</span>
					: loading ? <span className="inline-block h-4 w-2/3 animate-pulse rounded bg-muted align-middle" data-testid="concept-plain-loading" />
					: definition
					? <>{firstSentence(definition)}{definedIn ? <span className="text-xs text-muted-foreground"> ({definedIn})</span> : null}</>
					: gloss ? firstSentence(gloss)
					: <span className="text-muted-foreground">Your documents do not define this term in a sentence of its own.</span>}
			</p>
		</div>
	);
}

const HOP_VERB: Record<string, string> = {
	needs: "needs", "leads-to": "leads on to", uses: "uses", "used-for": "is used for",
	"part-of": "is part of", "has-part": "is made of", "same-as": "is the same idea as",
	contrast: "is easy to mix up with", related: "comes up together with",
};

/** One route step as a sentence: "Parameter needs Function: <why>". */
export function plainHop(h: { from: string; to: string; role: string; how: string; evidence?: string }): string {
	const verb = h.evidence === "statistical" ? "is often used together with" : (HOP_VERB[h.role] ?? "is linked to");
	return `${h.from} ${verb} ${h.to}${h.how ? `: ${h.how}` : "."}`;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The Concepts page header in plain words: how many ideas, how many turn up in several courses, how many links join courses. */
export function constellationSummary(s: { concepts: number; shared: number; cross: number }): string {
	const parts = [n(s.concepts, "idea", "ideas")];
	if (s.shared > 0) parts.push(`${s.shared} in more than one course`);
	if (s.cross > 0) parts.push(n(s.cross, "link between courses", "links between courses"));
	return parts.join(" · ");
}

/**
 * How the names in a list read: an idea taught in several courses is stored as "name (course)", but the course is already
 * said beside it, so the suffix goes. Only when two names in the list would then be the same does the course title stay
 * (never the internal slug).
 */
export function linkLabeller(names: readonly string[], courseTitles: Readonly<Record<string, string>>): (name: string) => string {
	const split = (l: string): { base: string; course: string } | null => {
		const m = /^(.*\S) \(([^()]+)\)$/.exec(l);
		const slug = m?.[2]?.toLowerCase();
		const key = slug && Object.keys(courseTitles).find((k) => k.toLowerCase() === slug);
		return m && key ? { base: m[1]!, course: courseTitles[key]! } : null;
	};
	const count = new Map<string, number>();
	for (const l of names) { const b = split(l)?.base ?? l; count.set(b, (count.get(b) ?? 0) + 1); }
	return (l) => {
		const sp = split(l);
		if (!sp) return l;
		return (count.get(sp.base) ?? 0) <= 1 ? sp.base : `${sp.base} (${sp.course})`;
	};
}
