"use client";

import { Button } from "@/components/ui/button";
import { ConceptName } from "@/components/concept-name";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SessionStarter } from "@/components/start-session";
import { Layers3Icon, RouteIcon, SearchIcon } from "lucide-react";
import { PageFrame } from "@/components/page-frame";
import { SkeletonRows } from "@/components/ui/states";
import { StateDot } from "@/components/concept-panel";
import type { ConceptSummary } from "@/src/core";
import { readableDocTitle } from "@/src/core/doc-title";
import { groupHits } from "@/src/core/search-group";

interface Hit {
	doc: string; docTitle: string; folder: string; folderTitle: string; section: string; sectionTitle: string; page?: number;
	snippet: string; marks: [number, number][]; score: number; via?: string; words: string[]; missing?: string[];
}
interface Result { query: string; concepts: { name: string; state: ConceptSummary["state"]; folders: string[]; exact: boolean }[]; hits: Hit[]; twins: string[]; unknown?: string[] }

/** The snippet with its matched words marked. */
function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
	const parts: React.ReactNode[] = [];
	let at = 0;
	for (const [a, b] of marks) {
		if (a < at) continue;
		if (a > at) parts.push(text.slice(at, a));
		parts.push(<mark key={a} className="rounded-sm bg-amber-400/25 px-0.5 text-foreground">{text.slice(a, b)}</mark>);
		at = b;
	}
	parts.push(text.slice(at));
	return <>{parts}</>;
}

/**
 * Search the library: every page of every course that speaks of something, in its own words or under
 * the idea's other name ("eigenvalue" finds the Swedish pages on "egenvärde"), best first.
 */
export function LibrarySearch({ initial }: { initial: string }) {
	const router = useRouter();
	const [q, setQ] = useState(initial);
	const [result, setResult] = useState<Result | null>(null);
	const [loading, setLoading] = useState(false);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		setQ(initial);
		if (!initial.trim()) { setResult(null); input.current?.focus(); return; }
		let live = true;
		setLoading(true);
		setFailed(false);
		void fetch(`/api/library/search?q=${encodeURIComponent(initial)}`, { cache: "no-store" })
			.then((r) => { if (!r.ok) throw new Error(`search ${r.status}`); return r.json() as Promise<Result>; })
			.then((r) => { if (live) setResult(r); })
			.catch((err) => { console.error("search failed:", err); if (live) { setResult(null); setFailed(true); } })
			.finally(() => { if (live) setLoading(false); });
		return () => { live = false; };
	}, [initial, attempt]);

	const exact = result?.concepts.find((c) => c.exact);
	const others = result?.concepts.filter((c) => !c.exact) ?? [];
	const [course, setCourse] = useState<string | null>(null);
	useEffect(() => setCourse(null), [initial]);
	const grouped = result ? groupHits(result.hits) : [];
	const courses = [...new Set(grouped.map((h) => h.folderTitle))];
	const shown = course ? grouped.filter((h) => h.folderTitle === course) : grouped;
	return (
		<PageFrame title="Search your library" width="page" testid="library-search">
			<div className="flex max-w-[60rem] flex-col gap-6">
					<form onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`); }} className="flex items-center gap-2 rounded-lg border px-3 py-2 focus-within:border-foreground/40">
						<SearchIcon className="size-4 shrink-0 text-muted-foreground" />
						<input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="A term, a phrase, a question: every course, every page" aria-label="Search your library" className="min-w-0 flex-1 bg-transparent font-prose outline-none placeholder:text-muted-foreground" data-testid="search-input" />
						<Button type="submit" disabled={!q.trim()} variant="quiet" size="xs">Search</Button>
					</form>

					{loading && !result && <SkeletonRows rows={4} label="Searching" />}
					{failed && !loading && (
						<p role="alert" data-testid="search-failed" className="font-prose text-muted-foreground">
							The search did not go through, so nothing is shown yet. <button type="button" className="underline hover:text-foreground" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
						</p>
					)}

					{exact && (
						<section className="flex flex-wrap items-center gap-2 border-l-2 border-border pl-4" data-testid="search-concept">
							<StateDot state={exact.state} />
							<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(exact.name)}`)} className="font-prose text-xl hover:underline"><ConceptName name={exact.name} /></button>
							<span className="text-xs text-muted-foreground">{exact.folders.join(" · ")}{result!.twins.length ? ` · also ${result!.twins.join(", ")}` : ""}</span>
							<span className="ml-auto flex gap-1.5">
								<Button type="button" onClick={() => router.push(`/path/${encodeURIComponent(exact.name)}`)} variant="outline" size="xs" data-testid="search-path"><RouteIcon className="size-3.5" />Learning path</Button>
								<Button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(exact.name)}`)} variant="outline" size="xs"><Layers3Icon className="size-3.5" />Whole picture</Button>
							</span>
						</section>
					)}
					{others.length > 0 && (
						<p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="search-related">
							<span>Concepts:</span>
							{others.map((c) => (
								<button key={c.name} type="button" onClick={() => router.push(`/concept/${encodeURIComponent(c.name)}`)} className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-foreground hover:bg-accent">
									<StateDot state={c.state} /><ConceptName name={c.name} />
								</button>
							))}
						</p>
					)}

					{result && result.hits.length > 0 && (
						<section data-testid="search-hits">
							<h2 className="lh-label">
								{shown.length} passage{shown.length === 1 ? "" : "s"} in {course ? course : `${courses.length} course${courses.length === 1 ? "" : "s"}`}
							</h2>
							{courses.length > 1 && (
								<div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Filter by course" data-testid="search-courses">
									{[null, ...courses].map((c) => (
										<button key={c ?? "all"} type="button" aria-pressed={course === c} onClick={() => setCourse(c)} className={`rounded-full border px-2.5 py-0.5 text-xs ${course === c ? "border-foreground/50 bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60"}`}>{c ?? "All courses"}</button>
									))}
								</div>
							)}
							{result.unknown && result.unknown.length > 0 && <p className="mt-1 text-xs text-muted-foreground" data-testid="search-unknown">No document uses {result.unknown.map((w) => `“${w}”`).join(", ")}: searched without {result.unknown.length === 1 ? "it" : "them"}.</p>}
							<ul className="mt-1 divide-y divide-border/50">
								{shown.map((h) => (
									<li key={`${h.doc}#${h.section}`}>
										<button
											type="button"
											onClick={() => router.push(`/doc/${h.doc}?s=${encodeURIComponent(h.section)}&q=${encodeURIComponent(h.words.join(" "))}`)}
											className="flex w-full flex-col gap-0.5 py-2.5 text-left hover:bg-accent/40"
											data-testid="search-hit"
										>
											<span className="font-prose text-[0.97rem] leading-snug"><Marked text={h.snippet} marks={h.marks} /></span>
											<span className="text-xs text-muted-foreground">
												{h.folderTitle} · {readableDocTitle(h.docTitle.split("/").pop() ?? h.docTitle)}{h.page !== undefined ? `, p. ${h.page}` : h.sectionTitle && h.sectionTitle !== h.docTitle ? ` · ${h.sectionTitle}` : ""}
												{h.also > 0 && <span className="ml-1.5" data-testid="search-also">· also in {h.also} other file{h.also === 1 ? "" : "s"}</span>}
												{h.via && <span className="ml-1.5 rounded border border-border px-1 text-xs uppercase tracking-wider" data-testid="search-via">as {h.via}</span>}
												{h.missing && h.missing.length > 0 && <span className="ml-1.5" data-testid="search-missing">· missing: <s>{h.missing.join(" ")}</s></span>}
											</span>
										</button>
									</li>
								))}
							</ul>
						</section>
					)}

					{result && !result.hits.length && !exact && (
						<section className="flex flex-col gap-2" data-testid="search-none">
							<p className="font-prose text-muted-foreground">Nothing in your library mentions “{result.query}” yet.</p>
							<div className="flex flex-wrap gap-2">
								<Button type="button" onClick={() => void new SessionStarter().start({ title: result.query }, fetch).then((href) => router.push(href))} variant="default" size="sm" data-testid="search-teach">Teach me this now</Button>
							</div>
						</section>
					)}
			</div>
		</PageFrame>
	);
}
