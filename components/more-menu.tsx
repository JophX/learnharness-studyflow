"use client";

import { useRef, useState, type ReactNode } from "react";
import { MoreHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePopoverDismiss } from "@/components/popover-dismiss";

export interface MoreItem {
	label: string;
	onSelect: () => void;
	testid?: string;
	title?: string;
	disabled?: boolean;
	danger?: boolean;
	icon?: ReactNode;
}

/** One quiet menu for the secondary actions of a section or page. Opens below its button, closes on outside click, Escape or a choice. */
export function MoreMenu({ items, label = "More", iconOnly = false, testid, align = "right" }: { items: MoreItem[]; label?: string; iconOnly?: boolean; testid?: string; align?: "left" | "right" }) {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	usePopoverDismiss(root, open, () => setOpen(false));
	if (!items.length) return null;
	return (
		<div ref={root} className="relative">
			<Button type="button" variant={iconOnly ? "ghost" : "outline"} size={iconOnly ? "icon-sm" : "xs"} aria-haspopup="menu" aria-expanded={open} aria-label={iconOnly ? label : undefined} data-testid={testid} onClick={() => setOpen((o) => !o)}>
				{iconOnly ? <MoreHorizontalIcon className="size-4" /> : <>{label}<MoreHorizontalIcon className="size-3.5" /></>}
			</Button>
			{open && (
				<div role="menu" className={`absolute top-full z-30 mt-1 flex w-max max-w-[min(18rem,calc(100vw-2rem))] flex-col rounded-lg border bg-popover p-1 text-popover-foreground shadow-md ${align === "right" ? "right-0" : "left-0"}`}>
					{items.map((it) => (
						<button
							key={it.label}
							type="button"
							role="menuitem"
							disabled={it.disabled}
							title={it.title}
							data-testid={it.testid}
							onClick={() => { setOpen(false); it.onSelect(); }}
							className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-50 ${it.danger ? "text-destructive" : ""}`}
						>
							{it.icon}{it.label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
