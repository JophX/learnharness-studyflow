"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

interface Offer { kind: "export" | "importing" | "import-failed" | "walk" | "looked"; text: string; href?: string }
interface Receipt {
	id: string;
	at: string;
	lines: string[];
	skipped: { id: string; title: string; why: string }[];
	next: { kind: "working" | "failed" | "create-plan" | "confirm-plan" | "refresh-plan" | "nothing"; text: string };
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * What became of the material that came in (one receipt per arrival: read by role, skipped, ideas added, what now counts as
 * familiar and why, the next step), then what the app found by looking (an export on disk, a stalled Canvas walk), one line
 * each with one yes. Background work shows as progress until it ends. Nothing shows when there is nothing to say.
 * `part`: the course page shows the offers (each wants a yes) beside its main step and keeps the receipts behind its Files link.
 */
export function CourseOffers({ folder, part }: { folder: string; part?: "offers" | "receipts" }) {
	const [offers, setOffers] = useState<Offer[]>([]);
	const [receipts, setReceipts] = useState<Receipt[]>([]);
	const [busy, setBusy] = useState(false);
	const load = useCallback(async () => {
		try {
			const r = await fetch(`/api/course-offers?folder=${encodeURIComponent(folder)}`, { cache: "no-store" });
			if (!r.ok) return;
			const j = (await r.json()) as { offers?: Offer[]; receipts?: Receipt[] };
			setOffers(j.offers ?? []);
			setReceipts(j.receipts ?? []);
		} catch { /* the next look tries again */ }
	}, [folder]);
	useEffect(() => { void load(); }, [load]);
	const working = offers.some((o) => o.kind === "importing") || receipts.some((r) => r.next.kind === "working");
	useEffect(() => {
		if (!working) return;
		const t = setInterval(() => void load(), 3000);
		return () => clearInterval(t);
	}, [working, load]);
	const post = async (body: object) => {
		setBusy(true);
		try {
			await fetch("/api/course-offers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder, ...body }) });
		} finally { setBusy(false); void load(); }
	};
	const showReceipts = part !== "offers" ? receipts : [];
	const showOffers = part !== "receipts" ? offers : [];
	if (!showOffers.length && !showReceipts.length) return null;
	const [latest, ...older] = showReceipts;
	return (
		<div className={part ? "flex flex-col gap-4" : "mt-5 flex flex-col gap-4"} data-testid={part === "offers" ? "course-offers-asks" : "course-offers"}>
			{latest && <ReceiptView receipt={latest} busy={busy} onRetry={() => void post({ action: "retry" })} onKeep={(docId) => void post({ action: "keep", docId })} />}
			{older.length > 0 && (
				<details className="lh-meta" data-testid="material-older">
					<summary className="cursor-pointer">Earlier files ({older.length})</summary>
					<div className="mt-3 flex flex-col gap-4">{older.map((r) => <ReceiptView key={r.id} receipt={r} busy={busy} onRetry={() => void post({ action: "retry" })} onKeep={(docId) => void post({ action: "keep", docId })} />)}</div>
				</details>
			)}
			{showOffers.map((o) => (
				<div key={o.kind} className="flex flex-wrap items-center gap-3" data-testid={`course-offer-${o.kind}`}>
					<p className="lh-copy text-muted-foreground">{o.text}</p>
					{o.kind === "export" && <Button size="sm" disabled={busy} onClick={() => void post({ action: "import-disk" })} data-testid="course-offer-yes">Yes, bring them in</Button>}
					{o.kind === "walk" && o.href && <Button size="sm" asChild><Link href={o.href}>Resume</Link></Button>}
				</div>
			))}
			{showOffers.some((o) => o.kind === "export" || o.kind === "looked") && <p className="lh-meta">You can turn the Downloads look off in Settings, General.</p>}
		</div>
	);
}

function ReceiptView({ receipt, busy, onRetry, onKeep }: { receipt: Receipt; busy: boolean; onRetry: () => void; onKeep: (docId: string) => void }) {
	return (
		<section aria-label="What happened to your files" className="border-l-2 border-border pl-4" data-testid="material-receipt">
			<p className="lh-meta">Your files, {when(receipt.at)}</p>
			<div className="mt-1.5 flex flex-col gap-1">
				{receipt.lines.map((l, i) => <p key={i} className="lh-copy text-muted-foreground">{l}</p>)}
			</div>
			<div className="mt-2 flex flex-wrap items-center gap-3" data-testid={`material-next-${receipt.next.kind}`}>
				<p className={receipt.next.kind === "working" ? "lh-copy text-muted-foreground" : "lh-copy"} aria-live="polite">{receipt.next.text}</p>
				{receipt.next.kind === "failed" && <Button size="sm" variant="outline" disabled={busy} onClick={onRetry} data-testid="material-retry">Try again</Button>}
			</div>
			{receipt.skipped.length > 0 && (
				<details className="mt-2 lh-meta" data-testid="material-skipped">
					<summary className="cursor-pointer">Show the {receipt.skipped.length} skipped {receipt.skipped.length === 1 ? "file" : "files"}</summary>
					<ul className="mt-2 flex flex-col gap-1">
						{receipt.skipped.slice(0, 200).map((s) => (
							<li key={s.id} className="flex flex-wrap items-center gap-2">
								<span className="min-w-0 flex-1 basis-60">{s.title}: {s.why}</span>
								<Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => onKeep(s.id)}>Use it</Button>
							</li>
						))}
						{receipt.skipped.length > 200 && <li>and {receipt.skipped.length - 200} more</li>}
					</ul>
				</details>
			)}
		</section>
	);
}
