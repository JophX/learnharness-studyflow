import * as React from "react";
import { cn } from "@/lib/utils";
import type { ConceptSummary } from "@/src/core";
import { STATE_DOT, STATE_WORD } from "@/components/concept-panel";

/** One chip for everything pill-shaped: course codes, concept names, filters. `state` adds the shared knowledge dot (X8). */
export function Chip({
	state,
	selected = false,
	className,
	children,
	...props
}: React.ComponentProps<"span"> & { state?: ConceptSummary["state"]; selected?: boolean }) {
	return (
		<span
			data-slot="chip"
			data-selected={selected || undefined}
			className={cn(
				"inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 font-prose text-xs text-foreground/90",
				selected && "border-foreground bg-foreground text-background",
				className,
			)}
			{...props}
		>
			{state && <span aria-label={STATE_WORD[state]} className={cn("size-2 shrink-0 rounded-full", STATE_DOT[state])} />}
			{children}
		</span>
	);
}
