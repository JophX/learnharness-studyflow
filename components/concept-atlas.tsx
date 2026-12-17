"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SidebarToggle } from "@/components/sidebar";
import { ConceptPanel, ROLE_ORDER, useConcept } from "@/components/concept-panel";
import { cn } from "@/lib/utils";
import { LINK_ROLE_LABEL, type ConceptRole, type ConceptSummary } from "@/src/core";

const W = 640, H = 420;
const FILL: Record<ConceptSummary["state"], string> = { solid: "fill-know-solid", learning: "fill-know-learning", shaky: "fill-know-shaky", planned: "fill-know-none/40" };

/** Where each kind of link sits around the centre: what it needs above, what it opens below, sideways links at the sides. */
const SECTOR: Record<ConceptRole, number> = {
	needs: -Math.PI / 2, "part-of": -Math.PI / 2 - 0.6, uses: -Math.PI / 2 + 0.6,
	"leads-to": Math.PI / 2, "has-part": Math.PI / 2 + 0.6, "used-for": Math.PI / 2 - 0.6,
	"same-as": 0, contrast: Math.PI, related: Math.PI * 0.82,
};
const EDGE: Record<ConceptRole, string> = {
	needs: "stroke-sky-400/70", "leads-to": "stroke-sky-400/40", uses: "stroke-violet-400/60", "used-for": "stroke-violet-400/60",
	"part-of": "stroke-teal-400/60", "has-part": "stroke-teal-400/60", "same-as": "stroke-emerald-400/80", contrast: "stroke-amber-400/80", related: "stroke-foreground/20",
};

/** A name broken into lines of about `max` characters at word boundaries, so a label shows in full instead of being cut with an ellipsis. A single longer word stays whole. */
export function wrapLabel(name: string, max: number): string[] {
	const out: string[] = [];
	let cur = "";
	for (const w of name.split(/\s+/).filter(Boolean)) {
		if (cur && cur.length + 1 + w.length > max) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
	}
	if (cur) out.push(cur);
	return out;
}

const CHAR_W = 6.9, LINE_H = 14; // the app's 13px prose face, in real pixels
export interface AtlasNode { name: string; role: ConceptRole; x: number; y: number; side: -1 | 0 | 1; lines: string[]; lx: number; ly: number; box: { x0: number; y0: number; x1: number; y1: number } }

/** Lay the neighbours out in real pixels for a box of w x h, and move each label so none overlaps another label, the centre name, or the box edge. */
export function layoutAtlas(concept: Pick<ConceptSummary, "links" | "name">, w: number, h: number): AtlasNode[] {
	const byRole = new Map<ConceptRole, string[]>();
	const seen = new Set<string>();
	for (const role of ROLE_ORDER) {
		for (const l of concept.links) {
			if ((l.role ?? "related") !== role || seen.has(l.other)) continue;
			if (role === "related" && (byRole.get(role)?.length ?? 0) >= 5) continue;
			seen.add(l.other);
			byRole.set(role, [...(byRole.get(role) ?? []), l.other]);
		}
	}
	const rx = Math.max(110, w / 2 - 135), ry = Math.max(90, h / 2 - 55);
	const out: AtlasNode[] = [];
	const taken: AtlasNode["box"][] = [];
	const cw = concept.name.length * 16 * 0.5 + 4;
	taken.push({ x0: w / 2 - cw / 2, x1: w / 2 + cw / 2, y0: h / 2 - 34, y1: h / 2 - 4 });
	for (const [role, names] of byRole) {
		const centre = SECTOR[role];
		const spread = Math.min(1.1, 0.28 * (names.length - 1));
		names.slice(0, 7).forEach((name, i) => {
			const a = names.length === 1 ? centre : centre - spread / 2 + (spread * i) / (Math.min(names.length, 7) - 1);
			const k = 0.85 + ((i % 2) * 0.17);
			const x = w / 2 + Math.cos(a) * rx * k, y = h / 2 + Math.sin(a) * ry * k;
			const side: -1 | 0 | 1 = Math.cos(a) > 0.35 ? 1 : Math.cos(a) < -0.35 ? -1 : 0;
			const lines = wrapLabel(name, side ? 16 : 24);
			const bw = Math.max(...lines.map((l) => l.length)) * CHAR_W, bh = lines.length * LINE_H;
			const x0 = side > 0 ? x + 9 : side < 0 ? x - 9 - bw : x - bw / 2;
			const below = Math.sin(a) > 0;
			const y0 = side ? y - bh / 2 : below ? y + 9 : y - 9 - bh;
			// Keep inside the box horizontally; then step the label up/down until it is clear of the others and the box edge.
			const cx0 = Math.min(Math.max(x0, 2), Math.max(2, w - bw - 2));
			const hit = (yy: number) => yy < 2 || yy + bh > h - 2 || taken.some((t) => cx0 < t.x1 + 3 && cx0 + bw > t.x0 - 3 && yy < t.y1 + 1 && yy + bh > t.y0 - 1);
			let top = y0;
			for (let step = 0; step < 24 && hit(top); step++) top = y0 + (step % 2 ? 1 : -1) * Math.ceil((step + 1) / 2) * (LINE_H - 2);
			const box = { x0: cx0, y0: top, x1: cx0 + bw, y1: top + bh };
			taken.push(box);
			const anchorX = side > 0 ? cx0 : side < 0 ? cx0 + bw : cx0 + bw / 2;
			out.push({ name, role, x, y, side, lines, lx: anchorX, ly: top + 11, box });
		});
	}
	return out;
}

/** The neighbourhood as a picture: one ring, links placed by what they mean, coloured by kind. Drawn in real pixels (viewBox = box), so the text keeps the app's size at any width. */
function Neighbourhood({ concept, neighbours, onOpen }: { concept: ConceptSummary; neighbours: ConceptSummary[]; onOpen: (n: string) => void }) {
	const state = useMemo(() => new Map(neighbours.map((n) => [n.name, n.state])), [neighbours]);
	const host = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(W);
	useEffect(() => {
		const el = host.current;
		if (!el) return;
		const measure = () => setWidth(Math.max(320, Math.round(el.clientWidth)));
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);
	const height = Math.round(Math.min(560, Math.max(340, width * 0.62)));
	const placed = useMemo(() => layoutAtlas(concept, width, height), [concept, width, height]);
	if (!placed.length) return null;
	return (
		<div ref={host} className="w-full">
		<svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="max-w-full select-none overflow-visible" role="img" aria-label={`How ${concept.name} connects`} data-testid="atlas-graph">
			{placed.map((p) => <line key={`e:${p.name}`} x1={width / 2} y1={height / 2} x2={p.x} y2={p.y} className={cn("stroke-[1.5]", EDGE[p.role], p.role === "related" && "[stroke-dasharray:3_4]")} />)}
			{placed.map((p) => (
				<g key={p.name} className="cursor-pointer" onClick={() => onOpen(p.name)}>
					<circle cx={p.x} cy={p.y} r={5} className={FILL[state.get(p.name) ?? "planned"]} />
					<text x={p.lx} y={p.ly} textAnchor={p.side > 0 ? "start" : p.side < 0 ? "end" : "middle"} className="fill-foreground font-prose text-[13px] hover:underline" data-testid="atlas-label">
						{p.lines.map((t, i) => <tspan key={i} x={p.lx} dy={i === 0 ? 0 : LINE_H}>{t}</tspan>)}
					</text>
				</g>
			))}
			<g transform={`translate(${width / 2},${height / 2})`}>
				<circle r={9} className={FILL[concept.state]} />
				<text y={-16} textAnchor="middle" className="fill-foreground font-prose text-[16px] font-semibold">{concept.name}</text>
			</g>
		</svg>
		</div>
	);
}

export function ConceptAtlas({ name }: { name: string }) {
	const router = useRouter();
	const { data } = useConcept(name);
	const open = (n: string) => router.push(`/concept/${encodeURIComponent(n)}`);
	const legend = useMemo(() => [...new Set((data?.concept.links ?? []).map((l) => l.role ?? "related"))], [data]);
	return (
		<div className="flex h-dvh flex-col" data-testid="concept-atlas">
			<header className="lh-drag flex items-center gap-3 px-4 py-3">
				<SidebarToggle />
				<button type="button" onClick={() => router.push("/concepts")} className="text-xs uppercase tracking-wider text-muted-foreground hover:text-foreground">Concepts</button>
				<span className="text-muted-foreground">/</span>
				<span className="truncate text-sm">{name}</span>
			</header>
			<div className="flex-1 overflow-y-auto">
				<div className="grid w-full max-w-page gap-10 px-4 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(24rem,30rem)]">
					<div className="flex flex-col gap-3">
						{data && <p className="text-sm text-muted-foreground" data-testid="atlas-caption">Each name is an idea connected to {name}. Click one to open it. The colour of a line says how they relate (key below).</p>}
						{data && <Neighbourhood concept={data.concept} neighbours={data.neighbours} onOpen={open} />}
						{legend.length > 0 && (
							<ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
								{legend.map((r) => <li key={r} className="flex items-center gap-1.5"><svg width="18" height="6"><line x1="0" y1="3" x2="18" y2="3" className={cn("stroke-2", EDGE[r])} /></svg>{LINK_ROLE_LABEL[r]}</li>)}
							</ul>
						)}
						{data && (data.concept.docs?.length ?? 0) > 0 && (
							<section className="mt-4" data-testid="atlas-courses">
								<h2 className="lh-label">What your courses say about it</h2>
								<div className="mt-2 grid gap-3 sm:grid-cols-2">
									{[...new Map([
										...(data.concept.docs ?? []).map((d) => ({ ...d, as: data.concept.name })),
										// The same idea under another name (a Swedish course's term) is the same idea in that course.
										...data.neighbours.filter((n) => data.concept.links.some((l) => l.other === n.name && l.role === "same-as")).flatMap((n) => (n.docs ?? []).map((d) => ({ ...d, as: n.name }))),
									].map((d) => [`${d.folder}:${d.as}`, d])).values()].map((d) => (
										<button key={`${d.folder}:${d.as}`} type="button" onClick={() => router.push(`/doc/${d.doc}?s=${d.section}&c=${encodeURIComponent(d.as)}`)} className="rounded-lg border p-3 text-left hover:bg-accent/40">
											<span className="block text-xs uppercase tracking-wider text-muted-foreground">{d.folderTitle}{d.as !== data.concept.name ? ` · as “${d.as}”` : ""}</span>
											<span className="mt-1 block font-prose text-[0.95rem] leading-snug">{d.snippet}</span>
											<span className="mt-1 block text-xs text-muted-foreground">{d.docTitle}{d.page ? `, p. ${d.page}` : ""} · open the page</span>
										</button>
									))}
								</div>
							</section>
						)}
					</div>
					<aside className="pt-2">
						<ConceptPanel name={name} onOpen={open} known={data?.neighbours.map((n) => n.name) ?? []} />
					</aside>
				</div>
			</div>
		</div>
	);
}
