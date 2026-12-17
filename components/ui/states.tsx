import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** Loading: placeholder rows with the shape of what is coming (no "Loading…" text, no layout jump). */
export function SkeletonRows({ rows = 3, className, label = "Loading" }: { rows?: number; className?: string; label?: string }) {
	return (
		<div role="status" aria-label={label} className={cn("flex flex-col gap-3", className)} data-testid="skeleton-rows">
			{Array.from({ length: rows }, (_, i) => (
				<div key={i} className="h-4 animate-pulse rounded bg-accent/60" style={{ width: `${92 - ((i * 17) % 40)}%` }} />
			))}
		</div>
	);
}

/** Empty: one plain sentence and at most one action. */
export function EmptyState({ children, action }: { children: ReactNode; action?: { label: string; onClick: () => void } }) {
	return (
		<div className="flex flex-col items-start gap-3" data-testid="empty-state">
			<p className="lh-copy text-muted-foreground">{children}</p>
			{action && <Button variant="secondary" size="sm" onClick={action.onClick}>{action.label}</Button>}
		</div>
	);
}

/** Error: what happened, in plain words, plus a retry. */
export function ErrorState({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
	return (
		<div role="alert" className="flex flex-col items-start gap-3 rounded-lg border border-destructive/40 p-4" data-testid="error-state">
			<p className="lh-copy">{children}</p>
			{onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>}
		</div>
	);
}
