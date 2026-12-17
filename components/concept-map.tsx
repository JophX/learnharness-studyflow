"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ConceptPanel, STATE_DOT, STATE_WORD } from "@/components/concept-panel";
import { chainLists, type ChainGroup } from "@/components/concept-chain";
import { ConceptName } from "@/components/concept-name";
import { useEnglishNames, withEnglish } from "@/components/concept-english";
import { fromSaved, idbStore, readCached, revalidate, toSaved, writeCached, type MapKV } from "@/components/concept-map-cache";
import { createMapEngine, LINE_CSS, OPENS_CSS, PRE_CSS, type TipInfo } from "@/components/concept-map-engine";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { SessionStarter } from "@/components/start-session";
import { SidebarToggle } from "@/components/sidebar";
import { SkeletonRows } from "@/components/ui/states";
import { cn } from "@/lib/utils";
import type { ConceptMapData, ConceptSummary, MapGroup, MapLinkType } from "@/src/core";

type Engine = ReturnType<typeof createMapEngine>;
const PANEL = 368;
const KEY: [MapLinkType, string][] = [["needs", "needs (arrow ends at what needs it)"], ["contrast", "easy to confuse"], ["part", "part of / uses"], ["overlaps", "same idea"], ["related", "related"]];

/**
 * The side panel (z-30, `lg:w-[23rem]` = PANEL) sits over the right edge from lg up, where the search box lives, so the
 * toolbar stops short of it there: search results then lie beside the panel instead of under it.
 */
/** What closes the search results: Escape, a click outside the box, or a pick (go() clears the query). */
export function searchCloses(e: { type: "key"; key: string } | { type: "outside"; inside: boolean } | { type: "pick" }): boolean {
	return e.type === "pick" || (e.type === "key" ? e.key === "Escape" : !e.inside);
}

export function toolbarClass(panelOpen: boolean): string {
	return `pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start gap-2 p-3${panelOpen ? " lg:pr-[23rem]" : ""}`;
}

/** What the map offers at the current zoom, and how to get more: the rule is the least until they ask for more. */
export function hintFor(zoom: number, focused: boolean): { head: string; rest: string } {
	if (focused) return { head: "Focus", rest: "only what it needs and what it opens. Esc or click empty space to go back" };
	if (zoom < 1.5) return { head: "Big picture", rest: "topics and how they connect. Hover a topic to see what it connects to; hover or click an idea to follow its links" };
	if (zoom < 3) return { head: "More detail", rest: "as you zoom. Hover or click an idea to follow its dependencies" };
	return { head: "Full detail", rest: "close up. Hover or click an idea to see its own links" };
}

const glass = "rounded-[10px] border border-white/[0.12] bg-[rgba(11,16,32,0.88)] text-[#e9edf8] backdrop-blur-md";

function Dot({ state }: { state: ConceptSummary["state"] }) {
	return <i className={cn("inline-block size-[9px] shrink-0 rounded-full", STATE_DOT[state])} title={STATE_WORD[state]} />;
}

const REVIEW = "__mixed-review";
const KEY_OPEN = "lh-map-key-open";
const HINT_SEEN = "lh-map-hint-seen";

/** Where the map is, for the focus bar: both levels when they fit, else the innermost one; never cut mid-word. */
export function crumbText(parts: string[]): string {
	const full = parts.join(" › ");
	return full.length <= 44 ? full : parts[parts.length - 1]!;
}

/**
 * A concept taught in several courses carries "name (course)" copies. The course already shows as the cloud and in the
 * panel, so the label drops the suffix unless that would leave two nodes with the same name.
 */
export function plainLabeller(labels: readonly string[], slugs: readonly string[]): (label: string) => string {
	const course = new Set(slugs.map((s) => s.toLowerCase()));
	const base = (l: string) => { const m = /^(.*\S) \(([^()]+)\)$/.exec(l); return m && course.has(m[2]!.toLowerCase()) ? m[1]! : l; };
	const count = new Map<string, number>();
	for (const l of labels) count.set(base(l), (count.get(base(l)) ?? 0) + 1);
	return (l) => { const b = base(l); return b !== l && (count.get(b) ?? 0) <= 1 ? b : l; };
}

const SHOWN = 5;

/** A list of concepts, the first few at once and the rest behind "Show all". */
function Capped({ ids, state, onOpen }: { ids: string[]; state: (id: string) => ConceptSummary["state"]; onOpen: (id: string) => void }) {
	const [all, setAll] = useState(false);
	useEffect(() => setAll(false), [ids]);
	const shown = all ? ids : ids.slice(0, SHOWN);
	return (
		<>
			<ul className="flex flex-col">{shown.map((id) => <li key={id}><button type="button" onClick={() => onOpen(id)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left font-prose text-sm hover:bg-accent"><Dot state={state(id)} /><ConceptName name={id} /></button></li>)}</ul>
			{ids.length > SHOWN && !all && <button type="button" onClick={() => setAll(true)} className="mt-1 px-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" data-testid="chain-show-all">Show all {ids.length}</button>}
		</>
	);
}

/** The chain of one concept in the panel: each concept once, direct ones first, the ones further along folded away. */
function ChainList({ title, farTitle, group, state, onOpen }: { title: string; farTitle: string; group: ChainGroup; state: (id: string) => ConceptSummary["state"]; onOpen: (id: string) => void }) {
	const none = !group.direct.length && !group.further.length;
	return (
		<>
			{(group.direct.length > 0 || none) && <section><h3 className="lh-label mb-1">{title} ({group.direct.length})</h3>{none ? <p className="font-prose text-sm text-muted-foreground">None recorded.</p> : <Capped ids={group.direct} state={state} onOpen={onOpen} />}</section>}
			{group.further.length > 0 && <details><summary className="lh-label cursor-pointer hover:text-foreground">{farTitle} ({group.further.length})</summary><div className="mt-1"><Capped ids={group.further} state={state} onOpen={onOpen} /></div></details>}
		</>
	);
}

/** Where the app's own sorting puts the ideas it has not placed yet (src/core/concept-tree.ts UNSORTED). */
const UNSORTED_ID = "theme:unsorted";
const AUTO = "__auto";

export interface SortState { running: boolean; phase: string; step: number; steps: number; waiting?: boolean; error?: string }
const SORT_WORD: Record<string, string> = { waiting: "Waiting for the computer", embedding: "Reading the new ideas", placing: "Placing them in topics", linking: "Linking them" };
/** The small control for ideas the sorting has not reached yet: how many, and "Sort now" (or the progress of a pass that is running). */
export function sortLabel(unsorted: number, s: SortState | null): string {
	if (s?.running) return `Sorting · ${s.waiting ? SORT_WORD.waiting : SORT_WORD[s.phase] ?? "Working"} (${Math.max(1, s.step)} of ${s.steps})`;
	return `${unsorted} new ${unsorted === 1 ? "idea" : "ideas"} not sorted yet · Sort now`;
}

/** Move one idea to another topic by hand; later sorting keeps it there. Topics are grouped under their theme. */
function MoveToTopic({ node, groups, onMoved }: { node: { id: string; p: string }; groups: MapGroup[]; onMoved: () => void }) {
	const themes = groups.filter((g) => g.lv === "theme" && g.id !== UNSORTED_ID);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	if (!groups.some((g) => g.lv === "topic")) return null;
	const move = async (topic: string) => {
		setBusy(true); setFailed(false);
		try {
			const r = await fetch("/api/concepts/place", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: node.id, topic: topic === AUTO ? null : topic }) });
			if (!r.ok) throw new Error(String(r.status));
			onMoved();
		} catch { setFailed(true); } finally { setBusy(false); }
	};
	return (
		<div className="mt-4 text-sm" data-testid="concept-move">
			<label className="lh-label mb-1 block" htmlFor="concept-move-select">Move to topic…</label>
			<select id="concept-move-select" value={node.p === UNSORTED_ID ? "" : node.p} disabled={busy} style={{ colorScheme: "dark" }} data-testid="concept-move-select"
				onChange={(e) => void move(e.target.value)}
				className="h-[34px] w-full rounded-lg border border-[#434a60] bg-[rgba(11,16,32,0.88)] px-2 text-sm text-[#e9edf8] outline-none hover:border-[#8d97b3] focus:border-[#8d97b3]">
				{node.p === UNSORTED_ID && <option value="" disabled>Not sorted yet</option>}
				{themes.map((th) => <optgroup key={th.id} label={th.l}>{groups.filter((g) => g.lv === "topic" && g.p === th.id).map((g) => <option key={g.id} value={g.id}>{g.l}</option>)}</optgroup>)}
				<option value={AUTO}>Let the app sort it</option>
			</select>
			{failed && <p className="mt-1 text-xs text-[#ff9a8f]">Could not move it.</p>}
		</div>
	);
}

/** The concept map: topics as soft clouds, dependencies as the lines that matter, more only as you zoom in or choose a concept. */
export function ConceptMap() {
	const router = useRouter();
	const params = useSearchParams();
	const english = useEnglishNames();
	const [data, setData] = useState<ConceptMapData | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [chain, setChain] = useState<ReturnType<typeof chainLists> | null>(null);
	const [query, setQuery] = useState("");
	const [course, setCourse] = useState<string | null>(params.get("course"));
	const [crumb, setCrumb] = useState<string[]>([]);
	const [tip, setTip] = useState<TipInfo | null>(null);
	const [cursor, setCursor] = useState("grab");
	const [reviewing, setReviewing] = useState(false);
	const [keyOpen, setKeyOpen] = useState(false);
	const [hintSeen, setHintSeen] = useState(true);
	const [zoomed, setZoomed] = useState(false);
	// Minimal by default: the key stays closed, the hint shows until you have used the map (both remembered in this browser).
	useEffect(() => {
		try { setKeyOpen(window.localStorage.getItem(KEY_OPEN) === "1"); setHintSeen(window.localStorage.getItem(HINT_SEEN) === "1"); } catch { setHintSeen(false); }
	}, []);
	const toggleKey = () => setKeyOpen((v) => { try { window.localStorage.setItem(KEY_OPEN, v ? "0" : "1"); } catch { /* not saved */ } return !v; });
	const markSeen = useCallback(() => { setHintSeen((p) => { if (!p) try { window.localStorage.setItem(HINT_SEEN, "1"); } catch { /* not saved */ } return true; }); }, []);
	const [hint, setHint] = useState(hintFor(1, false));
	const root = useRef<HTMLDivElement>(null);
	const wrap = useRef<HTMLDivElement>(null);
	const cv = useRef<HTMLCanvasElement>(null);
	const mini = useRef<HTMLCanvasElement>(null);
	const eng = useRef<Engine | null>(null);
	const snap = useRef<ReturnType<Engine["snapshot"]> | null>(null);
	const starter = useRef(new SessionStarter());
	const wanted = useRef(params.get("c"));
	const plain = useMemo(() => plainLabeller(data?.nodes.map((n) => n.label) ?? [], Object.keys(data?.courses ?? {})), [data]);
	const stateById = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n.state])), [data]);

	// The map rebuilds only when its data really changed: many server events ("chats-changed" from the StudyFlow sync,
	// library reads, summaries, background material) carry no map change, and each rebuild used to re-run the layout.
	const lastBody = useRef<string | null>(null);
	// The last map, its ETag and where every idea sat are kept in IndexedDB: a visit paints from them at once (no relax), then asks
	// the server whether anything changed (304 = nothing). Storage is optional; without it the page loads from the server as before.
	const kv = useRef<MapKV | null | undefined>(undefined);
	const store = () => (kv.current === undefined ? (kv.current = idbStore()) : kv.current);
	const cur = useRef<{ etag: string; body: string } | null>(null);
	const load = useCallback(async () => {
		try {
			const r = await revalidate(fetch, cur.current?.etag);
			setError(null);
			if (r.kind === "same") return;
			cur.current = { etag: r.etag, body: r.body };
			if (r.body === lastBody.current) return;
			lastBody.current = r.body;
			setData(JSON.parse(r.body) as ConceptMapData);
		} catch (e) { setError(e instanceof Error ? e.message : String(e)); }
	}, []);
	useEffect(() => {
		let off = false;
		void (async () => {
			const hit = await readCached(store());
			if (hit && !off) {
				try {
					const d = JSON.parse(hit.body) as ConceptMapData;
					if (hit.snap) snap.current = fromSaved(hit.snap);
					cur.current = { etag: hit.etag, body: hit.body }; lastBody.current = hit.body;
					setData(d);
				} catch { cur.current = null; }
			}
			if (!off) await load();
		})();
		return () => { off = true; };
	}, [load]);
	const persist = useCallback((s: ReturnType<Engine["snapshot"]> | null) => {
		const c = cur.current;
		if (c && s) void writeCached(store(), { etag: c.etag, body: c.body, snap: toSaved(s) });
	}, []);
	// Leaving the page keeps the camera too.
	useEffect(() => {
		const hide = () => { if (eng.current) persist(eng.current.snapshot()); };
		window.addEventListener("pagehide", hide);
		return () => window.removeEventListener("pagehide", hide);
	}, [persist]);

	// Ideas the sorting has not reached: counted from the map, sorted by the server by itself, or now by the learner.
	const unsorted = useMemo(() => (data?.nodes ?? []).filter((n) => n.p === UNSORTED_ID).length, [data]);
	const [sort, setSort] = useState<SortState | null>(null);
	const pollSort = useCallback(async () => {
		try { const r = await fetch("/api/concepts/sort", { cache: "no-store" }); if (r.ok) setSort((await r.json()) as SortState); } catch { /* shown on the next poll */ }
	}, []);
	const sortNow = async () => {
		setSort({ running: true, phase: "waiting", step: 1, steps: 3 });
		try { const r = await fetch("/api/concepts/sort", { method: "POST" }); if (r.ok) setSort((await r.json()) as SortState); } catch { setSort(null); }
	};
	useEffect(() => { if (unsorted > 0) void pollSort(); }, [unsorted, pollSort]);
	const sorting = sort?.running === true;
	useEffect(() => {
		if (!sorting) return;
		const t = setInterval(() => void pollSort(), 1500);
		return () => { clearInterval(t); void load(); };
	}, [sorting, pollSort, load]);
	// Server events come in bursts: one reload after the burst settles, never one per event.
	const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const reloadSoon = useCallback(() => { if (reloadTimer.current) clearTimeout(reloadTimer.current); reloadTimer.current = setTimeout(() => { reloadTimer.current = null; void load(); }, 4000); }, [load]);
	useEffect(() => () => { if (reloadTimer.current) clearTimeout(reloadTimer.current); }, []);
	useServerEvent("chats-changed", reloadSoon);
	useServerResync(reloadSoon);

	// The engine keeps labels clear of every control: the page reports where they are (canvas pixels) whenever they move.
	const syncRaf = useRef(0);
	const sync = useCallback(() => {
		cancelAnimationFrame(syncRaf.current);
		syncRaf.current = requestAnimationFrame(() => {
			const box = root.current, e = eng.current;
			if (!box || !e) return;
			const r = box.getBoundingClientRect(), out: [number, number, number, number][] = [];
			for (const el of box.querySelectorAll<HTMLElement>("[data-reserve]")) {
				if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") continue;
				const b = el.getBoundingClientRect();
				if (b.width && b.height) out.push([b.left - r.left, b.top - r.top, b.right - r.left, b.bottom - r.top]);
			}
			e.setReserved(out);
		});
	}, []);

	// One engine per data set; it owns the canvas.
	useEffect(() => {
		const box = wrap.current, c = cv.current, m = mini.current;
		if (!data || !data.nodes.length || !box || !c || !m) return;
		const font = getComputedStyle(document.body).getPropertyValue("--font-sans").trim() || undefined;
		const prev = snap.current ?? undefined;
		const e = createMapEngine({
			...(prev ? { prev } : {}),
			data, canvas: c, mini: m, width: box.clientWidth, height: box.clientHeight, dpr: Math.min(2, window.devicePixelRatio || 1), panelWidth: PANEL,
			...(font ? { font } : {}),
			makeCanvas: () => document.createElement("canvas"), raf: (cb) => { requestAnimationFrame(cb); },
			onSelect: (id) => { setSelected(id); const lit = e.state().lit; setChain(id && lit ? chainLists(lit, id, (x) => stateById.get(x), e.loops()) : null); },
			onTip: setTip, onCrumb: setCrumb,
		});
		eng.current = e;
		persist(e.snapshot()); // the placed map is saved at once, so the next visit skips the relax even after a short stay
		const ro = new ResizeObserver(() => { e.resize(box.clientWidth, box.clientHeight); sync(); });
		ro.observe(box);
		const want = wanted.current;
		if (want && data.nodes.some((n) => n.id === want)) { e.select(want, true); wanted.current = null; }
		const tick = setInterval(() => { const st = e.state(); const h = hintFor(st.zoom, !!st.selected); setHint((p) => (p.head === h.head && p.rest === h.rest ? p : h)); setZoomed(st.zoom >= 1.5); if (st.zoom >= 1.5 || st.selected) markSeen(); }, 250);
		sync();
		return () => { clearInterval(tick); ro.disconnect(); snap.current = e.snapshot(); persist(snap.current); e.destroy(); eng.current = null; };
	}, [data, stateById, sync, markSeen, persist]);
	useEffect(() => { eng.current?.setDisplay((s) => withEnglish(plain(s), english)); }, [english, data, plain]);
	const lastCourse = useRef<string | null>(course);
	useEffect(() => {
		const e = eng.current; if (!e) return;
		e.setCourse(course);
		// Choosing a course shows it: the view moves to its concepts; clearing it returns to the whole map.
		if (course !== lastCourse.current) { if (course && data) e.fitTo(data.nodes.filter((n) => n.c.includes(course)).map((n) => n.id)); else e.fit(); lastCourse.current = course; }
	}, [course, data]);

	useEffect(() => {
		const key = (ev: KeyboardEvent) => {
			if (ev.target instanceof HTMLInputElement || ev.metaKey || ev.ctrlKey) return;
			if (eng.current?.key(ev.key)) ev.preventDefault();
		};
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, []);

	const pos = (ev: { clientX: number; clientY: number }): [number, number] => { const r = cv.current!.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
	const matches = useMemo(() => (query.trim() && eng.current ? eng.current.find(query).slice(0, 8) : []), [query, data]);
	const go = (id: string) => { setQuery(""); eng.current?.select(id, true); };
	const searchBox = useRef<HTMLDivElement>(null);
	// A click anywhere outside the search box closes its results (clears the query, like Escape and a pick).
	useEffect(() => {
		const down = (e: MouseEvent) => { if (searchCloses({ type: "outside", inside: !!searchBox.current?.contains(e.target as Node) })) setQuery(""); };
		document.addEventListener("mousedown", down);
		return () => document.removeEventListener("mousedown", down);
	}, []);
	// Controls move when something opens or changes size: keep the engine's keep-clear list current.
	useEffect(() => { sync(); }, [sync, selected, query, matches.length, crumb, keyOpen, hint, hintSeen, zoomed, data, course]);
	const courses = useMemo(() => Object.entries(data?.courses ?? {}).filter(([slug]) => data?.nodes.some((n) => n.c.includes(slug))), [data]);
	const allCourses = useMemo(() => Object.entries(data?.courses ?? {}).filter(([slug]) => slug !== "mixed-review"), [data]);

	const review = async () => {
		setReviewing(true);
		try { router.push(await starter.current.start({ title: "Review me on what is due, mixing my subjects.", displayTitle: "Mixed review", review: true }, fetch)); } catch { setReviewing(false); }
	};
	
	if (error && !data) return <div className="p-6" data-testid="concept-map-error"><p className="text-muted-foreground">The concept map could not load ({error}).</p><button type="button" className="mt-2 underline" onClick={() => void load()}>Try again</button></div>;
	if (!data) return (
		<div className="p-6" data-testid="concept-map-loading">
			<SidebarToggle />
			<h1 className="mb-4 mt-3 font-prose text-2xl">Concepts</h1>
			<SkeletonRows rows={4} className="max-w-md" label="Loading the map" />
		</div>
	);
	if (!data.nodes.length) return (
		<div className="p-6" data-testid="concept-map-empty">
			<SidebarToggle />
			<p className="font-prose text-muted-foreground">No concepts yet. Add course documents to a folder, or study a topic with the teacher; concepts appear here, linked across your courses.</p>
			<button type="button" onClick={() => router.push("/today")} className="mt-3 rounded border px-2.5 py-1 text-sm hover:bg-accent">Start from Today</button>
		</div>
	);

	const stateOf = (id: string): ConceptSummary["state"] => stateById.get(id) ?? "planned";
	const dock = selected ? "right-3 lg:right-[calc(23rem+0.875rem)]" : "right-3";
	return (
		<div ref={root} className="relative h-dvh overflow-hidden bg-[#05070d] font-prose" data-testid="concept-map">
			<div ref={wrap} className="absolute inset-0">
				<canvas ref={cv} className="absolute inset-0 h-full w-full touch-none" style={{ cursor }} data-testid="concept-map-canvas"
					onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const [x, y] = pos(e); eng.current?.pointerDown(x, y); }}
					onPointerMove={(e) => { const [x, y] = pos(e); const c = eng.current?.pointerMove(x, y); if (c) setCursor(c); }}
					onPointerUp={(e) => { const [x, y] = pos(e); eng.current?.pointerUp(x, y); }}
					onPointerLeave={() => eng.current?.pointerLeave()}
					onDoubleClick={(e) => { const [x, y] = pos(e); eng.current?.dblclick(x, y); }}
					onWheel={(e) => { const [x, y] = pos(e); eng.current?.wheel(x, y, e.deltaX, e.deltaY, e.ctrlKey, e.shiftKey); }} />
			</div>
			<div className={toolbarClass(!!selected)} data-testid="concept-toolbar">
				<div className="pointer-events-auto flex items-center gap-2" data-reserve><SidebarToggle /></div>
				<div ref={searchBox} className="pointer-events-auto relative" data-reserve>
					<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#9aa4c0" strokeWidth="1.6" className="absolute left-[11px] top-[9px]" aria-hidden><circle cx="7" cy="7" r="4.6" /><path d="m10.5 10.5 3.5 3.5" /></svg>
					<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search concepts" aria-label="Find a concept" data-testid="concept-search"
						onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) { e.preventDefault(); go(matches[0].id); } if (searchCloses({ type: "key", key: e.key })) setQuery(""); }}
						className="h-[34px] w-44 rounded-lg border border-[#434a60] bg-[rgba(11,16,32,0.88)] pl-[34px] pr-3 text-sm text-[#e9edf8] outline-none backdrop-blur placeholder:text-white/40 focus:border-[#8d97b3] sm:w-[300px]" />
					{query.trim() && (
						<ul className="absolute inset-x-0 top-[38px] z-20 overflow-hidden rounded-lg border border-white/[0.12] bg-[#0b1020] text-[13.5px] text-[#e9edf8]" data-testid="concept-search-results">
							{matches.length ? matches.map((m) => <li key={m.id}><button type="button" className="w-full px-3 py-[7px] text-left hover:bg-[#1a2238]" onClick={() => go(m.id)}>{withEnglish(m.label, english)}{m.via && <span className="ml-1 text-[#a3acc4]" data-testid="concept-search-via">(also called {m.via})</span>}</button></li>)
								: <li className="px-3 py-[7px] text-[#a3acc4]" data-testid="concept-search-none">No concept called “{query.trim()}”.</li>}
						</ul>
					)}
				</div>
				{courses.length > 0 && (
					<select value={course ?? ""} aria-label="Show one course" data-reserve data-testid="concept-courses" style={{ colorScheme: "dark" }}
						onChange={(e) => { const v = e.target.value; if (v === REVIEW) void review(); else setCourse(v || null); }}
						className={`pointer-events-auto h-[34px] rounded-lg border border-[#434a60] bg-[rgba(11,16,32,0.88)] px-2.5 text-sm text-[#e9edf8] outline-none backdrop-blur hover:border-[#8d97b3] focus:border-[#8d97b3] ${course ? "font-semibold" : ""}`}>
						<option value="">All courses · {data.nodes.length} ideas</option>
						{allCourses.map(([slug, title]) => <option key={slug} value={slug} disabled={!courses.some(([s]) => s === slug)}>{title}</option>)}
						<option value={REVIEW} disabled={reviewing} data-testid="mixed-review">Mixed review</option>
					</select>
				)}
				<button type="button" onClick={() => router.push("/graph")} title="What your sessions established: claims and the reasoning between them. Import notes and pick things to practise there." data-reserve data-testid="open-graph"
					className={`pointer-events-auto h-[34px] rounded-lg border border-[#434a60] bg-[rgba(11,16,32,0.88)] px-2.5 text-sm text-[#e9edf8] backdrop-blur hover:border-[#8d97b3]`}>Knowledge graph</button>
					{(unsorted > 0 || sorting) && <button type="button" disabled={sorting} onClick={() => void sortNow()} title={sort?.error ? `Last sort stopped: ${sort.error}` : "Place the new ideas in topics and link them to related ones. The app also does this by itself after new material."} data-reserve data-testid="concept-sort"
						className="pointer-events-auto h-[34px] rounded-lg border border-[#434a60] bg-[rgba(11,16,32,0.88)] px-2.5 text-sm text-[#e9edf8] backdrop-blur hover:border-[#8d97b3] disabled:cursor-default disabled:text-[#a3acc4]">{sortLabel(unsorted, sort)}</button>}
				{selected && crumb.length > 0 && <button type="button" onClick={() => eng.current?.fitCrumb()} title="Zoom to this topic" className={`pointer-events-auto max-w-[22rem] truncate px-3 py-1.5 text-left text-[13px] leading-snug text-[#a3acc4] hover:text-white ${glass}`} data-reserve data-testid="concept-breadcrumb">Topic: {crumbText(crumb)}</button>}
			</div>
			<div className="pointer-events-none absolute inset-x-0 bottom-[18px] flex justify-center px-3">
				<div className={`${glass} hidden max-w-full truncate rounded-full px-4 py-[7px] text-[13.5px] text-[#c9d3ee] transition-opacity duration-700 sm:block ${selected ? "lg:mr-[23rem]" : ""} ${hintSeen ? "pointer-events-none opacity-0" : ""}`} {...(hintSeen ? {} : { "data-reserve": true })} aria-hidden={hintSeen} data-testid="concept-hint"><b className="font-semibold text-white">{hint.head}</b> · {hint.rest}</div>
			</div>
			<div className="pointer-events-none absolute bottom-3 left-3 flex flex-col items-start gap-2" data-testid="concept-legend">
				<button type="button" className={`pointer-events-auto grid size-9 place-items-center text-[15px] text-[#d8def0] hover:bg-[#1a2238] ${glass}`} aria-label="What the map shows" aria-expanded={keyOpen} title="What the map shows" onClick={toggleKey} data-reserve data-testid="concept-key">?</button>
				{keyOpen && <div className="pointer-events-auto w-[min(392px,calc(100vw-1.5rem))] rounded-xl border border-white/[0.12] bg-[rgba(11,16,32,0.88)] px-3.5 pb-[11px] pt-2.5 text-[#e9edf8] backdrop-blur-md" data-reserve data-testid="concept-key-card">
				<div className="block">
					<p className="mb-2 text-[13px] text-[#c5ccdf]"><b className="font-semibold text-[#e9edf8]">Clouds</b> are topics · <b className="font-semibold text-[#e9edf8]">dot colour</b> is how well you know it · <b className="font-semibold text-[#e9edf8]">hollow</b> means not studied yet · <b className="font-semibold text-[#e9edf8]">arrows</b> point to what needs them</p>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
						<span><i className="mr-1.5 inline-block size-[11px] rounded-full border-2 border-know-none align-[-1px]" />Not yet</span>
						<span><i className="mr-1.5 inline-block size-[11px] rounded-full bg-know-learning align-[-1px]" />Learning</span>
						<span><i className="mr-1.5 inline-block size-[11px] rounded-full bg-know-solid align-[-1px]" />Known well</span>
						<span><i className="mr-1.5 inline-block size-[11px] rounded-full bg-know-shaky align-[-1px]" />Shaky</span>
					</div>
					<div className="mb-[3px] mt-[9px] h-1.5 rounded-[3px]" style={{ background: "linear-gradient(90deg,var(--know-none),var(--know-learning) 45%,var(--know-solid) 85%)" }} />
					<div className="flex justify-between text-xs text-[#a3acc4]"><span>Not yet</span><span>Known well</span></div>
					<details className="mt-1.5 text-[12.5px] text-[#c5ccdf]">
						<summary className="cursor-pointer text-[#a3acc4]">Line types</summary>
						{KEY.map(([t, label]) => <div key={t} className="mt-1 flex items-center gap-2"><s className="inline-block w-[22px] border-t-2" style={{ borderColor: LINE_CSS[t] }} />{label}</div>)}
						<div className="mt-1 flex items-center gap-2"><s className="inline-block w-[22px] border-t-2" style={{ borderColor: PRE_CSS }} />you need first (selected)</div>
						<div className="mt-1 flex items-center gap-2"><s className="inline-block w-[22px] border-t-2" style={{ borderColor: OPENS_CSS }} />it opens (selected)</div>
					</details>
				</div>
			</div>}
			</div>
			<div className={`pointer-events-none absolute bottom-3 flex items-end gap-2 ${dock}`}>
				<div className={`pointer-events-auto flex flex-col overflow-hidden ${glass}`} data-reserve>
					<button type="button" className="grid size-9 place-items-center text-lg text-[#d8def0] hover:bg-[#1a2238]" aria-label="Zoom in" onClick={() => eng.current?.zoomBy(1.6)}>+</button>
					<button type="button" className="grid size-9 place-items-center border-t border-white/[0.12] text-lg text-[#d8def0] hover:bg-[#1a2238]" aria-label="Zoom out" onClick={() => eng.current?.zoomBy(1 / 1.6)}>−</button>
					<button type="button" className="grid size-9 place-items-center border-t border-white/[0.12] text-[13px] text-[#d8def0] hover:bg-[#1a2238]" aria-label="Fit all" onClick={() => eng.current?.fit()}>Fit</button>
				</div>
				<canvas ref={mini} className={`pointer-events-auto h-[120px] w-[176px] cursor-pointer rounded-[10px] border border-white/[0.12] bg-[rgba(10,14,28,0.78)] ${zoomed ? "hidden sm:block" : "hidden"}`} style={{ width: 176, height: 120 }} data-reserve data-testid="concept-minimap"
					onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const r = e.currentTarget.getBoundingClientRect(); eng.current?.miniDown(e.clientX - r.left, e.clientY - r.top); }}
					onPointerMove={(e) => { if (e.buttons) { const r = e.currentTarget.getBoundingClientRect(); eng.current?.miniMove(e.clientX - r.left, e.clientY - r.top); } }} />
			</div>
			{tip && !selected && <div className="pointer-events-none absolute z-10 max-w-[340px] rounded-lg border border-white/[0.12] bg-[#0b1020] px-[11px] py-2 text-[13px] text-[#e9edf8]" style={{ left: Math.min(tip.x + 14, (wrap.current?.clientWidth ?? 800) - 350), top: tip.y + 16 }}><b className="block font-semibold">{tip.title}</b><span className="text-[#a3acc4]">{tip.body}</span></div>}
			{selected && (
				<aside className="absolute inset-x-0 bottom-0 z-30 max-h-[65dvh] overflow-y-auto border-t border-white/[0.12] bg-[rgba(11,16,32,0.94)] px-4 pb-6 pt-4 shadow-2xl backdrop-blur-xl lg:inset-y-0 lg:left-auto lg:right-0 lg:max-h-none lg:w-[23rem] lg:border-l lg:border-t-0" data-reserve data-testid="concept-map-panel">
					<ConceptPanel name={selected} gloss={data.nodes.find((n) => n.id === selected)?.summary} compact known={data.nodes.map((n) => n.id)} onOpen={(n) => eng.current?.select(n, true)} onClose={() => eng.current?.select(null)}
						chain={chain && (
							<div className="flex flex-col gap-4" data-testid="concept-chain">
								<ChainList title="Needs first" farTitle="Needs, further back" group={chain.needs} state={stateOf} onOpen={(id) => eng.current?.select(id, true)} />
								<ChainList title="Opens up" farTitle="Opens, further along" group={chain.opens} state={stateOf} onOpen={(id) => eng.current?.select(id, true)} />
								{chain.loop.length > 0 && <p className="font-prose text-[13px] text-muted-foreground" data-testid="concept-loop">{[...chain.loop, selected].join(" and ")} are learned together, so they are listed here only once.</p>}
							</div>
						)} />
					{(() => { const n = data.nodes.find((x) => x.id === selected); return n && n.p ? <MoveToTopic node={{ id: n.id, p: n.p }} groups={data.groups} onMoved={() => void load()} /> : null; })()}
				</aside>
			)}
		</div>
	);
}
