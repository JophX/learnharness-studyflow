"use client";

import { courseCodeRules, nameCourseCodes, type CodeRule } from "@/src/core/course-name";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import { NewCourseDialog } from "@/components/new-course-dialog";
import type { ChatDeleteMode } from "@/src/core";
import { CalendarDaysIcon, CheckIcon, ChevronRightIcon, DumbbellIcon, NetworkIcon, UserIcon, FolderIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon, SettingsIcon } from "lucide-react";
import { ActivitySection } from "@/components/activity-dock";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { LhMark } from "@/components/lh-mark";
import { BrailleSpinner } from "@/components/braille-spinner";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonRows } from "@/components/ui/states";
import { cn } from "@/lib/utils";
import { shownCourseName } from "@/src/core/course-name";
import { fuzzyScore } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { ChatListItem, FolderSummary } from "@/src/core";
import { daysUntil } from "@/src/core";
import { folderRole, groupFolders } from "@/src/core/folder-role";
import { SavedMark } from "@/components/saved-view";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { failAction } from "@/components/action-notice";

/**
 * Toggleable sidebar — NOT a modal drawer: no backdrop, no focus theft. It
 * sits inline next to the content and can stay open while working in a
 * session. Open state persists across pages (provider lives in the root
 * layout) and across reloads (localStorage).
 */

const STORAGE_KEY = "lh:sidebar-open";

/*
 * Narrow-window behavior (owner, 2026-09-17): below SIDEBAR_AUTOCLOSE the
 * sidebar would squeeze the page below the 640px window floor (the two
 * numbers compose: 640 + 288 sidebar = 928), so it auto-closes — and
 * auto-RESTORES when the window widens again (owner choice: the sidebar
 * pops back, not a manual re-open). The whole behavior is one expression:
 * rendered = pref && !narrow, where pref is the persisted user choice.
 * Manual closes persist and stay closed; auto-close does not touch the
 * preference. Opening the sidebar while narrow asks the Electron shell to
 * widen the window to the threshold (window.lh.expandWindow, IPC in
 * electron/main.cjs) — the resize listener flips `narrow` and the sidebar
 * appears. In the plain browser there is no window to widen and no
 * suppression — a narrow tab opens the sidebar if the user says so.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, NativeSubscriptionControlBridge } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
import { dedupedFetch } from "@/lib/dedupe-fetch";
import { StudyTimerDock, StudyTimerProvider, useStudyTimer } from "@/components/study-timer";
const SIDEBAR_AUTOCLOSE = 928;

// Module scope, guarded for SSR (the server has no navigator).
const IS_ELECTRON = typeof navigator !== "undefined" && navigator.userAgent.includes("Electron");

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			expandWindow: () => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
		};
	}
}

/** Set on <html> before first paint by SIDEBAR_BOOT_SCRIPT (app/layout.tsx): phone width or a stored "collapsed" choice. */
export const SIDEBAR_BOOT_SCRIPT = `try{if(innerWidth<768||localStorage.getItem("${STORAGE_KEY}")==="0")document.documentElement.dataset.sidebar="closed"}catch(e){}`;
/** The sidebar's width. Before the client has read the stored choice (server HTML, first paint) CSS decides: open (w-72) unless the boot script marked <html> closed. */
export function asideWidthClass(ready: boolean, open: boolean): string {
	return ready ? (open ? "w-72" : "w-0") : "w-72 in-[html[data-sidebar=closed]]:w-0";
}
const SidebarContext = createContext<{ open: boolean; ready: boolean; toggle: () => void }>({
	open: false,
	ready: false,
	toggle: () => {},
});

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (!bridge) return;
		const off = bridge.onChange(() => notifySettingsSaved("keys"));
		notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
		return off;
	}, []);
	// Start closed so server and client first-render agree (no hydration
	// mismatch); the stored value is applied after mount.
	const [open, setOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		// Electron shell detection (merged chrome, 2026-09-17): keys the
		// .lh-electron CSS (app/globals.css) that turns the header bands
		// into the window's drag surface. Post-mount only — server HTML
		// and first client render must agree (no hydration mismatch),
		// and in the plain browser the class never appears.
		if (IS_ELECTRON) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		const stored = localStorage.getItem(STORAGE_KEY);
		// Default: open (first run introduces the sidebar), except on a phone-width
		// screen, where the open sidebar would leave the page about 100 px.
		setOpen(window.innerWidth < 768 ? false : stored === null || stored === "1");
		setMounted(true);
		return () => off?.();
	}, []);

	// Narrow-window auto-close/auto-restore (see SIDEBAR_AUTOCLOSE note):
	// fires only on actual resizes — a boolean compare, no layout work.
	// Both this and the mount effect land before the first paint, so a
	// narrow window never flashes the open sidebar on load.
	useEffect(() => {
		if (!IS_ELECTRON) return; // plain-browser tabs open freely
		const onResize = () => setNarrow(window.innerWidth < SIDEBAR_AUTOCLOSE);
		onResize();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	// On a phone the sidebar is a drawer over the page: it closes after you pick somewhere to go.
	const pathnameNow = usePathname();
	useEffect(() => { if (window.innerWidth < 768) setOpen(false); }, [pathnameNow]);

	const toggle = useCallback(() => {
		// Opening while narrow (auto-closed, or the user's own closed-at-
		// narrow): ask the shell to widen to the threshold — the resize
		// listener flips `narrow` and the sidebar appears. The preference
		// persists like any other open, so a restart at a narrow width
		// still auto-restores when widened.
		if (narrow && !open) {
			localStorage.setItem(STORAGE_KEY, "0");
			setOpen(true);
			window.lh?.expandWindow();
			return;
		}
		setOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [narrow, open]);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	return (
		<SidebarContext.Provider value={{ open: open && !narrow, ready: mounted, toggle }}>
			{/* transitions gated on mount: no slide-in flash on page load */}
			<div className={cn("flex h-dvh", mounted && "[&_.sidebar-motion]:transition-[width,margin,opacity]")}>{children}</div>
			{open && !narrow && <button type="button" aria-label="Close sidebar" tabIndex={-1} onClick={() => setOpen(false)} className="fixed inset-0 z-40 bg-black/50 md:hidden" />}
		</SidebarContext.Provider>
	);
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-200, same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction. */
export function SidebarToggle() {
	const { open, ready, toggle } = useSidebar();
	// A session running while the sidebar (its home) is closed still shows: a pulsing dot on the toggle.
	const running = useStudyTimer().state?.since != null;
	return (
		<span
			className={cn(
				"sidebar-motion lh-no-drag relative flex h-9 shrink-0 overflow-hidden duration-200",
				ready ? (open ? "w-0 -mr-3" : "w-9 mr-0 lh-closed-toggle") : "w-0 -mr-3 in-[html[data-sidebar=closed]]:w-9 in-[html[data-sidebar=closed]]:mr-0",
			)}
		>
			<Hint label="Open sidebar" action="toggle-sidebar">
			<Button
				variant="ghost"
				size="icon"
				aria-label="Open sidebar"
				aria-hidden={open}
				tabIndex={open ? -1 : 0}
				onClick={toggle}
				className={cn("sidebar-motion duration-200", open ? "pointer-events-none opacity-0" : "opacity-100")}
			>
				{/* Owner, round 6: size-4, SAME as the close glyph — the toggle
				    must not grow when the sidebar is closed (it did: size-5 here).
				    The small look is the standard, both directions. */}
				<PanelLeftOpenIcon className="size-4" />
				{running && !open && <span className="absolute right-1.5 top-1.5 size-2 animate-pulse rounded-full bg-emerald-500" data-testid="sidebar-timer-dot" />}
			</Button>
			</Hint>
		</span>
	);
}

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's last-activity time carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. The message count is DROPPED (owner,
 *  typography round 5): it informed no decision — clutter. messageCount
 *  still rides the API payload, so this is a one-line flip back if it's
 *  ever wanted. */
function sessionMeta(chat: ChatListItem): string {
	// Only how long ago, or "Working…" while the teacher is writing. Internal states (waiting, compacting) are not the learner's business.
	if (chat.busy || chat.compacting) return "Working…";
	return timeAgo(chat.updatedAt);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export function SessionRow({
	chat,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
	codeRules,
}: {
	chat: ChatListItem;
	/** Course codes and the names they stand for: a code in the title is shown as the name (display only). */
	codeRules?: readonly CodeRule[];
	active: boolean;
	onOpen: () => void;
	/** Keyboard-cycle highlight (shortcut wave A: Alt+↑/↓ + Alt+Enter) —
	 *  visually distinct from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
	return (
		<button
			type="button"
			onClick={onOpen}
			onContextMenu={onContextMenu}
			data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
			data-session-id={chat.id}
			className={cn(
				"relative mb-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent",
				active && "bg-accent",
				kbdSelected && !active && "bg-accent/60 ring-1 ring-border",
			)}
		>
			<SessionStatus busy={chat.busy || chat.compacting} />
			<span className="min-w-0 flex-1">
				{/* Titles are the learner's/teacher's WORDS — Source Sans 3, the
				    same voice the words were typed in (every input is lh-prose);
				    the meta line below stays JetBrains Mono (machine data). One
				    rule, finally applied to the picker too (owner, typography
				    round): mono = chrome, Source Sans = human words. */}
				<span className="block truncate font-prose text-(length:--lh-prose-size)">{nameCourseCodes(chat.title.replace(/^(Concept|Path|Practice|Catch-up):\s*/, ""), codeRules ?? [])}</span>
				<span suppressHydrationWarning className="block truncate text-xs text-muted-foreground">{sessionMeta(chat)}{chat.recap && !chat.busy && !chat.compacting ? <span data-testid="session-recap"> · {chat.recap}</span> : null}</span>
			</span>
			{/* The dumbbell rides the FAR RIGHT (owner round 6, 2026-10-05) —
			    was left of the name; right-aligned keeps the titles flush with
			    the teaching rows and reads cleaner. */}
			{(chat.kind ?? "teach") === "practice" && (
				<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="Practice session" />
			)}
		</button>
	);
}

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The meta line stays so the row never changes height mid-edit. */
export function RenameRow({ chat, onCommit, onCancel }: { chat: ChatListItem; onCommit: (next: string) => void; onCancel: () => void }) {
	const [draft, setDraft] = useState(chat.title);
	const inputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div
			data-testid="session-rename-row"
			className="relative mb-0.5 flex w-full items-center rounded-lg bg-accent px-3 py-2"
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-3 — 12px in. The old rename
			    row always carried a 14px spacer + gap + the input's border
			    and padding, landing the text ~41px in (and the meta with
			    it). The input here is borderless and padding-free at the
			    exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<input
					ref={inputRef}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => onCommit(draft)}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") {
							e.stopPropagation(); // discard, not also the sidebar/chat chains
							onCancel();
						}
					}}
					aria-label="Rename session"
					data-testid="session-rename-input"
					className="lh-input w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none"
				/>
				<span suppressHydrationWarning className="block truncate text-xs text-muted-foreground">{sessionMeta(chat)}</span>
			</span>
		</div>
	);
}

/** A folder in the tree: the arrow folds it, the name opens its page. */
function FolderRow({ folder, open, active, onToggle, onOpen }: {
	folder: FolderSummary;
	open: boolean;
	active: boolean;
	onToggle: () => void;
	onOpen: () => void;
}) {
	const days = folder.examDate ? daysUntil(folder.examDate) : undefined;
	return (
		<div className={cn("mb-0.5 flex items-center rounded-lg text-[#bcc3bb] transition-colors hover:bg-accent hover:text-foreground", active && "bg-accent text-foreground")} data-testid="folder-row">
			<button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? "Fold" : "Unfold"} ${shownCourseName(folder)}`} className="flex size-8 shrink-0 items-center justify-center text-muted-foreground">
				<ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
			</button>
			<button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-3 text-left">
				<span className="min-w-0 flex-1 truncate font-prose text-[14.5px]" title={shownCourseName(folder)}>{shownCourseName(folder)}</span>
				{days !== undefined && days >= 0 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground" title={days === 0 ? "The exam is today" : `${days} ${days === 1 ? "day" : "days"} to the exam`} data-testid="folder-row-days">{days === 0 ? "today" : `${days} d`}</span>}
			</button>
		</div>
	);
}

const FOLDERS_OPEN_KEY = "lh:folders-open";
/** One row language for every entry in the sidebar: the prose sans at reading weight, a 16px icon, a soft hover. */
const NAV_ROW = "flex h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 font-prose text-[14.5px] text-[#bcc3bb] transition-colors hover:bg-accent hover:text-foreground max-md:min-h-10";
const NAV_ON = "bg-accent text-foreground";


function SessionsSidebar({ initial }: { initial?: { chats: ChatListItem[]; folders: FolderSummary[] } | undefined }) {
	const { open, ready, toggle } = useSidebar();
	const [chats, setChats] = useState<ChatListItem[] | null>(initial?.chats ?? null);
	const [folders, setFolders] = useState<FolderSummary[]>(initial?.folders ?? []);
	const codeRules = useMemo(() => courseCodeRules(folders), [folders]);
	const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(new Set());
	const [newCourseOpen, setNewCourseOpen] = useState(false);
	useEffect(() => {
		try {
			setOpenFolders(new Set(JSON.parse(window.localStorage.getItem(FOLDERS_OPEN_KEY) ?? "[]") as string[]));
		} catch {
			// unreadable preference: everything starts folded
		}
	}, []);
	const toggleFolder = useCallback((slug: string) => {
		setOpenFolders((prev) => {
			const next = new Set(prev);
			if (!next.delete(slug)) next.add(slug);
			try {
				window.localStorage.setItem(FOLDERS_OPEN_KEY, JSON.stringify([...next]));
			} catch {
				// the fold state just does not persist
			}
			return next;
		});
	}, []);
	const [query, setQuery] = useState("");
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();

	/* New session (owner, 2026-09-13): NO POST — the button opens the
	   sessionless draft view; the session is created only when the first
	   message is sent (and that message becomes its title). Search: a
	   client-side filter over the poll snapshot — no server round trip. */

	/* FUZZY (owner round 8, 2026-10-05): subsequence match ranked by
	 * fuzzyScore — prefix beats word-boundary beats scattered. Empty query
	 * keeps the natural list order (scores are all 0, sort is stable). */
	const shown = useMemo(() => {
		const q = query.trim();
		let list = chats;
		if (!list) return list;
		if (!q) return list;
		return list
			.map((c) => ({ c, score: fuzzyScore(q, c.title) }))
			.filter((r): r is { c: (typeof list)[number]; score: number } => r.score !== null)
			.sort((a, b) => b.score - a.score)
			.map((r) => r.c);
	}, [chats, query]);

	const refreshInFlightRef = useRef(false);
	const refresh = useCallback(async (fresh = false) => {
		// In-flight coalesce (S6): event bursts may land several refresh
		// calls at once — one fetch serves them all; anything newer arrives
		// with the next event's fetch.
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		try {
			const [res, foldersRes] = await Promise.all([
				dedupedFetch("/api/chats", { cache: "no-store", shareMs: fresh ? 0 : undefined }),
				dedupedFetch("/api/folders", { cache: "no-store", shareMs: fresh ? 0 : undefined }),
			]);
			const d = (await res.json()) as { chats: ChatListItem[] };
			setChats(d.chats);
			if (foldersRes.ok) setFolders(((await foldersRes.json()) as { folders: FolderSummary[] }).folders);
		} catch {
			// a transient failure keeps the last snapshot
			setChats((prev) => prev ?? []);
		} finally {
			refreshInFlightRef.current = false;
		}
	}, []);

	/* Instant rename propagation (2026-09-17): the chat header's rename
	   commits dispatch lh:chat-renamed; patch the snapshot in place instead
	   of waiting for the 2.5s poll. */
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, []);

	/* INSTANT TURN-STATE (owner, sidebar round 2026-10-02): the open
	   session broadcasts lh:turn-state the instant its turn starts
	   (submitted — the optimistic machine's own flip) and at settle —
	   busy mirrors the server's own definition (isTurnRunning), so the
	   patch is exact: spinner up the moment the action happens, cleared
	   and refetched once at settle (title/order move with turns). The
	   events channel is the backstop for everything only the server
	   knows: other windows, wake turns in unopened sessions. A start on
	   a chat not yet in the snapshot (a brand-new session) = one
	   immediate refresh instead of a patch. */
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running) {
				if (chatsRef.current?.some((c) => c.id === id)) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: true } : c)) : prev));
				} else {
					void refresh(true); // the brand-new session: it isn't in the snapshot yet
				}
				return;
			}
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: false } : c)) : prev));
			void refresh(true); // settle: the server snapshot is now truthful — land it now
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh]);

	/* PUSH (architecture S6, 2026-10-02): the 2.5s poll is RETIRED — the
	   last standing network poll in the app. List truth arrives as
	   events: chats-changed (create/rename/delete — the list-SHAPE
	   writes), and turn-started/turn-settled for EVERY chat (unfiltered:
	   any chat's turn flips busy/order/phase in this list). Announced
	   fetches ride the 250ms trailing debounce (the S4/S5 law); resync
	   (reconnect / dev-restart) is immediate. lh:turn-state +
	   lh:chat-renamed stay for same-tab INSTANTS — local beats any
	   round-trip. */
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current(true);
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("turn-started", scheduleEventRefresh);
	useServerEvent("turn-settled", scheduleEventRefresh);
	useServerEvent("compaction-changed", scheduleEventRefresh);
	useServerResync(() => void refreshRef.current(true));
	useEffect(
		() => () => {
			if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		},
		[],
	);

	/* ── Keyboard seams (shortcut wave A, 2026-09-17; search-walk round
	   2026-10-10) ── ⌘⇧F focuses the search field — and THE SEARCH OWNS THE
	   WALK: ↑/↓ cycle the filtered list (wrap — "cycle"), Enter opens the
	   walked row, or the FIRST match when nothing is walked (owner,
	   2026-10-10 — the quick-open pattern: ⌘⇧F, type, Enter, done). The
	   Alt+↑/↓/↵ global cycle was RETIRED the same round: barely used,
	   felt laggy. The selection is a row index into `shown`, so the walk
	   follows whatever the query + kind filter leave. Mouse and keyboard
	   coexist: hovering doesn't claim, a click or an open clears the
	   selection. */
	const [kbdIndex, setKbdIndex] = useState<number | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	/* ── Wave 6 chunk A: context menu + inline rename + deletion ──
	   Right-click a session row → MenuShell: the two management actions
	   first (owner ruling), then — below a hairline — the extraction
	   coverage block (owner-locked redesign 2026-09-24, order refined
	   2026-09-24: Rename/Delete on top, the numbers + manual Extract
	   affordance at the bottom). The anchor is the row that was
	   right-clicked — assigned into a ref before the state flip so the
	   shell measures it on its first (hidden) pass. */
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault(); // suppress the native menu
		ctxAnchorRef.current = e.currentTarget;
		setCtxChatId(chat.id);
	};

	// The menu contract (agent-section's): any pointerdown outside the menu
	// or its row closes it; Esc is CLAIMED so it never also aborts a turn
	// or folds the sidebar. Right-clicking another row re-anchors: its
	// pointerdown closes this menu, its contextmenu opens the next.
	useEffect(() => {
		if (ctxChatId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxChatId(null);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				setCtxChatId(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [ctxChatId]);

	// Inline rename (owner ruling, wave 6): the row swaps to a text input;
	// commit rides the SAME plumbing as the header rename — PUT the title,
	// then lh:chat-renamed patches every listener (this sidebar's own
	// listener patches the snapshot instantly; an open chat header hears
	// it too). Esc discards; empty commit discards (the header's rules).
	const commitRename = useCallback(async (id: string, next: string) => {
		setRenamingId(null);
		const t = next.trim();
		if (t === "") return;
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: t }),
			});
			if (!res.ok) { failAction(`Renaming the session to "${t}"`, res); return; } // the old title stays
			window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title: t } }));
		} catch (err) {
			console.error("rename failed:", err);
			failAction(`Renaming the session to "${t}"`);
		}
	}, []);

	// Delete success: patch the list instantly (the poll is the backstop),
	// navigate home if the open session died (the chat view unmounts —
	// drafts die with it, no orphan bubbles), and announce the graph
	// revision so the graph view refetches (deletion is the one writer
	// the status poll can't see — no run ever transitions some→none).
	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	useEffect(() => {
		const onFocusSearch = () => {
			if (!open) toggle();
			// A clipped (overflow-hidden) input still focuses — the sidebar's
			// slide-in doesn't gate the keystroke.
			requestAnimationFrame(() => searchRef.current?.focus());
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		return () => window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
	}, [open, toggle]);

	// Keep the kbd-selected row in view (the rows are the container's only
	// buttons, so the index matches).
	useEffect(() => {
		if (kbdIndex === null) return;
		const id = shown?.[kbdIndex]?.id;
		if (id) listRef.current?.querySelector(`[data-session-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
	}, [kbdIndex, shown]);

	const moveToFolder = useCallback(async (id: string, folder: string | null) => {
		setCtxChatId(null);
		setChats((prev) => (prev ? prev.map((c) => {
			if (c.id !== id) return c;
			const { folder: _old, ...rest } = c;
			return folder ? { ...rest, folder } : rest;
		}) : prev));
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ folder }),
			});
			if (!res.ok) { failAction("Moving the session", res); void refresh(true); }
		} catch (err) {
			console.error("move failed:", err);
			failAction("Moving the session");
			void refresh(true);
		}
	}, [refresh]);

	const renderRow = (c: ChatListItem) => {
		const i = shown?.indexOf(c) ?? -1;
		return renamingId === c.id ? (
			<RenameRow
				key={c.id}
				chat={c}
				onCommit={(next) => void commitRename(c.id, next)}
				onCancel={() => setRenamingId(null)}
			/>
		) : (
			<SessionRow
				key={c.id}
				chat={c}
				codeRules={codeRules}
				active={pathname === `/chat/${c.id}`}
				kbdSelected={i === kbdIndex}
				onOpen={() => {
					setKbdIndex(null);
					router.push(`/chat/${c.id}`);
				}}
				onContextMenu={(e) => openContext(e, c)}
			/>
		);
	};
	const known = new Set(folders.map((f) => f.slug));
	/** What each folder is decides where it is listed (core/folder-role.ts). A calendar label is shown only if chats were ever filed in it. */
	const grouped = groupFolders(folders);
	const withChats = folders.filter((f) => folderRole(f) === "calendar" && (chats ?? []).some((c) => c.folder === f.slug));
	grouped.own.push(...withChats);
	const loose = (shown ?? []).filter((c) => !c.folder || !known.has(c.folder));
	const searching = query.trim().length > 0;

	useEffect(() => {
		if (!open) return;
		void refresh();
		// Opening + navigation refetch; while open, the events channel owns
		// freshness (S6) — no interval, nothing standing.
	}, [open, pathname, refresh]);

	return (
		<aside
			className={cn("sidebar-motion shrink-0 overflow-hidden duration-200 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50", asideWidthClass(ready, open))}
			aria-hidden={ready ? !open : undefined}
		>
			<div className="flex h-full w-72 flex-col border-r bg-ledge">
				{/* LH wordmark — the owner's header; close toggle sits at the edge.
				    Merged chrome (2026-09-17): in Electron this band is the
				    window's drag surface and starts after the traffic lights
				    (.lh-lights-gutter); in the browser those classes are inert. */}
				<div className="lh-drag lh-lights-gutter flex items-center justify-between px-4 py-3">
					{/* The owner's mark (2026-09-17) replaces the "LH" text — still the
					    home link, still vertically centered by the band's items-center.
					    The 92px .lh-lights-gutter keeps it clear of the traffic lights
					    with the lights' own edge-inset as the gap. */}
					{/* Hover mirrors the ghost toggle buttons (owner ask, 2026-09-17):
					    same size-9 chip geometry, same hover:bg-accent treatment. */}
					<Hint
						// Kept (owner, subtlety round 2026-09-25) but to the RIGHT
						// of the logo. "/" is Today; the graph is the
						// Graph button below, and ⌘G jumps to it.
						label="Today"
						side="right"
					>
						<Link
							href="/"
							aria-label="Home"
							className="lh-no-drag flex size-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50"
						>
							<LhMark className="size-6" />
						</Link>
					</Hint>
					<Hint label="Close sidebar" action="toggle-sidebar">
						<Button
							variant="ghost"
							size="icon"
							aria-label="Close sidebar"
							onClick={toggle}
							className="lh-no-drag"
						>
							<PanelLeftCloseIcon className="size-4" />
						</Button>
					</Hint>
				</div>

				{/* One small nav (rule 30: no modes). Studying starts from Today,
				    a course page, or the Today box; Review is a tool reached
				    from there, not a place of its own. Courses and their
				    sessions are listed below. */}
				<div className="mx-2.5 mb-3 flex flex-col gap-0.5">
					<button
						type="button"
						data-testid="open-today"
						onClick={() => router.push("/today")}
						className={cn(NAV_ROW, pathname === "/today" && NAV_ON)}
					>
						<CalendarDaysIcon className="size-4 opacity-80" />
						Today
					</button>
					<button
						type="button"
						data-testid="open-saved"
						onClick={() => router.push("/saved")}
						className={cn(NAV_ROW, pathname === "/saved" && NAV_ON)}
					>
						<CheckIcon className="size-4 opacity-80" />
						Saved
						<SavedMark />
					</button>
					<button
						type="button"
						data-testid="open-concepts"
						onClick={() => router.push("/concepts")}
						className={cn(NAV_ROW, pathname === "/concepts" && NAV_ON)}
					>
						<NetworkIcon className="size-4 opacity-80" />
						Concepts
					</button>
					<button
						type="button"
						data-testid="open-search"
						onClick={() => router.push("/search")}
						className={cn(NAV_ROW, pathname === "/search" && NAV_ON)}
					>
						<SearchIcon className="size-4 opacity-80" />
						Search
					</button>
					<button
						type="button"
						data-testid="open-profile"
						onClick={() => router.push("/profile")}
						className={cn(NAV_ROW, pathname === "/profile" && NAV_ON)}
					>
						<UserIcon className="size-4 opacity-80" />
						Profile
					</button>
				</div>

				<div className="mx-3 mb-2 flex items-center gap-2">
					<Hint label="Search sessions" action="sessions-search" side="bottom">
					<span className="relative flex-1">
						<Input
							ref={searchRef}
							data-testid="session-search"
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								// The list reorders under the query every keystroke —
								// a stale walk index would point at the wrong row.
								setKbdIndex(null);
							}}
							// THE SEARCH OWNS THE WALK (owner, 2026-10-10 — the
							// retired Alt+↑/↓/↵ cycle's successor): ↑/↓ cycle the
							// filtered rows (wrap), Enter opens the walked row —
							// or the FIRST match when nothing is walked (the
							// quick-open pattern) — then blurs (focus returns to
							// the app per the Enter law; the query stays for
							// re-searching). Esc leaves the search (owner,
							// keyboard wave): blur back to normal, and claim the
							// key so the window Esc chain (dictation / abort)
							// doesn't also fire.
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									e.stopPropagation();
									e.currentTarget.blur();
									return;
								}
								// Modified keys belong to the surface (⇧↵ etc.).
								if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
								const n = shown?.length ?? 0;
								if (n === 0) return;
								if (e.key === "ArrowDown" || e.key === "ArrowUp") {
									// The rows move, not the caret.
									e.preventDefault();
									const dir = e.key === "ArrowDown" ? 1 : -1;
									setKbdIndex((i) =>
										i === null || i >= n ? (dir === 1 ? 0 : n - 1) : (i + dir + n) % n,
										);
									return;
								}
								if (e.key === "Enter") {
									const target = shown![kbdIndex !== null && kbdIndex < n ? kbdIndex : 0];
									if (!target) return;
									e.preventDefault();
									router.push(`/chat/${target.id}`);
									setKbdIndex(null);
									e.currentTarget.blur();
								}
							}}
							placeholder="Search…"
							aria-label="Search sessions"
							className="h-8 rounded-lg border-border bg-transparent pl-8 text-sm placeholder:text-muted-foreground"
						/>
						<SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					</span>
					</Hint>
				</div>

				<div ref={listRef} className="flex-1 overflow-y-auto p-2">
					{shown === null ? (
						<SkeletonRows rows={5} className="px-2 py-4" label="Loading sessions" />
					) : searching ? (
						shown.length === 0
							? <div className="px-2 py-4 text-xs text-muted-foreground">No sessions match.</div>
							: shown.map(renderRow)
					) : shown.length === 0 && folders.length === 0 ? (
						<div className="px-2 py-4 text-xs text-muted-foreground">No sessions yet.</div>
					) : (
						<>
							{([["Courses", grouped.courses], ["Your own", [...grouped.own, ...grouped.review]]] as const).map(([label, list]) => list.length > 0 && (
								<div key={label} className="mb-3" data-testid="folder-group">
									<h3 className="px-2.5 pb-1 pt-1 text-xs font-medium text-muted-foreground">{label}</h3>
									{list.map((f) => {
										const inside = shown.filter((c) => c.folder === f.slug);
										const open = openFolders.has(f.slug) || inside.some((c) => pathname === `/chat/${c.id}`);
										return (
											<div key={f.slug}>
												<FolderRow
													folder={f}
													open={open}
													active={pathname === `/folder/${f.slug}`}
													onToggle={() => toggleFolder(f.slug)}
													onOpen={() => router.push(`/folder/${f.slug}`)}
												/>
												{open && <div className="ml-3 border-l pl-1">{inside.length ? inside.map(renderRow) : <p className="px-3 py-1.5 text-xs text-muted-foreground">No chats here yet.</p>}</div>}
											</div>
										);
									})}
								</div>
							))}
							{loose.length > 0 && (
								<div className="mb-3" data-testid="folder-group">
									<h3 className="px-2.5 pb-1 pt-1 text-xs font-medium text-muted-foreground">Chats</h3>
									{loose.map(renderRow)}
								</div>
							)}
						</>
					)}
				</div>

				<div className="mx-3 mb-2">
					<button
						type="button"
						data-testid="new-session"
						onClick={() => router.push("/chat/new")}
						className={NAV_ROW}
					>
						<PlusIcon className="size-4 opacity-80" />
						New session
					</button>
					<button
						type="button"
						data-testid="new-course"
						onClick={() => setNewCourseOpen(true)}
						className={NAV_ROW}
					>
						<PlusIcon className="size-4 opacity-80" />
						New course
					</button>
					<NewCourseDialog open={newCourseOpen} onClose={() => setNewCourseOpen(false)} onCreated={(slug) => { setNewCourseOpen(false); void refresh(true); router.push(`/folder/${slug}`); }} />
				</div>

					{/* Background agents (owner, sidebar round): the section is
					    ALWAYS here — empty means empty (the header sits alone); it
					    populates and grows when processes run. The session list is
					    flex-1, so this pins to the bottom. Sidebar closed = the
					    learner opted out (no ambient signal, user decision). */}
					<StudyTimerDock />
					<ActivitySection />

					{/* Settings entry (settings-app wave): same row language as
					    New session — quiet, bottom-pinned, opens the centered
					    dialog (also mod+, in the keyboard registry). */}
					<div className="px-3 pb-3 pt-1">
						<Hint label="Settings" action="open-settings" side="right">
							<button
								type="button"
								onClick={() => openSettings()}
								data-testid="settings-entry"
								className={NAV_ROW}
							>
								<SettingsIcon className="size-4 opacity-80" />
								Settings
							</button>
						</Hint>
					</div>
				</div>

				{/* The context menu (wave 6 + the extraction-UX redesign): the
				    coverage block above, then exactly two management actions
				    (owner ruling — no more). MenuShell owns placement/focus/arrow
				    cycling; the dismissal effect above owns the contract. */}
				{ctxChatId !== null && (
					<MenuShell
						anchorRef={ctxAnchorRef}
						testid="session-context-menu"
						preferredSide="down"
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					>
						{/* The two management actions first, then the extraction block
						    (owner refinement round, 2026-09-24): Rename/Delete stay at the
						    top, the coverage numbers + Extract affordance sit below the
						    hairline — the block is info + a stateful affordance, the
						    actions above it. Fetched on menu open (the block mounts WITH
						    the menu); 409 = benign. Renders nothing on a failed read. */}
						<button
							type="button"
							data-testid="ctx-rename"
							onClick={() => {
								setRenamingId(ctxChatId);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Rename
						</button>
						{/* Export as Markdown (owner, release polish 2026-10-06): the
					    session-markdown engine's user-facing debut — same-origin
						    anchor download; the route's Content-Disposition names the
						    file. Sits with the management actions, above Delete (the
						    destructive action stays last — the danger-fence law). */}
						<button
							type="button"
							data-testid="ctx-export-md"
							onClick={() => {
								const chatId = ctxChatId;
								setCtxChatId(null);
								const a = document.createElement("a");
								a.href = `/api/chats/${chatId}/markdown`;
								a.download = ""; // the route's filename wins
								document.body.appendChild(a);
								a.click();
								a.remove();
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Export as Markdown…
						</button>
						<button
							type="button"
							data-testid="ctx-delete"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setDeleting(target);
								setCtxChatId(null);
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
						>
							Delete…
						</button>
						{folders.length > 0 && (
							<>
								<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
								<div className="px-2.5 py-1 text-muted-foreground">Move to</div>
								<div className="max-h-40 overflow-y-auto">
									{folders.map((f) => (
										<button
											key={f.slug}
											type="button"
											data-testid="ctx-move"
											disabled={chats?.find((c) => c.id === ctxChatId)?.folder === f.slug}
											onClick={() => void moveToFolder(ctxChatId, f.slug)}
											className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent disabled:opacity-50"
										>
											<FolderIcon className="size-3 shrink-0" />
											<span className="truncate">{shownCourseName(f)}</span>
										</button>
									))}
								</div>
								{chats?.find((c) => c.id === ctxChatId)?.folder && (
									<button
										type="button"
										data-testid="ctx-unfile"
										onClick={() => void moveToFolder(ctxChatId, null)}
										className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
									>
										Take out of folder
									</button>
								)}
							</>
						)}
						<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
						<CoverageMenuBlock chatId={ctxChatId} />
					</MenuShell>
				)}

				{/* The two-option delete dialog (wave 6) — portaled to body
				    by the component itself, lives here for state locality. */}
				<DeleteSessionDialog
					chat={deleting}
					onClose={() => setDeleting(null)}
					onDeleted={onDeleted}
				/>
			</aside>
	);
}

/** The app frame: sidebar inline + content. Rendered once in the root layout. */
export function AppShell({ children, initial }: { children: React.ReactNode; initial?: { chats: ChatListItem[]; folders: FolderSummary[] } | undefined }) {
	return (
		<SettingsDialogProvider>
			<StudyTimerProvider>
			{/* The content area (h-dvh overflow-y-auto) is the ONE scroll container (review B, B3): the document never scrolls, so the sidebar stays put. */}
			<SessionsSidebar initial={initial} />
			<FilePathDropZone className="relative h-dvh min-w-0 flex-1 overflow-y-auto">{children}</FilePathDropZone>
			{/* The single document-level keydown listener (keyboard wave A) —
			    after the content in the tree, but it's window-level so order only
			    matters for the events it dispatches, never for DOM priority. */}
			<KeyboardShortcuts />
			</StudyTimerProvider>
		</SettingsDialogProvider>
	);
}
