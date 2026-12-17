"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { postUpload } from "@/components/upload-files";
import type { CanvasMap, ExploreInput } from "@/src/server/course-setup/canvas-explore";

/** What a paste carries: the clipboard's HTML when it has one (links survive), else its text. */
export function pastedPayload(data: { getData(type: string): string }): ExploreInput {
	const html = data.getData("text/html");
	if (html.trim()) return { html };
	return { text: data.getData("text/plain") };
}

const counts = (m: CanvasMap) => `${m.pages.length} page${m.pages.length === 1 ? "" : "s"} read, ${m.pending.length} to go, ${m.files.length} file${m.files.length === 1 ? "" : "s"} to download`;

export interface PanelProps {
	map: CanvasMap | null;
	busy: boolean;
	error?: string | undefined;
	onSend(input: ExploreInput): void;
	onStop(): void;
	/** Uploads files dropped for a download request. */
	onFiles?(files: File[]): void;
}

/** Every state of the exploration, from the saved map alone. */
export function CanvasExplorePanel({ map, busy, error, onSend, onStop, onFiles }: PanelProps) {
	const [text, setText] = useState("");
	if (!map) return null;
	const finished = map.status !== "exploring";
	return (
		<section className="space-y-3 rounded-md border p-3" data-status={map.status}>
			<p className="text-sm text-muted-foreground" data-testid="canvas-progress">{counts(map)}</p>
			<p className="text-base font-medium" role="status" data-kind={map.current.kind}>{map.current.text}</p>
			{!finished ? <p className="text-xs text-muted-foreground">Paste each page as I ask for it. I read it, put it in the course folder and look for the next one. Dates I find go straight into StudyFlow, so you do not copy any.</p> : null}
			{error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
			{finished ? (
				<div className="space-y-1 text-sm text-muted-foreground">
					<p>The Canvas map is saved in the folder and the setup goes on with the plan.</p>
					{(map.sent ?? []).length ? (
						<ul data-testid="canvas-sent">
							{map.sent!.map((s) => <li key={`${s.what}-${s.date}`}>{s.what} ({s.date}): {s.status === "added" ? "added to StudyFlow" : s.status === "queued" ? "on its way to StudyFlow" : s.status === "already-there" ? "already in StudyFlow" : `not added${s.note ? `, ${s.note}` : ""}`}</li>)}
						</ul>
					) : null}
				</div>
			) : (
				<>
					{map.current.kind === "download" ? (
						<div className="flex flex-wrap items-center gap-2">
							<input type="file" multiple onChange={(e) => { const f = Array.from(e.target.files ?? []); if (f.length) onFiles?.(f); }} />
							<Button disabled={busy} onClick={() => onSend({})}>I have dropped them, continue</Button>
						</div>
					) : (
						<textarea
							className="min-h-48 w-full rounded-md border p-2 text-sm"
							placeholder="Paste the page here (select all on the Canvas page, copy, paste)"
							value={text}
							disabled={busy}
							onChange={(e) => setText(e.target.value)}
							onPaste={(e) => {
								const payload = pastedPayload(e.clipboardData);
								if (!payload.html && !payload.text?.trim()) return;
								e.preventDefault();
								onSend(payload);
							}}
						/>
					)}
					<div className="flex gap-2">
						{map.current.kind === "open" ? <Button variant="outline" disabled={busy || !text.trim()} onClick={() => { onSend({ text }); setText(""); }}>Send typed text</Button> : null}
						<Button variant="outline" disabled={busy} onClick={onStop}>Stop, that is enough</Button>
					</div>
					{busy ? <p className="text-sm text-muted-foreground">Reading the page...</p> : null}
				</>
			)}
		</section>
	);
}

/** The panel's logic: reads the map, sends each paste, hands back to the setup when it is done. */
export function CanvasExplore({ folder, onDone }: { folder: string; onDone?: () => void }) {
	const [map, setMap] = useState<CanvasMap | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	const call = useCallback(async (body: Record<string, unknown>) => {
		setBusy(true);
		setError(undefined);
		try {
			const res = await fetch("/api/canvas-explore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, ...body }) });
			const out = (await res.json()) as { map?: CanvasMap; error?: string };
			if (!res.ok || !out.map) throw new Error(out.error ?? "The server refused.");
			setMap(out.map);
			if (out.map.status !== "exploring") onDone?.();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}, [folder, onDone]);

	useEffect(() => {
		let live = true;
		void fetch(`/api/canvas-explore?folder=${encodeURIComponent(folder)}`).then((r) => r.json()).then((b: { map: CanvasMap | null }) => { if (live) { if (b.map && b.map.status === "exploring") setMap(b.map); else void call({ action: "start" }); } }).catch((e) => setError(String(e)));
		return () => { live = false; };
	}, [folder]); // eslint-disable-line react-hooks/exhaustive-deps

	const upload = async (files: File[]) => {
		// One file per upload, in chunks: never a whole batch in one request.
		try { const out = await postUpload({ folder }, files.map((file) => ({ file, rel: file.name }))); const bad = out.lines.find((l) => !/ added: |^Nothing new|skipped \(/.test(l)); if (bad) setError(bad); } catch { setError("The files could not be added. Add them on the course folder page with Add files."); }
	};
	return <CanvasExplorePanel map={map} busy={busy} error={error} onSend={(input) => void call({ action: "turn", ...input })} onStop={() => void call({ action: "turn", stop: true })} onFiles={(f) => void upload(f)} />;
}
