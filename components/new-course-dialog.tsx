"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";

/** What the server says about a refused or failed creation, in the learner's words. */
export function createFailure(res: Response | null, body: { error?: string } | null): string {
	if (!res) return "The app could not be reached, so no course was made. Check that it is running and try again.";
	if (body?.error) return `No course was made: ${body.error}`;
	return `No course was made: the app hit a problem (${res.status}). Try again.`;
}

/**
 * New course (user, 12 Nov: "I create new course, it does nothing"): one labelled question. Create makes the course from the
 * topic alone and starts writing its lesson plan; the learner lands on the course page, which shows the planning and then the
 * first lesson. Enter does the same as the button; any failure is said here and the typed topic stays.
 */
export function NewCourseDialog({ open, onClose, onCreated, fetchLike = fetch }: { open: boolean; onClose: () => void; onCreated: (slug: string) => void; fetchLike?: typeof fetch }) {
	const [topic, setTopic] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const backdrop = useBackdropDismiss(() => { if (!busy) onClose(); });
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!open) { setTopic(""); setBusy(false); setError(null); return; }
		input.current?.focus();
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	const create = async () => {
		if (busy) return;
		if (!topic.trim()) { setError("Type what you want to learn first."); input.current?.focus(); return; }
		setBusy(true);
		setError(null);
		let res: Response | null = null;
		let body = null as { slug?: string; error?: string } | null;
		try {
			res = await fetchLike("/api/courses", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ topic }) });
			body = (await res.json().catch(() => null)) as { slug?: string; error?: string } | null;
		} catch { res = null; }
		if (!res || !res.ok || !body?.slug) { setError(createFailure(res, body)); setBusy(false); return; }
		onCreated(body.slug);
	};

	if (!open) return null;
	return createPortal(
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80" {...backdrop}>
			<form
				role="dialog"
				aria-modal="true"
				aria-label="New course"
				data-testid="new-course-dialog"
				onClick={(e) => e.stopPropagation()}
				onSubmit={(e) => { e.preventDefault(); void create(); }}
				className="w-[26rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl"
			>
				<h2 className="text-sm font-semibold text-foreground">New course</h2>
				<label htmlFor="new-course-topic" className="mt-3 block text-sm text-foreground">What do you want to learn?</label>
				<input
					id="new-course-topic"
					ref={input}
					data-testid="new-course-topic"
					value={topic}
					onChange={(e) => setTopic(e.target.value)}
					disabled={busy}
					placeholder="For example: Ray tracing, or Bayesian statistics"
					className="lh-input mt-1.5 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm outline-none"
				/>
				<p className="mt-2 text-xs text-muted-foreground">I write a lesson plan from this alone. Files or Canvas can be added afterwards, if you have them.</p>
				{error && <p role="alert" data-testid="new-course-error" className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs text-foreground">{error}</p>}
				<div className="mt-4 flex justify-end gap-2">
					<button type="button" data-testid="new-course-cancel" onClick={onClose} disabled={busy} className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">Cancel</button>
					<button type="submit" data-testid="new-course-create" disabled={busy} className="rounded-sm border border-border px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-40">{busy ? "Creating…" : "Create"}</button>
				</div>
			</form>
		</div>,
		document.body,
	);
}
