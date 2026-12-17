"use client";

import { useEffect, useState } from "react";
import { ArrowDownIcon, WaypointsIcon } from "lucide-react";
import { plainHop } from "@/components/concept-plain";

interface RouteHop { from: string; to: string; role: string; how: string; source: string; evidence?: "statistical" | "suggested"; courses: string[] }
interface Route { from: string; to: string; hops: RouteHop[]; cost: number; strength: "same idea" | "close" | "some" | "loose" }

const STRENGTH: Record<Route["strength"], string> = {
	"same idea": "The same idea under different names.",
	close: "A close connection.",
	some: "Connected, a few steps apart.",
	loose: "Only a loose link so far; there may be a closer one nobody has noted yet.",
};

let namesCache: Promise<string[]> | null = null;
function conceptNames(): Promise<string[]> {
	namesCache ??= fetch("/api/concepts", { cache: "no-store" })
		.then((r) => (r.ok ? (r.json() as Promise<{ concepts: { name: string }[] }>) : { concepts: [] }))
		.then((b) => b.concepts.map((c) => c.name))
		.catch(() => []);
	return namesCache;
}

/** "How does it connect to …?": the route between two concepts, each hop with what the link says and who made it. */
export function ConnectionRoute({ from, onOpen, onRoute }: { from: string; onOpen: (name: string) => void; /** The route's concepts, for a map to draw; null when cleared. */ onRoute?: (names: string[] | null) => void }) {
	const [to, setTo] = useState("");
	const [names, setNames] = useState<string[]>([]);
	const [route, setRoute] = useState<Route | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	useEffect(() => { setRoute(null); setError(null); setTo(""); onRoute?.(null); }, [from]);

	const find = async () => {
		if (!to.trim()) return;
		setBusy(true);
		setError(null);
		const res = await fetch(`/api/connect?a=${encodeURIComponent(from)}&b=${encodeURIComponent(to.trim().toLowerCase())}`, { cache: "no-store" });
		const body = (await res.json()) as Route & { error?: string };
		setBusy(false);
		if (!res.ok || !Array.isArray(body.hops)) { setRoute(null); setError(body.error ?? "No route."); onRoute?.(null); return; }
		if (body.hops.length === 0) { setRoute(null); setError(`That is ${body.from === body.to ? "the same concept" : `the same concept as “${body.to}”`}.`); onRoute?.(null); return; }
		setRoute(body);
		onRoute?.([body.from, ...body.hops.map((h) => h.to)]);
	};

	return (
		<section data-testid="connection-route">
			<form onSubmit={(e) => { e.preventDefault(); void find(); }} className="flex items-center gap-1.5">
				<input
					value={to}
					onFocus={() => void conceptNames().then(setNames)}
					onChange={(e) => setTo(e.target.value)}
					list={`route-names-${from}`}
					placeholder="Type another idea, from any course"
					aria-label="Another concept"
					className="lh-input min-w-0 flex-1 rounded border bg-background px-2 py-1 text-sm"
				/>
				<datalist id={`route-names-${from}`}>{names.filter((n) => n !== from).map((n) => <option key={n} value={n} />)}</datalist>
				<button type="submit" disabled={busy || !to.trim()} className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50" data-testid="connection-route-go">
					<WaypointsIcon className="size-3.5" /> Show me
				</button>
			</form>
			{error && <p className="mt-2 text-sm text-muted-foreground">{error}</p>}
			{route && (
				<div className="mt-2" data-testid="connection-route-result">
					<p className="text-xs text-muted-foreground">{STRENGTH[route.strength]}</p>
					<ol className="mt-1 flex flex-col">
						<li><button type="button" onClick={() => onOpen(route.from)} className="font-prose font-semibold hover:underline">{route.from}</button></li>
						{route.hops.map((h) => (
							<li key={`${h.from}>${h.to}`} className="flex flex-col">
								<span className="flex items-start gap-1.5 py-0.5 pl-1 text-xs text-muted-foreground">
									<ArrowDownIcon className="mt-0.5 size-3 shrink-0" />
									<span>{plainHop(h)}</span>
								</span>
								<span className="flex items-baseline gap-2">
									<button type="button" onClick={() => onOpen(h.to)} className="font-prose hover:underline" data-testid="connection-route-node">{h.to}</button>
									{h.courses.length > 0 && <span className="truncate text-xs text-muted-foreground">{h.courses.join(" · ")}</span>}
								</span>
							</li>
						))}
					</ol>
				</div>
			)}
		</section>
	);
}
