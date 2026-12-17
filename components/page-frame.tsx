"use client";

/**
 * THE PAGE FRAME (design pass, review B X1/X2): one shell for every page that is not the lesson chat or the
 * concept map. The AppShell content area is the single scroll container, so this frame scrolls inside it and
 * the sidebar never moves. Title, subtitle and content share one left edge, with the same gutters on every page.
 */

import type { ReactNode } from "react";
import { useSidebar } from "@/components/sidebar";
import { TopBar } from "@/components/top-bar";

/** Prose and forms stay at a reading measure; structured pages use the wide cap. */
/** The reading column is centred in the content area, so every page (Today, a course, Saved, Profile, Search) starts on the same line. */
const WIDTH = { read: "mx-auto max-w-read", page: "max-w-page" } as const;

/** Two-column pattern for structured pages at 3xl (1900px+): work on the left, a rail on the right. */
export const PAGE_COLUMNS = "grid grid-cols-1 gap-10 3xl:grid-cols-[minmax(0,56rem)_minmax(24rem,1fr)]";

export function PageFrame({
	title,
	subtitle,
	actions,
	width = "read",
	testid,
	bare,
	children,
}: {
	title: string;
	subtitle?: ReactNode;
	/** Right end of the top bar. */
	actions?: ReactNode;
	width?: keyof typeof WIDTH;
	testid?: string;
	/** The page draws its own heading inside its column (the course page); the frame keeps the bar, the gutters and the scroll. */
	bare?: boolean;
	children: ReactNode;
}) {
	// The bar holds the sidebar reopen and any actions; with the sidebar open and no actions it is an empty strip, so it is not drawn.
	const { open, ready } = useSidebar();
	const barClass = actions ? "" : ready ? (open ? "hidden" : "") : "hidden in-[html[data-sidebar=closed]]:block";
	return (
		<div className="@container flex min-h-full flex-col" data-testid={testid}>
			<div className={`sticky top-0 z-10 bg-background ${barClass}`}>
				<TopBar>
					{actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
				</TopBar>
			</div>
			<div className={`w-full flex-1 px-4 pb-24 pt-14 sm:px-8 ${WIDTH[width]}`}>
				{!bare && (
					<header className="mb-8">
						<h1 className="lh-title">{title}</h1>
						{subtitle && <p className="lh-lede mt-3 max-w-[60ch]">{subtitle}</p>}
					</header>
				)}
				{children}
			</div>
		</div>
	);
}
