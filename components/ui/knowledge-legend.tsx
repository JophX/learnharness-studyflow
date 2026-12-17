import { cn } from "@/lib/utils";
import { STATE_DOT } from "@/components/concept-panel";

const ITEMS = [
	["planned", "not studied yet"],
	["learning", "learning"],
	["shaky", "shaky"],
	["solid", "solid"],
] as const;

/** The one key to the knowledge colours; the same four meanings the concept map uses. Show it wherever the dots appear. */
export function KnowledgeLegend({ className }: { className?: string }) {
	return (
		<ul className={cn("lh-meta flex flex-wrap items-center gap-x-4 gap-y-1", className)} data-testid="knowledge-legend">
			{ITEMS.map(([state, word]) => (
				<li key={state} className="flex items-center gap-1.5">
					<span className={cn("inline-block size-2 rounded-full", STATE_DOT[state])} />
					{word}
				</li>
			))}
		</ul>
	);
}
