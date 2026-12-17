"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { HeadphonesIcon, SquareIcon } from "lucide-react";
import { StateDot } from "@/components/concept-panel";
import { speechSynthesisAvailable, useReadAloud } from "@/components/read-aloud";
import type { ConceptSummary } from "@/src/core";

interface Entry {
	sv: string;
	en: string;
	definition?: { text: string; lang: "en" | "sv"; doc: string; docTitle: string };
	state: ConceptSummary["state"];
}

const SHOWN = 8;

/**
 * A course's two-language glossary: the Swedish name, the English one and the sentence from the course
 * that defines it. Listen reads it through, each name in its own voice (Swedish in Swedish), so the exam's
 * words can be learnt on the way. Free: the PC's voices; nothing goes to a model.
 */
export function CourseGlossary({ folder }: { folder: string }) {
	const router = useRouter();
	const [entries, setEntries] = useState<Entry[] | null>(null);
	const [all, setAll] = useState(false);
	const [playing, setPlaying] = useState<number | null>(null);
	const playingRef = useRef<number | null>(null);
	const reader = useReadAloud();
	useEffect(() => {
		let live = true;
		void fetch(`/api/folders/${folder}/glossary`, { cache: "no-store" })
			.then((r) => (r.ok ? r.json() : { entries: [] }))
			.then((d: { entries: Entry[] }) => { if (live) setEntries(d.entries); })
			.catch(() => { if (live) setEntries([]); });
		return () => { live = false; };
	}, [folder]);

	const stop = useCallback(() => {
		playingRef.current = null;
		setPlaying(null);
		reader.stop();
	}, [reader.stop]);
	/** Entry i: its Swedish name, its English name, its definition; then the next entry. */
	const play = useCallback((list: Entry[], i: number) => {
		if (i >= list.length) return stop();
		playingRef.current = i;
		setPlaying(i);
		if (i >= SHOWN) setAll(true); // the row being read stays in view
		const e = list[i]!;
		const parts: { text: string; lang: string }[] = [{ text: e.sv, lang: "sv" }, { text: e.en, lang: "en" }, ...(e.definition ? [{ text: e.definition.text, lang: e.definition.lang }] : [])];
		const next = (k: number) => {
			if (playingRef.current !== i) return;
			if (k >= parts.length) return play(list, i + 1);
			reader.speak([{ id: `g${i}-${k}`, text: parts[k]!.text }], { lang: parts[k]!.lang, onDone: () => next(k + 1) });
		};
		next(0);
	}, [reader.speak, stop]);
	useEffect(() => () => { playingRef.current = null; }, []);

	if (!entries || entries.length === 0) return null;
	const shown = all ? entries : entries.slice(0, SHOWN);
	return (
		<section aria-label="Swedish and English" data-testid="folder-glossary">
			<div className="mb-1 flex items-center gap-2">
				<h2 className="lh-label">Swedish and English · {entries.length}</h2>
				{speechSynthesisAvailable() && (playing === null ? (
					<button type="button" onClick={() => play(entries, 0)} className="ml-auto flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs hover:bg-accent" title="Hear each Swedish name, its English name and what it means" data-testid="glossary-listen">
						<HeadphonesIcon className="size-3" />Listen
					</button>
				) : (
					<button type="button" onClick={stop} className="ml-auto flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs hover:bg-accent" data-testid="glossary-stop">
						<SquareIcon className="size-3" />Stop
					</button>
				))}
			</div>
			<ul className="flex flex-col divide-y divide-border/60">
				{shown.map((e, i) => (
					<li key={`${e.sv}|${e.en}`} className={`flex flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-3 ${playing === i ? "rounded bg-accent/60" : ""}`} data-testid="glossary-entry">
						<span className="flex shrink-0 items-baseline gap-1.5 sm:w-[19rem]">
							<StateDot state={e.state} className="self-center" />
							<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(e.sv)}`)} className="font-prose hover:underline" lang="sv">{e.sv}</button>
							<span className="text-muted-foreground">·</span>
							<button type="button" onClick={() => router.push(`/concept/${encodeURIComponent(e.en)}`)} className="font-prose text-muted-foreground hover:underline" lang="en">{e.en}</button>
						</span>
						{e.definition && (
							<button type="button" onClick={() => router.push(`/doc/${e.definition!.doc}`)} className="min-w-0 text-left text-sm text-muted-foreground hover:text-foreground" lang={e.definition.lang} title={e.definition.docTitle}>
								<span className="line-clamp-2">{e.definition.text}</span>
							</button>
						)}
					</li>
				))}
			</ul>
			{entries.length > SHOWN && (
				<button type="button" onClick={() => setAll((a) => !a)} className="mt-1 text-xs text-muted-foreground underline hover:text-foreground" data-testid="glossary-more">
					{all ? "Show fewer" : `Show all ${entries.length}`}
				</button>
			)}
		</section>
	);
}
