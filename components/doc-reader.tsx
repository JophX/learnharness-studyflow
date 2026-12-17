"use client";

import { ConceptName } from "@/components/concept-name";
import { plainWhen } from "@/src/core/when";
import { codeSegments, fenceNumberedCode } from "@/src/core/code-lines";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { DumbbellIcon, ExternalLinkIcon, FileTextIcon, GraduationCapIcon, HeadphonesIcon, PencilIcon, ShapesIcon, SparklesIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { SidebarToggle } from "@/components/sidebar";
import { ReadAloudButton } from "@/components/read-aloud";
import { ConceptPanel, StateDot, useAskTeacher } from "@/components/concept-panel";
import { NoteEditor } from "@/components/note-editor";
import { cn } from "@/lib/utils";
import { findConceptSpans, keysOf, type ConceptSummary, type DocSection, type LibraryDoc } from "@/src/core";

interface ReaderPayload {
	doc: LibraryDoc;
	sections: DocSection[];
	source?: string;
	concepts: ConceptSummary[];
	keys: [string, string][];
	textPath: string;
	/** Ideas an earlier document of the same course teaches, which this one uses. */
	earlier?: { name: string; doc: string; docTitle: string; uses: number }[];
}

/** A section's text as blocks: headings, bullets and paragraphs, with the Markdown marks the PDF converter adds taken off. */
type Block = { kind: "h" | "li" | "p" | "code"; text: string };
function blocksOf(text: string): Block[] {
	const out: Block[] = [];
	for (const seg of codeSegments(fenceNumberedCode(text))) {
		if (seg.code) { out.push({ kind: "code", text: seg.text }); continue; }
		for (const para of seg.text.split(/\n{2,}/)) {
			const lines = para.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
			if (!lines.length) continue;
			if (lines.every((l) => /^\s*([-*•▪●◦]|\d+[.)])\s+/.test(l))) {
				for (const l of lines) out.push({ kind: "li", text: l.replace(/^\s*([-*•▪●◦]|\d+[.)])\s+/, "") });
				continue;
			}
			const h = lines[0]!.match(/^#{1,6}\s+(.+)/);
			if (h && lines.length === 1) {
				out.push({ kind: "h", text: h[1]! });
				continue;
			}
			out.push({ kind: "p", text: lines.join(" ").replace(/^#{1,6}\s+/, "") });
		}
	}
	// PDF lines arrive as separate paragraphs; a paragraph that stops mid-sentence continues in the next one.
	const merged: typeof out = [];
	for (const b of out) {
		const prev = merged[merged.length - 1];
		if (prev && prev.kind === "p" && b.kind === "p" && !/[.!?:;)\]]$/.test(prev.text.trim()) && /^[\p{Ll}(\d]/u.test(b.text.trim())) prev.text = `${prev.text} ${b.text}`;
		else merged.push({ ...b });
	}
	return merged.map((b) => (b.kind === "code" ? b : { ...b, text: b.text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/(^|\s)\*([^*\s][^*]*)\*/g, "$1$2") }));
}

const MARK: Record<ConceptSummary["state"], string> = {
	solid: "decoration-know-solid/70",
	learning: "decoration-know-learning/70",
	shaky: "decoration-know-shaky/80",
	planned: "decoration-foreground/25",
};

type Span = { start: number; end: number; name: string; first: boolean };

/** Text with its concepts marked. Spans are computed once per document (see markSections), so rendering stays pure. */
function Marked({ text, spans, stateOf, selected, onPick }: {
	text: string;
	spans: readonly Span[];
	stateOf: (name: string) => ConceptSummary["state"];
	selected: string | null;
	onPick: (name: string) => void;
}) {
	const parts: React.ReactNode[] = [];
	let at = 0;
	for (const s of spans) {
		// Each concept is marked once per section, plus everywhere when it is the one selected.
		if (!s.first && s.name !== selected) continue;
		parts.push(text.slice(at, s.start));
		parts.push(
			<button
				key={`${s.start}`}
				type="button"
				onClick={() => onPick(s.name)}
				data-concept={s.name}
				className={cn("cursor-pointer rounded-sm underline decoration-2 underline-offset-[3px] transition-colors hover:bg-accent", MARK[stateOf(s.name)], s.name === selected && "bg-accent decoration-foreground")}
			>
				{text.slice(s.start, s.end)}
			</button>,
		);
		at = s.end;
	}
	parts.push(text.slice(at));
	return <>{parts}</>;
}

/** Every block of every section with its concept spans; "first" marks a concept's first place in its section. */
function markSections(sections: readonly DocSection[], keyMap: Map<string, string>, lang: "en" | "sv") {
	return sections.map((s) => {
		const seen = new Set<string>();
		return blocksOf(s.text).map((b) => ({
			...b,
			spans: b.kind === "code" ? [] : findConceptSpans(b.text, lang, keyMap).map((sp) => {
				const first = !seen.has(sp.name);
				seen.add(sp.name);
				return { ...sp, first };
			}),
		}));
	});
}

/** A concept name that is really a line of code ("switch (cg)", "x = 1;") or a bare keyword: never shown as an idea. */
const CODE_WORDS = new Set(["const", "let", "var", "int", "void", "float", "double", "char", "return", "struct", "enum", "static", "null", "true", "false"]);
export function looksLikeCode(name: string): boolean {
	const n = name.trim();
	return /[(){}\[\];=<>]|\/\/|->/.test(n) || CODE_WORDS.has(n.toLowerCase());
}

export function DocReader({ id }: { id: string }) {
	const router = useRouter();
	const params = useSearchParams();
	const [data, setData] = useState<ReaderPayload | null>(null);
	const [missing, setMissing] = useState(false);
	const [selected, setSelected] = useState<string | null>(params.get("c"));
	/** On a phone the side panel is a sheet: open when a term is tapped, or from the header's Concepts. */
	const [sheet, setSheet] = useState(false);
	const [reading, setReading] = useState<string | null>(null);
	/** The section at the top of the page: read aloud starts there ("from here"), not always at the top. */
	const [inView, setInView] = useState<string>(params.get("s") ?? "");
	const [showOriginal, setShowOriginal] = useState(false);
	const [editing, setEditing] = useState(false);
	const [deepen, setDeepen] = useState<{ status: string; error?: string; result?: { concepts: number; links: number } } | null>(null);
	const [scan, setScan] = useState<{ status: string; error?: string; result?: { pages: number; remaining: number } } | null>(null);
	const { ask, busy } = useAskTeacher();
	const scrolled = useRef(false);

	const load = useCallback(async () => {
		const res = await fetch(`/api/library/${id}`, { cache: "no-store" });
		if (res.status === 404) { setMissing(true); return; }
		if (res.ok) setData((await res.json()) as ReaderPayload);
		const d = await fetch(`/api/library/${id}/deepen`, { cache: "no-store" });
		if (d.ok) setDeepen(((await d.json()) as { status: typeof deepen }).status);
		const t = await fetch(`/api/library/${id}/transcribe`, { cache: "no-store" });
		if (t.ok) setScan(((await t.json()) as { status: typeof scan }).status);
	}, [id]);
	const transcribe = async () => {
		const res = await fetch(`/api/library/${id}/transcribe`, { method: "POST" });
		const body = (await res.json()) as { status?: typeof scan; error?: string };
		setScan(res.ok ? (body.status ?? null) : { status: "failed", error: body.error ?? "Could not start." });
	};
	useEffect(() => void load(), [load]);
	useServerEvent("chats-changed", () => void load());


	useEffect(() => {
		if (!data || scrolled.current) return;
		const s = params.get("s");
		if (s) {
			scrolled.current = true;
			requestAnimationFrame(() => document.getElementById(`sec-${s}`)?.scrollIntoView({ block: "start" }));
		}
	}, [data, params]);

	// Remember where you are: the section at the top of the page, once it has stayed there 2 s.
	const mainRef = useRef<HTMLElement | null>(null);
	useEffect(() => {
		const main = mainRef.current;
		if (!data || !main) return;
		let last = "";
		let t: ReturnType<typeof setTimeout> | undefined;
		const at = () => {
			const top = main.getBoundingClientRect().top + 80;
			let id = "";
			for (const el of main.querySelectorAll<HTMLElement>('[data-testid="doc-section"]')) {
				if (el.getBoundingClientRect().top <= top) id = el.id.replace(/^sec-/, "");
				else break;
			}
			return id || data.sections[0]?.id || "";
		};
		const report = () => {
			const id = at();
			setInView(id);
			if (!id || id === last) return;
			last = id;
			void fetch(`/api/library/${data.doc.id}/read`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ section: id }) }).catch(() => {}); // best-effort: reading-position ping: the next section change sends a newer one
		};
		let v: ReturnType<typeof setTimeout> | undefined;
		const onScroll = () => { clearTimeout(t); t = setTimeout(report, 2000); clearTimeout(v); v = setTimeout(() => setInView(at()), 200); };
		onScroll();
		main.addEventListener("scroll", onScroll, { passive: true });
		return () => { clearTimeout(t); clearTimeout(v); main.removeEventListener("scroll", onScroll); };
	}, [data?.doc.id]);

	// Arriving from a search (?q=): the searched words, inflections too, are highlighted on the page.
	const searched = params.get("q");
	useEffect(() => {
		if (!data || !searched || typeof CSS === "undefined" || !("highlights" in CSS)) return;
		const want = new Set(searched.toLowerCase().split(/\s+/).filter(Boolean).flatMap((w) => [w, ...keysOf(w, "sv")]));
		const lang = data.doc.lang === "sv" ? "sv" : "en";
		const t = setTimeout(() => {
			const root = document.querySelector('[data-testid="doc-reader"] article');
			if (!root) return;
			const ranges: Range[] = [];
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const text = n.textContent ?? "";
				for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
					const w = m[0].toLowerCase();
					if (want.has(w) || keysOf(w, lang).some((k) => want.has(k))) {
						const r = document.createRange();
						r.setStart(n, m.index!);
						r.setEnd(n, m.index! + m[0].length);
						ranges.push(r);
					}
				}
			}
			CSS.highlights.set("lh-search", new Highlight(...ranges));
		}, 50);
		return () => { clearTimeout(t); CSS.highlights.delete("lh-search"); };
	}, [data, searched]);

	const keyMap = useMemo(() => new Map(data?.keys ?? []), [data]);
	const byName = useMemo(() => new Map((data?.concepts ?? []).map((c) => [c.name, c])), [data]);
	const stateOf = useCallback((n: string) => byName.get(n)?.state ?? "planned", [byName]);
	const lang = data?.doc.lang ?? "en";
	const marked = useMemo(() => (data ? markSections(data.sections, keyMap, data.doc.lang) : []), [data, keyMap]);

	/** The other courses this document reaches through its concepts. */
	const reach = useMemo(() => {
		if (!data) return [];
		const counts = new Map<string, Set<string>>();
		for (const c of data.concepts) {
			for (const d of c.docs ?? []) {
				if (d.folder === data.doc.folder) continue;
				const set = counts.get(d.folderTitle) ?? new Set<string>();
				set.add(c.name);
				counts.set(d.folderTitle, set);
			}
			for (const l of c.links) if (l.role === "same-as" && !data.concepts.some((x) => x.name === l.other)) {
				const set = counts.get("same idea, other name") ?? new Set<string>();
				set.add(`${c.name} = ${l.other}`);
				counts.set("same idea, other name", set);
			}
		}
		return [...counts].map(([title, set]) => ({ title, names: [...set] })).sort((a, b) => b.names.length - a.names.length);
	}, [data]);

	const startDeepen = async () => {
		setDeepen({ status: "running" });
		try {
			const res = await fetch(`/api/library/${id}/deepen`, { method: "POST" });
			if (!res.ok) setDeepen({ status: "failed", error: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not start." });
		} catch { setDeepen({ status: "failed", error: "Could not reach the app. Check it is running, then try again." }); }
	};
	if (missing) return <div className="p-8 text-muted-foreground">This document is gone. <button type="button" className="underline" onClick={() => router.push("/")}>Home</button></div>;
	if (!data) return <div className="p-8 text-muted-foreground">Loading…</div>;
	const { doc, sections } = data;
	const chunks = sections.flatMap((s) => [{ id: `${s.id}:title`, text: s.title }, ...blocksOf(s.text).map((b, i) => ({ id: `${s.id}:${i}`, text: b.kind === "code" ? "" : b.text }))]).filter((c) => c.text.trim());
	// From the section in view to the end: scrolled to section 3, read aloud reads on from section 3.
	const from = Math.max(0, sections.findIndex((s) => s.id === inView));
	const fromChunks = from > 0 ? chunks.filter((c) => sections.findIndex((s) => c.id.startsWith(`${s.id}:`)) >= from) : chunks;
	// Opened to listen (Today's "Listen from where you stopped"): from exactly that section, whatever the
	// page scrolls to while the voices load.
	const listenAt = params.get("listen") === "1" ? Math.max(0, sections.findIndex((s) => s.id === params.get("s"))) : -1;
	const listenChunks = listenAt >= 0 ? chunks.filter((c) => sections.findIndex((s) => c.id.startsWith(`${s.id}:`)) >= listenAt) : undefined;

	return (
		<div className="flex h-dvh flex-col" data-testid="doc-reader">
			<header className="lh-drag flex items-center gap-2 border-b px-4 py-2">
				<SidebarToggle />
				<button type="button" onClick={() => router.push(`/folder/${doc.folder}`)} className="hidden min-w-0 max-w-[35%] shrink-0 truncate text-sm sm:block text-muted-foreground hover:text-foreground">{data.concepts[0]?.docs?.find((d) => d.doc === doc.id)?.folderTitle ?? "Course"}</button>
				<span className="hidden text-muted-foreground sm:inline">/</span>
				<h1 className="lh-title-sm min-w-0 truncate text-[17px]" style={{ fontFamily: "var(--font-display)" }}>{doc.title}</h1>
				<div className="ml-auto flex shrink-0 items-center gap-1">
					<button type="button" onClick={() => setSheet(true)} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground lg:hidden" data-testid="doc-concepts-open" title="Concepts in this document">
						<ShapesIcon className="size-3.5" /><span className="sr-only">Concepts</span>
					</button>
					<ReadAloudButton chunks={fromChunks} lang={lang === "sv" ? "sv-SE" : "en"} onCurrentId={setReading} label={from > 0 ? (sections[from]!.page ? `Read aloud from page ${sections[from]!.page}` : `Read aloud from "${sections[from]!.title.slice(0, 40)}${sections[from]!.title.length > 40 ? "…" : ""}"`) : "Read aloud"} autoStart={listenChunks} warmOnMount />
					<button
						type="button"
						disabled={busy}
						onClick={() => void ask({ kind: "practice", title: `Give me practice problems on my document "${doc.title}". Its full text is at ${data.textPath}: read it first. Pose one problem at a time, from a warm-up to exam level, on what this document actually teaches${data.concepts.length ? ` (its concepts: ${data.concepts.slice(0, 12).map((c) => c.name).join(", ")})` : ""}. Check my answer before the next one, and when I get one wrong, point me to the page that explains it.`, displayTitle: `Practice: ${doc.title}`, folder: doc.folder })}
						className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
						data-testid="doc-practice"
						title="Practice problems from this document, checked one by one"
					>
						<DumbbellIcon className="size-3.5" /><span className="hidden sm:inline">Practice</span>
					</button>
					<button
						type="button"
						onClick={() => router.push(`/review?doc=${doc.id}`)}
						className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
						data-testid="doc-review"
						title="Recall this document's ideas, by reading or by ear (Listen)"
					>
						<HeadphonesIcon className="size-3.5" /><span className="hidden sm:inline">Review</span>
					</button>
					{doc.kind === "note" ? (
						<button type="button" onClick={() => setEditing((e) => !e)} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" data-testid="note-edit"><PencilIcon className="size-3.5" /><span className="hidden sm:inline">{editing ? "Done" : "Edit"}</span></button>
					) : (
						<button type="button" onClick={() => setShowOriginal((o) => !o)} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" data-testid="doc-original"><FileTextIcon className="size-3.5" /><span className="hidden sm:inline">{showOriginal ? "Text" : "Original"}</span></button>
					)}
				</div>
			</header>
			<div className="flex min-h-0 flex-1">
				<main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
					{showOriginal && doc.ext === "pdf" ? (
						<iframe title={doc.title} src={`/api/library/${doc.id}/file`} className="h-full w-full border-0" />
					) : showOriginal ? (
						<div className="p-8 text-sm text-muted-foreground">This file type has no in-app view. <a className="underline" href={`/api/library/${doc.id}/file`}>Download the original <ExternalLinkIcon className="inline size-3" /></a></div>
					) : editing && doc.kind === "note" ? (
						<NoteEditor folder={doc.folder} id={doc.id} initialTitle={doc.title} initialText={data.source ?? ""} onSaved={() => { setEditing(false); void load(); }} />
					) : (
						<article className="mx-auto w-full max-w-[44rem] px-6 pb-24 pt-6">
							{doc.notice && (
								<div className="mb-4 border-l-2 border-amber-500/60 pl-3 text-sm text-muted-foreground" data-testid="doc-notice">
									<p>{doc.notice}</p>
									{sections.some((x) => x.scanned) && (
										<p className="mt-1 flex flex-wrap items-center gap-2">
											<button type="button" disabled={scan?.status === "running" || scan?.status === "queued"} onClick={() => void transcribe()} className="flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs text-foreground hover:bg-accent disabled:opacity-50" data-testid="doc-transcribe">
												<SparklesIcon className="size-3.5" />{scan?.status === "running" ? "Claude is reading the pages…" : scan?.status === "queued" ? "Waiting for the reader…" : "Read scanned pages"}
											</button>
											<span className="text-xs">Uses your Claude login; about half a minute per page.</span>
											{scan?.status === "failed" && <span className="text-xs text-destructive" data-testid="doc-transcribe-error">{scan.error}</span>}
										</p>
									)}
								</div>
							)}
							{/* Outside the notice: reading the last page clears the notice, and this line says it happened. */}
							{scan?.status === "done" && scan.result && <p className="mb-4 text-xs text-muted-foreground" data-testid="doc-transcribe-done">Claude read {scan.result.pages} scanned page{scan.result.pages === 1 ? "" : "s"}{scan.result.remaining ? `; ${scan.result.remaining} still unread` : ""}.</p>}
							{(data.earlier ?? []).length > 0 && (
								<section className="mb-6 border-l-2 border-border pl-4" data-testid="doc-earlier">
									<h2 className="lh-label">Earlier in this course</h2>
									<p className="mt-1 font-prose text-sm text-muted-foreground">This document uses ideas an earlier one teaches. The coloured dot says how well you hold each.</p>
									<ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
										{data.earlier!.map((b) => (
											<li key={b.name} className="flex items-center gap-1.5 font-prose text-sm">
												<button type="button" onClick={() => setSelected(b.name)} className="flex items-center gap-1.5 hover:underline"><StateDot state={stateOf(b.name)} />{b.name}</button>
												<button type="button" onClick={() => router.push(`/doc/${b.doc}`)} className="text-xs text-muted-foreground hover:text-foreground hover:underline" title={`Taught in ${b.docTitle}`}>{b.docTitle.replace(/^[A-ZÅÄÖ]{2,4}\d{3,4}\s+/, "")}</button>
											</li>
										))}
									</ul>
								</section>
							)}
							{reach.length > 0 && (
								<section className="mb-6 border-l-2 border-border pl-4" data-testid="doc-reach">
									<h2 className="lh-label">Connects to</h2>
									<ul className="mt-1 flex flex-col gap-0.5">
										{reach.slice(0, 5).map((r) => (
											<li key={r.title} className="font-prose text-sm">
												<span className="text-foreground">{r.title}</span>
												<span className="text-muted-foreground"> · {r.names.slice(0, 6).map((n, i) => (
													<Fragment key={n}>{i > 0 && ", "}<button type="button" className="hover:underline" onClick={() => setSelected(n.split(" = ")[0]!)}>{n}</button></Fragment>
												))}{r.names.length > 6 ? ` and ${r.names.length - 6} more` : ""}</span>
											</li>
										))}
									</ul>
								</section>
							)}
							{sections.map((s, si) => (
								<section key={s.id} id={`sec-${s.id}`} className="mb-8 scroll-mt-4" data-testid="doc-section">
									<div className="group flex items-baseline gap-2">
										<h2 className={cn("font-prose text-lg font-semibold [overflow-wrap:anywhere]", reading === `${s.id}:title` && "bg-accent")}>{s.title || "Untitled"}</h2>
										{s.page && <span className="text-xs text-muted-foreground">{doc.kind === "pptx" ? "slide" : "p."} {s.page}</span>}
										<span className="ml-auto opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
											<button
												type="button"
												disabled={busy}
												onClick={() => void ask({ title: `Teach me this part of my document "${doc.title}": the section "${s.title}"${s.page ? ` (page ${s.page})` : ""}. The whole document's text is at ${data.textPath} if you need more; this section reads:\n\n${s.text.slice(0, 6000)}\n\nExplain it step by step, tie it to what I already know from my other courses, and check my understanding.`, displayTitle: `${doc.title}: ${s.title}`, folder: doc.folder })}
												className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
												data-testid="section-teach"
											>
												<GraduationCapIcon className="size-3.5" /> Teach me this part
											</button>
										</span>
									</div>
									{s.scanned && <p className="mt-2 text-sm italic text-muted-foreground" data-testid="doc-scanned-page">A scanned page: its text has not been read yet.</p>}
									<div className="mt-2 flex flex-col gap-3 font-prose text-[1.05rem] leading-relaxed">
										{(marked[si] ?? []).map((b, i) => {
											const reading_ = reading === `${s.id}:${i}`;
											const inner = <Marked text={b.text} spans={b.spans} stateOf={stateOf} selected={selected} onPick={setSelected} />;
											if (b.kind === "code") return <pre key={i} className="overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-[0.9rem] leading-snug whitespace-pre" data-testid="doc-code">{b.text}</pre>;
											if (b.kind === "h") return <h3 key={i} className={cn("font-semibold", reading_ && "rounded bg-accent/70")}>{inner}</h3>;
											if (b.kind === "li") return <p key={i} className={cn("relative pl-5 before:absolute before:left-1 before:content-['•'] before:text-muted-foreground", reading_ && "rounded bg-accent/70")}>{inner}</p>;
											return <p key={i} className={cn(reading_ && "rounded bg-accent/70")}>{inner}</p>;
										})}
									</div>
								</section>
							))}
						</article>
					)}
				</main>
				<aside
					className={cn(
						"w-[23rem] shrink-0 overflow-y-auto border-l px-4 pb-20 pt-4 lg:static lg:block lg:max-h-none lg:rounded-none lg:border-t-0 lg:shadow-none",
						selected || sheet ? "fixed inset-x-0 bottom-0 z-40 max-h-[65dvh] w-auto rounded-t-xl border-t bg-background shadow-2xl lg:w-[23rem]" : "hidden",
					)}
					data-testid="doc-aside"
				>
					<button type="button" onClick={() => { setSelected(null); setSheet(false); }} className="mb-2 ml-auto block rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent lg:hidden" data-testid="doc-sheet-close">Close</button>
					{selected ? (
						<ConceptPanel name={selected} onOpen={setSelected} onClose={() => setSelected(null)} here={[doc.folder]} compact known={data.concepts.map((c) => c.name)} />
					) : (
						<div className="flex flex-col gap-4">
							<div>
								<h2 className="lh-label">Concepts in this document</h2>
								<p className="mt-1 text-xs text-muted-foreground">Click a marked term, or one below, to see what it connects to.</p>
								<ul className="mt-2 flex flex-wrap gap-1.5" data-testid="doc-concepts">
									{data.concepts.filter((c) => !looksLikeCode(c.name)).map((c) => (
										<li key={c.name}>
											<button type="button" onClick={() => setSelected(c.name)} className="flex items-center gap-1 rounded border px-1.5 py-0.5 font-prose text-sm hover:bg-accent">
												<StateDot state={c.state} /><ConceptName name={c.name} />
												{c.links.some((l) => l.role !== "related") && <span className="text-xs text-muted-foreground">{c.links.filter((l) => l.role !== "related").length}</span>}
											</button>
										</li>
									))}
								</ul>
							</div>
							<div className="flex flex-col gap-2 border-t pt-3" data-testid="deepen">
								<h2 className="lh-label">Links to other courses</h2>
								<p className="text-xs text-muted-foreground">The concepts above were found for free, from the text. Claude can name what the text only implies and link it to your other courses{doc.deepenedAt ? ` (last done ${plainWhen(doc.deepenedAt)})` : ""}.</p>
								<div className="flex flex-wrap gap-1.5">
									<button type="button" onClick={() => void startDeepen()} disabled={deepen?.status === "running"} className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50" data-testid="deepen-claude">
										<SparklesIcon className="size-3.5" />{deepen?.status === "running" ? "Claude is reading…" : "Find links to other courses"}
									</button>
								</div>
								{deepen?.status === "done" && deepen.result && <p className="text-xs text-muted-foreground">Claude added {deepen.result.concepts} concepts and {deepen.result.links} links.</p>}
								{deepen?.status === "failed" && <p className="text-xs text-destructive">{deepen.error}</p>}
							</div>
						</div>
					)}
				</aside>
			</div>
		</div>
	);
}
