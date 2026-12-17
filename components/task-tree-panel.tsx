"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { layoutTree, R, type TaskTreeView } from "@/src/core/task-tree";

/** What a row says when the pointer rests on it: the two states the picture does not explain by itself. */
function hintFor(st: string, folded: boolean): string | undefined {
	if (st === "ahead") return "Not reached yet. It breaks down into steps when you get here.";
	if (st === "tried") return "Tried and learned from";
	if (folded) return "Done. Click to see its steps.";
	return undefined;
}

/**
 * The picture itself, with no data fetching, so a page can draw it from a plain view (the static render the design was
 * checked against). The only interaction is folding a finished step open or shut.
 */
export function TaskTreeScene({ view, width = 380, toggled, onToggle, glow = true }: { view: TaskTreeView; width?: number; toggled?: ReadonlySet<string>; onToggle?: (id: string) => void; glow?: boolean }) {
	const lay = layoutTree(view, { width, ...(toggled ? { toggled } : {}) });
	const stepsOf = (r: (typeof lay.rows)[number]) => r.node.children.length > 0 && r.st === "done";
	return (
		<div className="tt-tree" style={{ height: lay.height }}>
			{glow && lay.now && <div className="tt-glow" style={{ left: lay.now.x + 60, top: lay.now.cy }} />}
			<svg width={width} height={lay.height} viewBox={`0 0 ${width} ${lay.height}`} aria-hidden="true">
				{lay.edges.map((e, i) => <path key={`b${i}`} className={`tt-edge ${e.kind}`} d={e.d} />)}
				{lay.edges.map((e, i) => (e.thread && e.kind !== "merge" ? <path key={`t${i}`} className="tt-edge thread" d={e.d} /> : null))}
				{lay.rows.map((r) => (
					<g key={r.node.id}>
						{r.st === "now" && <circle className="tt-halo" cx={r.x} cy={r.cy} r={9} />}
						<circle className={`tt-dot ${r.st}`} cx={r.x} cy={r.cy} r={r.depth <= 1 ? R + 1 : R} />
					</g>
				))}
			</svg>
			{lay.rows.map((r) => {
				const folds = r.folded || stepsOf(r);
				const aside = r.hidden ? `${r.hidden.steps} ${r.hidden.steps === 1 ? "step" : "steps"}${r.hidden.tried ? `, ${r.hidden.tried} tried` : ""}` : r.node.aside;
				const hint = hintFor(r.st, r.folded);
				return (
					<div
						key={r.node.id}
						className={`tt-node tt-d${Math.min(r.depth, 7)} tt-st-${r.st}${folds ? " tt-folds" : ""}`}
						data-id={r.node.id}
						style={{ top: r.y + (r.depth <= 1 ? 7 : 4), left: r.x + 13 }}
						title={hint}
						onClick={folds && onToggle ? () => onToggle(r.node.id) : undefined}
					>
						<div className="tt-row">
							<span className="tt-t">{r.node.title}</span>
							{aside && <span className="tt-aside">{aside}</span>}
						</div>
					</div>
				);
			})}
		</div>
	);
}

/** The header (what is happening now, what it stands on, what comes after), the picture, the legend. */
export function TaskTreeBody({ view, width, swap }: { view: TaskTreeView; width?: number; swap?: boolean }) {
	const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
	const onToggle = useCallback((id: string) => setToggled((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; }), []);
	const wrapRef = useRef<HTMLDivElement>(null);
	const lay = layoutTree(view, { ...(width ? { width } : {}), toggled });
	const nowY = lay.now?.cy;
	useLayoutEffect(() => {
		const el = wrapRef.current;
		if (!el || nowY === undefined) return;
		if (nowY > el.scrollTop + el.clientHeight - 60 || nowY < el.scrollTop + 20) el.scrollTo({ top: Math.max(0, nowY - el.clientHeight * 0.55), behavior: "smooth" });
	}, [nowY]);
	const { now } = view;
	return (
		<>
			<div className="tt-now">
				<div className="tt-k">{now.finished ? "Done" : "Now"}</div>
				<div className={`tt-say${swap ? " tt-swap" : ""}`}>{now.say}</div>
				<div className="tt-rel">
					{now.uses && (<><span>Uses</span><span>{now.uses}</span></>)}
					{now.then && (<><span>Then</span><span>{now.then}</span></>)}
				</div>
			</div>
			<div className="tt-wrap" ref={wrapRef}>
				<TaskTreeScene view={view} {...(width ? { width } : {})} toggled={toggled} onToggle={onToggle} />
			</div>
			<div className="tt-legend">
				<span><i style={{ background: "var(--tt-thread)" }} />where you are</span>
				<span><i style={{ background: "var(--tt-done)" }} />done</span>
				<span><i style={{ border: "1.5px dotted var(--tt-explored)" }} />tried, learned from</span>
			</div>
		</>
	);
}

/**
 * The side panel of a lesson chat. It reads the tree from the server when the chat opens, when a turn ends and every few
 * seconds while the teacher is working, so a step closing shows within a moment. No chat plan, nothing drawn, no space taken.
 */
export function TaskTreePanel({ chatId, busy, refreshKey }: { chatId: string; busy: boolean; refreshKey: number }) {
	const [view, setView] = useState<TaskTreeView | null>(null);
	const [width, setWidth] = useState(380);
	const [swap, setSwap] = useState(false);
	const prevSay = useRef<string | null>(null);
	const ref = useRef<HTMLElement>(null);
	const load = useCallback(async () => {
		try {
			const r = await fetch(`/api/chats/${chatId}/tree`, { cache: "no-store" });
			if (!r.ok) return;
			const j = (await r.json()) as { view: TaskTreeView | null };
			setView(j.view);
			const say = j.view?.now.say ?? null;
			setSwap(prevSay.current !== null && say !== prevSay.current);
			prevSay.current = say;
		} catch { /* the panel is a picture; a missed read is read again at the next turn */ }
	}, [chatId]);
	useEffect(() => { void load(); }, [load, refreshKey, busy]);
	useEffect(() => {
		if (!busy) return;
		const t = setInterval(() => void load(), 6000);
		return () => clearInterval(t);
	}, [busy, load]);
	useEffect(() => {
		const el = ref.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver((e) => { const w = Math.round(e[0]?.contentRect.width ?? 0); if (w > 200) setWidth(w); });
		ro.observe(el);
		return () => ro.disconnect();
	}, [view === null]);
	if (!view) return null;
	return (
		<aside ref={ref} className="tt hidden w-[380px] shrink-0 border-l border-[var(--tt-line)] min-[73.75rem]:flex" aria-label="Where you are in this task" data-task-tree>
			<TaskTreeBody view={view} width={width} swap={swap} />
		</aside>
	);
}
