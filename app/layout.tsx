import type { Metadata } from "next";
import { JetBrains_Mono, Newsreader, Source_Sans_3 } from "next/font/google";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SIDEBAR_BOOT_SCRIPT, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import { sidebarInitial } from "@/lib/sidebar-initial";
import UpdateBanner from "@/components/update-banner";
import { ActionNotice } from "@/components/action-notice";

// Chrome and teaching prose = Source Sans 3, code = JetBrains Mono, titles = Newsreader (redesign, 11 Nov). CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });
// The task tree's serif (the approved prototype): the one place the app sets words in a text serif.
const tree = Newsreader({ subsets: ["latin"], variable: "--font-newsreader", weight: ["400", "500", "600"], style: ["normal", "italic"] });

export const metadata: Metadata = {
	title: "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

// The sidebar's first data is read per request and rendered into the HTML.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en" className={`dark ${ui.variable} ${prose.variable} ${tree.variable}`} suppressHydrationWarning>
			<head><script dangerouslySetInnerHTML={{ __html: SIDEBAR_BOOT_SCRIPT }} /></head>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<AppearanceProvider>
					<SidebarProvider>
						<ActivityProvider>
							<AppShell initial={sidebarInitial()}>{children}</AppShell>
						</ActivityProvider>
					</SidebarProvider>
				</AppearanceProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
			<ActionNotice />
		</body>
		</html>
	);
}
