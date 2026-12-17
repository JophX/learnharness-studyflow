"use client";

import { groupDocPlaces } from "@/src/core/doc-places";
import { ConceptName } from "@/components/concept-name";
import { fmtDate } from "@/src/core/when";
import { LEVEL_FOR_LEARNER } from "@/src/core/learner-model";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightIcon, BookOpenTextIcon, ChevronRightIcon, PlusIcon, XIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { SessionStarter } from "@/components/start-session";
import { useModelCatalog } from "@/components/model-catalog";
import { savedSlotsConfigured } from "@/components/setup-cta";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { ConnectionRoute } from "@/components/connection-route";
import { cn } from "@/lib/utils";
import { ConceptPlain, linkLabeller } from "@/components/concept-plain";
import { Button } from "@/components/ui/button";
import { linkHeading, type ConceptLinkType, type ConceptLinkView, type ConceptRole, type ConceptSummary } from "@/src/core";
import { failAction } from "@/components/action-notice";

export interface ConceptPayload {
	concept: ConceptSummary;
	path: ConceptSummary[];
	neighbours: ConceptSummary[];
	definitions: { definition: string; doc: string; docTitle: string; folderTitle: string }[];
}

/** The order the groups are shown in: what to know first, then what it opens, then the sideways links. */
export const ROLE_ORDER: ConceptRole[] = ["needs", "same-as", "contrast", "uses", "used-for", "part-of", "has-part", "leads-to", "related"];

export const STATE_DOT: Record<ConceptSummary["state"], string> = {
	solid: "bg-know-solid",
	learning: "bg-know-learning",
	shaky: "bg-know-shaky",
	planned: "ring-1 ring-inset ring-know-none",
};
export const STATE_WORD: Record<ConceptSummary["state"], string> = { solid: "solid", learning: "learning", shaky: "shaky", planned: "not studied yet" };


export function StateDot({ state, className }: { state: ConceptSummary["state"]; className?: string }) {
	return <span aria-label={STATE_WORD[state]} title={STATE_WORD[state]} className={cn("inline-block size-2 shrink-0 rounded-full", STATE_DOT[state], className)} />;
}

const CONCEPT_LINE_DWELL_MS = 2000;

/** The personal one-liner for a concept: the cached text at once; asks again a few times while a new one is being written. */
export function useConceptLine(name: string | null): { line: string | undefined; settled: boolean } {
	const [line, setLine] = useState<string | undefined>(undefined);
	const [settled, setSettled] = useState(false);
	useEffect(() => {
		setLine(undefined);
		setSettled(false);
		if (!name) return;
		let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
		const load = async (tries: number, ask = false): Promise<void> => {
			try {
				const res = await fetch(`/api/concepts/${encodeURIComponent(name)}/line`, ask ? { method: "POST" } : { cache: "no-store" });
				if (!res.ok || !alive) { if (alive) setSettled(true); return; }
				const b = (await res.json()) as { line: string | null; refreshing: boolean; stale?: boolean };
				if (!alive) return;
				if (b.line) setLine(b.line);
				// Reading costs nothing; a new line is written only when the learner stays on the concept (not while clicking past it).
				if (b.stale && !ask) { timer = setTimeout(() => void load(tries, true), CONCEPT_LINE_DWELL_MS); return; }
				if (b.refreshing && tries < 6) timer = setTimeout(() => void load(tries + 1), 3000);
				else setSettled(true);
			} catch { if (alive) setSettled(true); /* the panel works without it */ }
		};
		void load(0);
		return () => { alive = false; if (timer) clearTimeout(timer); };
	}, [name]);
	return { line, settled };
}

export function useConcept(name: string | null) {
	const [data, setData] = useState<ConceptPayload | null>(null);
	const [missing, setMissing] = useState(false);
	const load = useCallback(async () => {
		if (!name) return;
		const res = await fetch(`/api/concepts/${encodeURIComponent(name)}`, { cache: "no-store" });
		if (res.status === 404) { setMissing(true); setData(null); return; }
		if (res.ok) { setMissing(false); setData((await res.json()) as ConceptPayload); }
	}, [name]);
	useEffect(() => { setData(null); void load(); }, [load]);
	useServerEvent("chats-changed", () => void load());
	return { data, missing, reload: load };
}

/** Start a teaching session about one concept, with its connections in the opening message. */
export function useAskTeacher() {
	const router = useRouter();
	const [starter] = useState(() => new SessionStarter());
	const [busy, setBusy] = useState(false);
	const { catalog } = useModelCatalog();
	const { open: openSettings } = useSettingsDialog();
	const ask = useCallback(async (opts: { title: string; displayTitle: string; folder?: string; kind?: "practice" }) => {
		// Claude on click, and only when there is a model to click: with none set up, open Settings → Providers
		// (Claude Code works with the Claude login) instead of a session that cannot run.
		if (catalog && !savedSlotsConfigured(catalog.slots)) {
			openSettings("keys", undefined, "Asking Claude needs a model, and none is set up yet. Claude Code works with your Claude login; or add a provider key below. Everything else in the app is free and works without one.");
			return;
		}
		setBusy(true);
		try {
			router.push(await starter.start({ title: opts.title, displayTitle: opts.displayTitle, ...(opts.folder ? { folder: opts.folder } : {}), ...(opts.kind ? { kind: opts.kind } : {}) }, fetch));
		} catch {
			setBusy(false);
		}
	}, [router, starter, catalog, openSettings]);
	return { ask, busy };
}

export function conceptLesson(c: ConceptSummary, defs: ConceptPayload["definitions"]): string {
	const needs = c.links.filter((l) => l.role === "needs" && l.evidence !== "statistical").map((l) => l.other);
	const usedWith = c.links.filter((l) => l.role === "needs" && l.evidence === "statistical").map((l) => l.other);
	const same = c.links.filter((l) => l.role === "same-as").map((l) => l.other);
	const contrast = c.links.filter((l) => l.role === "contrast").map((l) => l.other);
	const where = groupDocPlaces(c.docs ?? []);
	return [
		`Teach me "${c.name}" from my own course material, and tie it to my other courses.`,
		where.length ? `It appears in my documents: ${where.join(", ")}.` : "",
		defs[0] ? `My material defines it like this: ${defs[0].definition}` : "",
		needs.length ? `It needs: ${needs.join(", ")}.` : "",
		usedWith.length ? `My pages on it often use: ${usedWith.join(", ")}.` : "",
		same.length ? `The same idea appears as: ${same.join(", ")}.` : "",
		contrast.length ? `Do not confuse it with: ${contrast.join(", ")}.` : "",
		"Start from what I already hold, and look up where else it shows up in my other courses.",
	].filter(Boolean).join(" ");
}

/** A closed-by-default section: the least on screen until the learner asks for more. */
function Fold({ title, count, testid, children }: { title: string; count?: number; testid?: string; children: ReactNode }) {
	return (
		<details className="group/fold" {...(testid ? { "data-testid": testid } : {})}>
			<summary className="lh-label flex cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
				<ChevronRightIcon className="size-3 transition-transform group-open/fold:rotate-90" />{title}{count !== undefined ? ` (${count})` : ""}
			</summary>
			<div className="mt-1.5">{children}</div>
		</details>
	);
}

const LINKS_SHOWN = 5;

/** A group's links: the first few at once, the rest behind "Show all", so a long list never fills the panel. */
function LinkList({ links, label, onOpen, folderOf, here, heading }: { links: ConceptLinkView[]; label: (name: string) => string; onOpen: (name: string) => void; folderOf: (name: string) => string[]; here: string[]; heading: string }) {
	const [all, setAll] = useState(false);
	const shown = all ? links : links.slice(0, LINKS_SHOWN);
	return (
		<>
			<ul className="divide-y divide-border/50">
				{shown.map((l) => <LinkRow key={`${heading}:${l.other}`} link={l} label={label(l.other)} onOpen={onOpen} folderOf={folderOf} here={here} />)}
			</ul>
			{links.length > LINKS_SHOWN && !all && <button type="button" onClick={() => setAll(true)} className="mt-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" data-testid="links-show-all">Show all {links.length}</button>}
		</>
	);
}

function LinkRow({ link, label, onOpen, folderOf, here }: { link: ConceptLinkView; label: string; onOpen: (name: string) => void; folderOf: (name: string) => string[]; here: string[] }) {
	const elsewhere = folderOf(link.other).filter((f) => !here.includes(f));
	return (
		<li className="group py-1.5">
			<button type="button" onClick={() => onOpen(link.other)} className="flex w-full flex-wrap items-baseline gap-x-1.5 text-left" data-testid="concept-link">
				<span className="font-prose text-[0.95rem] text-foreground underline decoration-foreground/20 underline-offset-2 group-hover:decoration-foreground/60">{label}</span>
				{elsewhere.length > 0 && <span className="text-xs text-muted-foreground">in {elsewhere.slice(0, 2).join(", ")}</span>}
				{link.evidence === "suggested" && <span className="ml-auto shrink-0 text-xs italic text-muted-foreground">unconfirmed</span>}
				{link.source === "you" && <span className="ml-auto shrink-0 text-xs text-muted-foreground">added by you</span>}
			</button>
			{link.how && link.evidence !== "statistical" && <p className="mt-0.5 font-prose text-sm leading-snug text-muted-foreground">{link.how}</p>}
		</li>
	);
}

const LINK_CHOICES: { type: ConceptLinkType; label: string; flip?: boolean }[] = [
	{ type: "prerequisite", label: "needs first", flip: true },
	{ type: "prerequisite", label: "leads to" },
	{ type: "same-as", label: "is the same idea as" },
	{ type: "contrast", label: "contrasts with" },
	{ type: "application", label: "is used for" },
	{ type: "part-of", label: "is part of" },
	{ type: "related", label: "is related to" },
];

function AddLink({ name, known }: { name: string; known: string[] }) {
	const [open, setOpen] = useState(false);
	const [choice, setChoice] = useState(0);
	const [other, setOther] = useState("");
	const [how, setHow] = useState("");
	const [saving, setSaving] = useState(false);
	const save = async () => {
		const c = LINK_CHOICES[choice]!;
		if (!other.trim()) return;
		setSaving(true);
		const [a, b] = c.flip ? [other.trim(), name] : [name, other.trim()];
		let res: Response | null = null;
		try { res = await fetch("/api/concepts/links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ a, b, type: c.type, how }) }); } catch (err) { console.error("link save failed:", err); }
		setSaving(false);
		if (!res || !res.ok) { failAction("Saving the connection", res); return; } // the form stays open with what was typed
		setOpen(false);
		setOther("");
		setHow("");
	};
	if (!open) {
		return (
			<button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="add-link">
				<PlusIcon className="size-3" /> Record a link of your own
			</button>
		);
	}
	return (
		<div className="flex flex-col gap-1.5 border-l-2 border-border pl-3 text-sm" data-testid="add-link-form">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="font-prose">{name}</span>
				<select value={choice} onChange={(e) => setChoice(Number(e.target.value))} className="lh-input rounded border bg-background px-1 py-0.5 text-xs">
					{LINK_CHOICES.map((c, i) => <option key={c.label} value={i}>{c.label}</option>)}
				</select>
			</div>
			<input list="concept-names" value={other} onChange={(e) => setOther(e.target.value)} placeholder="Concept" className="lh-input rounded border bg-background px-2 py-1 text-sm outline-none" />
			<datalist id="concept-names">{known.map((k) => <option key={k} value={k} />)}</datalist>
			<input value={how} onChange={(e) => setHow(e.target.value)} placeholder="How, in one sentence (optional)" className="lh-input rounded border bg-background px-2 py-1 text-sm outline-none" />
			<div className="flex gap-2">
				<button type="button" disabled={saving || !other.trim()} onClick={() => void save()} className="rounded bg-foreground px-2 py-0.5 text-xs text-background disabled:opacity-40">Save link</button>
				<button type="button" onClick={() => setOpen(false)} className="text-xs text-muted-foreground hover:text-foreground">Cancel</button>
			</div>
		</div>
	);
}

/**
 * Everything one concept connects to, grouped by what the link means. Used beside a
 * document (the selected term) and as the body of the atlas page.
 */
export function ConceptPanel({ name, onOpen, onClose, here, compact, known = [], onRoute, gloss, chain }: {
	/** The map lists everything this concept needs and opens itself (concept-chain.ts), each once: the per-link needs groups and the short path give way to it. */
	chain?: ReactNode;
	/** The map's one-line gloss of this concept, used as the definition when the documents give none. */
	gloss?: string;
	name: string;
	/** A "How does it connect to" route, for the map to draw. */
	onRoute?: (names: string[] | null) => void;
	onOpen: (name: string) => void;
	onClose?: () => void;
	/** The folder slugs being studied right now: links into other folders are marked. */
	here?: string[];
	compact?: boolean;
	known?: string[];
}) {
	const router = useRouter();
	const { data, missing } = useConcept(name);
	const { line, settled: lineSettled } = useConceptLine(name);
	const { ask, busy } = useAskTeacher();
	const [studying, setStudying] = useState(false);
	// One way to start learning: with what it needs first when it needs something, else straight on the idea itself.
	const study = async (c: ConceptSummary, d: ConceptPayload) => {
		const folder = c.folders?.[0] ? { folder: (here ?? c.folders)[0]! } : {};
		const own = () => ask({ title: conceptLesson(c, d.definitions), displayTitle: `Concept: ${c.name}`, ...folder });
		if (d.path.length === 0) { await own(); return; }
		setStudying(true);
		try {
			const r = await fetch(`/api/path/${encodeURIComponent(c.name)}`, { cache: "no-store" });
			if (!r.ok) { await own(); return; }
			const { pathLesson } = await import("@/components/learning-path");
			const path = (await r.json()) as Parameters<typeof pathLesson>[0];
			await ask({ title: pathLesson(path), displayTitle: `Path: ${path.target}`, ...(path.targetFolders[0] ? { folder: path.targetFolders[0] } : {}) });
		} finally { setStudying(false); }
	};
	const folderOf = useCallback((n: string) => {
		// A neighbour belongs to the courses where it is a term; titles come from any document of that course.
		const all = [...(data?.concept.docs ?? []), ...(data?.neighbours.flatMap((c) => c.docs ?? []) ?? [])];
		// A course with no document to name it is shown as nothing, never as its internal slug.
		return (data?.neighbours.find((c) => c.name === n)?.folders ?? []).flatMap((slug) => all.find((d) => d.folder === slug)?.folderTitle ?? []);
	}, [data]);
	const labelOf = useMemo(() => {
		const titles: Record<string, string> = {};
		for (const d of [...(data?.concept.docs ?? []), ...(data?.neighbours.flatMap((n) => n.docs ?? []) ?? [])]) titles[d.folder] = d.folderTitle;
		return linkLabeller((data?.concept.links ?? []).map((l) => l.other), titles);
	}, [data]);
	const hereTitles = useMemo(() => {
		if (!data) return [];
		const slugs = here ?? data.concept.folders ?? [];
		return [...new Set((data.concept.docs ?? []).filter((d) => slugs.includes(d.folder)).map((d) => d.folderTitle))];
	}, [data, here]);
	const groups = useMemo(() => {
		// Grouped by heading, in role order; an inferred "needs" goes under "Often used with", after the stated ones.
		const out = new Map<string, { role: ConceptRole; heading: string; links: ConceptLinkView[] }>();
		const sorted = [...(data?.concept.links ?? [])].sort((a, b) => ROLE_ORDER.indexOf(a.role ?? "related") - ROLE_ORDER.indexOf(b.role ?? "related") || Number(a.evidence === "statistical") - Number(b.evidence === "statistical"));
		for (const l of sorted) {
			const role = l.role ?? "related";
			const heading = linkHeading(l);
			const g = out.get(heading) ?? { role, heading, links: [] };
			if (role === "related" && l.source === "text" && g.links.length >= 5) continue;
			g.links.push(l);
			out.set(heading, g);
		}
		return [...out.values()];
	}, [data]);
	// Escape closes the panel (outside a text field, where Escape belongs to the field).
	useEffect(() => {
		if (!onClose) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || (e.target instanceof HTMLElement && ["INPUT", "TEXTAREA"].includes(e.target.tagName))) return;
			onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);
	if (missing) return <p className="p-4 text-sm text-muted-foreground">No concept named “{name}” yet.</p>;
	if (!data) return <p className="p-4 text-sm text-muted-foreground">Loading…</p>;
	const c = data.concept;
	// The same name in other courses' documents: the plainest cross-course link.
	const elsewhereDocs = (c.docs ?? []).filter((d) => !(here ?? []).includes(d.folder));
	const hereDocs = (c.docs ?? []).filter((d) => (here ?? []).includes(d.folder));
	const docsToShow = here ? elsewhereDocs : c.docs ?? [];
	return (
		<div className="flex flex-col gap-4" data-testid="concept-panel" data-concept={c.name}>
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<h2 className="font-prose text-xl font-semibold leading-tight"><ConceptName name={c.name} /></h2>
					<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
						{c.known && <span title={c.known.why} data-testid="concept-known">{c.known.level === "claim" ? "you said you know it, not shown yet" : c.known.level === "unknown" ? "not shown yet" : `${LEVEL_FOR_LEARNER[c.known.level]}: shown in your answers`}</span>}
						{c.review && <span>review {c.review.due <= new Date().toISOString() ? "due now" : `on ${fmtDate(new Date(c.review.due).getTime(), { weekday: "short", day: "numeric", month: "short" })}`}</span>}
						{c.aliases?.length ? <span className="truncate">also called {c.aliases.slice(0, 4).join(", ")}</span> : null}
					</div>
				</div>
				{onClose && (
					<button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><XIcon className="size-4" /></button>
				)}
			</div>

				<ConceptPlain concept={c} loading={!lineSettled} {...(line ? { line } : {})} {...(data.definitions[0] ? { definition: data.definitions[0].definition, definedIn: data.definitions[0].folderTitle } : gloss ? { gloss } : {})} />

				<div className="flex flex-col gap-2">
					<Button type="button" size="sm" className="self-start" disabled={busy || studying} onClick={() => void study(c, data)} data-testid="concept-teach" title={data.path.length > 0 ? "A lesson that walks through what it needs first, then it" : "A lesson on this idea from your own material"}>
						Study this
					</Button>
					{(data.path.length > 0 || compact) && (
						<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
							{data.path.length > 0 && <button type="button" onClick={() => router.push(`/path/${encodeURIComponent(c.name)}`)} className="underline decoration-foreground/20 underline-offset-2 hover:text-foreground" data-testid="concept-path-open" title="Everything it needs, in study order, with where to read each step">Reading order</button>}
							{compact && <button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(c.name)}`)} className="underline decoration-foreground/20 underline-offset-2 hover:text-foreground" data-testid="concept-atlas-open">All connections</button>}
						</div>
					)}
				</div>

			{!compact && data.definitions.length > 1 && (
				<section>
					<h3 className="mb-1 lh-label">Other ways your documents put it</h3>
					{data.definitions.slice(1, 4).map((d) => (
						<p key={d.doc + d.definition} className="border-l-2 border-border pl-3 font-prose text-[0.95rem] leading-snug">
							{d.definition} <span className="text-xs text-muted-foreground">({d.folderTitle})</span>
						</p>
					))}
				</section>
			)}

			{chain}

			{!chain && data.path.length > 0 && (
				<section data-testid="concept-path">
					<h3 className="mb-1 lh-label">What leads up to it</h3>
					<ol className="flex flex-wrap items-center gap-1 text-sm">
						{data.path.slice(-8).map((p) => (
							<li key={p.name} className="flex items-center gap-1">
								<button type="button" onClick={() => onOpen(p.name)} className="flex items-center gap-1 rounded px-1 font-prose hover:bg-accent"><StateDot state={p.state} /><ConceptName name={p.name} /></button>
								<ArrowRightIcon className="size-3 text-muted-foreground" />
							</li>
						))}
						<li className="font-prose font-semibold"><ConceptName name={c.name} /></li>
					</ol>
				</section>
			)}

				{/* What it needs and opens is the answer above; every other kind of link is "more", behind one fold. */}
				{(() => {
					const shown = groups.filter((g) => !chain || (g.role !== "needs" && g.role !== "leads-to"));
					const row = (g: (typeof groups)[number]) => {
						const first = g.role === "needs" || g.role === "leads-to";
						const body = <LinkList links={g.links} heading={g.heading} label={labelOf} onOpen={onOpen} folderOf={folderOf} here={hereTitles} />;
						const testid = `concept-group-${g.heading.startsWith("Often") ? `often-${g.role}` : g.role}`;
						return first
							? <section key={g.heading} data-testid={testid}><h3 className="lh-label">{g.heading}</h3>{body}</section>
							: <Fold key={g.heading} title={g.heading} count={g.links.length} testid={testid}>{body}</Fold>;
					};
					const main = shown.filter((g) => g.role === "needs" || g.role === "leads-to");
					const more = shown.filter((g) => g.role !== "needs" && g.role !== "leads-to");
					return (
						<>
							{main.map(row)}
							<Fold title="More connections" testid="concept-more">
								<div className="flex flex-col gap-3">
									{more.map(row)}
								</div>
							</Fold>
						</>
					);
				})()}

			{docsToShow.length > 0 && (
				<Fold title={here ? "In your other documents" : "In your documents"} count={docsToShow.length} testid="concept-elsewhere">
					<ul className="flex flex-col gap-2">
						{docsToShow.slice(0, compact ? 4 : 20).map((d) => (
							<li key={`${d.doc}#${d.section}`}>
								<button type="button" onClick={() => router.push(`/doc/${d.doc}?s=${d.section}&c=${encodeURIComponent(c.name)}`)} className="flex w-full items-baseline gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground">
									<BookOpenTextIcon className="size-3 shrink-0 translate-y-0.5" />
									<span className="truncate"><span className="text-foreground">{d.folderTitle}</span> · {d.docTitle}{d.page ? ` · p. ${d.page}` : ""}{d.defines ? " · defined here" : ""}</span>
								</button>
								<p className="mt-0.5 border-l-2 border-border pl-3 font-prose text-sm leading-snug text-muted-foreground">{d.snippet}</p>
							</li>
						))}
					</ul>
				</Fold>
			)}
			{here && hereDocs.length > 1 && <p className="text-xs text-muted-foreground">Also on {hereDocs.length - 1} other page{hereDocs.length === 2 ? "" : "s"} of this course.</p>}

			{(c.lessons.length > 0 || c.sessions.length > 0 || c.notes.length > 0) && (
				<Fold title="Where you met it">
					<ul className="flex flex-col gap-1 text-sm">
						{c.lessons.map((l) => <li key={`l:${l.folder}:${l.id}`}><button type="button" onClick={() => router.push(l.chatId ? `/chat/${l.chatId}` : `/folder/${l.folder}`)} className="text-left font-prose hover:underline">Lesson {l.id}: {l.title} <span className="text-xs text-muted-foreground">({l.folderTitle}, {l.status})</span></button></li>)}
						{c.sessions.map((s) => <li key={`s:${s.id}`}><button type="button" onClick={() => router.push(`/chat/${s.id}`)} className="text-left font-prose hover:underline">{s.title}{s.folderTitle ? <span className="text-xs text-muted-foreground"> ({s.folderTitle})</span> : null}{s.recap ? <span className="block text-xs text-muted-foreground" data-testid="concept-session-recap">{s.recap}</span> : null}</button></li>)}
						{c.notes.slice(-3).map((n, i) => <li key={`n:${i}`} className="font-prose italic text-muted-foreground">“{n.said}”</li>)}
					</ul>
				</Fold>
			)}

			<Fold title="Connect to another idea" testid="concept-route-fold">
				<div className="flex flex-col gap-3">
					<ConnectionRoute from={c.name} onOpen={onOpen} {...(onRoute ? { onRoute } : {})} />
					<AddLink name={c.name} known={known} />
				</div>
			</Fold>
		</div>
	);
}
