"use client";

import { Button } from "@/components/ui/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MessageCircleIcon } from "lucide-react";
import { ReadAloudButton } from "@/components/read-aloud";
import { SessionStarter } from "@/components/start-session";
import { briefingOpening, type BriefingAction } from "@/src/core/summaries";

/** A note is written by a model call that can take a minute or more (a Claude login starts a process): keep asking for 4 minutes. */
export const POLL_MS = 4000;
export const POLL_TRIES = 60;

export interface BriefingView { text: string; actions: BriefingAction[]; at?: string }

const asOf = (at?: string) => { const d = at ? new Date(at) : null; return d && Number.isFinite(d.getTime()) ? `as of ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` : null; };

/** The briefing's words and buttons, as one block. Pure of fetching so it renders the same in a test. */
export function BriefingCard({ briefing, onTalk, onGo, busy, outdated }: { briefing: BriefingView; onTalk: () => void; onGo: (href: string) => void; busy?: boolean; outdated?: boolean }) {
	return (
		<section className="flex flex-col gap-2 rounded-lg border bg-card/40 px-4 py-3" data-testid="today-briefing">
			<button type="button" onClick={onTalk} disabled={busy} className="text-left font-prose text-lg leading-snug hover:text-foreground/80" title="Talk it through" data-testid="today-briefing-text">{briefing.text}</button>
			{outdated && asOf(briefing.at) ? <p className="text-xs text-muted-foreground" data-testid="today-briefing-asof">{asOf(briefing.at)}</p> : null}
			<div className="flex flex-wrap items-center gap-2">
				<Button type="button" onClick={onTalk} disabled={busy} variant="default" size="sm" data-testid="today-briefing-talk"><MessageCircleIcon className="size-3.5" />Talk it through</Button>
				<span data-testid="today-briefing-listen"><ReadAloudButton chunks={[{ id: "briefing", text: briefing.text }]} label="Listen" /></span>
				{briefing.actions.slice(0, 1).map((a) => <Button key={a.href} type="button" onClick={() => onGo(a.href)} variant="outline" size="sm" data-testid="today-briefing-action">{a.label}</Button>)}
			</div>
		</section>
	);
}

/**
 * Two or three sentences at the top of Today: what matters, what was missed, what is due or fading. The cached text
 * shows at once; while a newer one is being written the page asks again a few times. Nothing here waits on a model.
 */
export function TodayBriefing() {
	const router = useRouter();
	const [briefing, setBriefing] = useState<BriefingView | null>(null);
	const [busy, setBusy] = useState(false);
	const [settled, setSettled] = useState(false);
	const [outdated, setOutdated] = useState(false);
	const alive = useRef(true);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const load = useCallback(async (tries = 0): Promise<void> => {
		try {
			const res = await fetch("/api/today/briefing", { cache: "no-store" });
			if (!res.ok) { setSettled(true); return; }
			if (!alive.current) return;
			const b = (await res.json()) as { briefing: BriefingView | null; refreshing: boolean; outdated?: boolean };
			if (!alive.current) return;
			setOutdated(Boolean(b.outdated || b.refreshing));
			setBriefing((prev) => (prev && b.briefing && prev.text === b.briefing.text && prev.at === b.briefing.at ? prev : b.briefing ?? prev));
			if (b.refreshing && tries < POLL_TRIES) timer.current = setTimeout(() => void load(tries + 1), POLL_MS);
			else setSettled(true);
		} catch { setSettled(true); /* the briefing is a courtesy; Today works without it */ }
	}, []);
	useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); }; }, [load]);
	if (!briefing) return settled ? null : <div className="h-[6.5rem] animate-pulse rounded-lg border bg-accent/20" role="status" aria-label="Writing your morning note" data-testid="today-briefing-loading" />;
	const talk = async () => {
		if (busy) return;
		setBusy(true);
		try { router.push(await new SessionStarter().start({ title: briefingOpening(briefing.text), displayTitle: "Today", kind: "companion" }, fetch)); } catch { setBusy(false); }
	};
	return <BriefingCard briefing={briefing} onTalk={() => void talk()} onGo={(href) => router.push(href)} busy={busy} outdated={outdated} />;
}
