"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fmtDate, fmtTime } from "@/src/core/when";
import type { FindState } from "@/src/server/course-setup/find-material/run";

export const BOUNDARY = "I only follow links that belong to this course. I never browse the rest of the web.";

export interface PanelProps {
	state: FindState | null;
	busy: boolean;
	error?: string | undefined;
	autoFocus?: boolean | undefined;
	onStart(input: string): void;
	onStop(): void;
}

const when = (iso: string) => { const ms = new Date(iso).getTime(); return Number.isNaN(ms) ? iso : `${fmtDate(ms)}, ${fmtTime(ms)}`; };

/** Every state of the search, from the saved state alone. */
export function FindMaterialPanel({ state, busy, error, autoFocus, onStart, onStop }: PanelProps) {
	const [input, setInput] = useState("");
	const running = state?.status === "running";
	const report = state?.report;
	return (
		<section className="space-y-4 rounded-md border p-4" data-testid="find-material" data-status={state?.status ?? "idle"}>
			<div className="space-y-1">
				<h2 className="text-lg font-medium">Find course material</h2>
				<p className="text-sm text-muted-foreground">Give me one starting point. I follow the course&apos;s own links, save what I find into this course, and then write your course plan.</p>
			</div>

			{!running ? (
				<form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (input.trim() || state?.start) onStart(input.trim()); }}>
					<div className="flex flex-wrap gap-2">
						<input
							className="min-w-64 flex-1 rounded-md border p-2 text-sm"
							type="text"
							aria-label="Starting point"
							placeholder="Paste a link, or type the course code"
							value={input}
							autoFocus={!!autoFocus}
							disabled={busy}
							onChange={(e) => setInput(e.target.value)}
						/>
						<Button type="submit" disabled={busy || !input.trim()} data-testid="find-start">Find course material</Button>
					</div>
					<p className="text-xs text-muted-foreground">The course&apos;s web page, a GitHub or GitLab address, or a code like DD2424. {BOUNDARY}</p>
				</form>
			) : null}

			{error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
			{state?.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}

			{running && state ? (
				<div className="space-y-2" role="status" aria-live="polite">
					<p className="text-base font-medium" data-testid="find-message">{state.message || "Looking..."}</p>
					<p className="text-sm text-muted-foreground">{state.doing}</p>
					<p className="text-xs text-muted-foreground">{BOUNDARY}</p>
					<Button variant="outline" onClick={onStop} data-testid="find-stop">Stop, that is enough</Button>
				</div>
			) : null}

			{report && !running ? (
				<div className="space-y-3" data-testid="find-report">
					<p className="text-base font-medium">{report.headline}</p>
					{report.found ? <p className="text-sm"><span className="font-medium">What I found:</span> {report.found}</p> : null}
					{report.from.length ? (
						<div className="text-sm">
							<p className="font-medium">Where it came from</p>
							<ul className="list-disc pl-5">{report.from.map((f, i) => <li key={i}>{f}</li>)}</ul>
						</div>
					) : null}
					{report.couldNot.length ? (
						<div className="text-sm" data-testid="find-could-not">
							<p className="font-medium">What I could not reach ({report.couldNot.length})</p>
							<ul className="list-disc space-y-1 pl-5">
								{report.couldNot.slice(0, 8).map((p, i) => (
									<li key={i}><span className="break-all">{p.what}</span>: {p.why}. <span className="text-muted-foreground">What to do: {p.fix}</span></li>
								))}
							</ul>
							{report.couldNot.length > 8 ? <p className="text-muted-foreground">... and {report.couldNot.length - 8} more, listed in the sources document.</p> : null}
						</div>
					) : null}
					{report.notes.length ? <ul className="list-disc pl-5 text-sm text-muted-foreground">{report.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
					{state?.status === "done" && state.saved > 0 ? <p className="text-sm">I have started writing your course plan. You can follow it above.</p> : null}
					{state?.sources.length ? (
						<details className="text-sm">
							<summary className="cursor-pointer">Where each thing came from ({state.sources.length})</summary>
							<ul className="mt-1 max-h-64 list-disc space-y-0.5 overflow-auto pl-5">{state.sources.map((s, i) => <li key={i} className="break-all">{s.what}: {s.url}</li>)}</ul>
						</details>
					) : null}
					{state ? <p className="text-xs text-muted-foreground">Finished {when(state.updatedAt)}. A copy of this list is in the folder as a document.</p> : null}
				</div>
			) : null}
		</section>
	);
}

/** The panel's logic: starts a search, shows the saved state while it runs, and tells the page when it ends. */
export function FindMaterial({ folder, onDone, autoFocus }: { folder: string; onDone?: () => void; autoFocus?: boolean }) {
	const [state, setState] = useState<FindState | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const prev = useRef<string>("");

	const apply = useCallback((find: FindState | null) => {
		setState(find);
		if (find && prev.current === "running" && find.status !== "running") onDone?.();
		prev.current = find?.status ?? "";
	}, [onDone]);

	const read = useCallback(async () => {
		try {
			const res = await fetch(`/api/find-material?folder=${encodeURIComponent(folder)}`);
			const out = (await res.json()) as { find: FindState | null };
			apply(out.find);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [folder, apply]);

	useEffect(() => { void read(); }, [read]);
	useEffect(() => {
		if (state?.status !== "running") return;
		const t = setInterval(() => void read(), 1500);
		return () => clearInterval(t);
	}, [state?.status, read]);

	const call = async (body: Record<string, unknown>) => {
		setBusy(true);
		setError(undefined);
		try {
			const res = await fetch("/api/find-material", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, ...body }) });
			const out = (await res.json()) as { find?: FindState | null; error?: string };
			if (!res.ok) throw new Error(out.error ?? "The server refused.");
			apply(out.find ?? null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<FindMaterialPanel
			state={state} busy={busy} error={error} autoFocus={autoFocus}
			onStart={(input) => void call({ action: "start", input })}
			onStop={() => void call({ action: "stop" })}
		/>
	);
}
