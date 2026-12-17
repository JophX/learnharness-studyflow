"use client";

import { useEffect, useState } from "react";

/**
 * C1 (silent failure): one plain-words failure notice for every learner action that can fail and has no place of its own
 * to say so (a sidebar rename, a new course). `failAction` is the only way such a handler reports; the typed text is kept
 * by the caller. The message never carries a status code or a raw error.
 */
const EVENT = "lh:action-failed";

export function failMessage(what: string, res?: Response | null): string {
	if (!res) return `${what} did not go through: the app could not be reached. Try again.`;
	if (res.status === 409) return `${what} did not go through: that already exists. Try another name.`;
	if (res.status === 404) return `${what} did not go through: it is no longer there.`;
	if (res.status === 400 || res.status === 422) return `${what} did not go through: that was not accepted. Check it and try again.`;
	return `${what} did not go through: the app hit a problem. Try again.`;
}

export function failAction(what: string, res?: Response | null): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(EVENT, { detail: { message: failMessage(what, res) } }));
}

export function ActionNotice() {
	const [message, setMessage] = useState<string | null>(null);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const on = (e: Event) => {
			setMessage((e as CustomEvent<{ message: string }>).detail.message);
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => setMessage(null), 10_000);
		};
		window.addEventListener(EVENT, on);
		return () => { window.removeEventListener(EVENT, on); if (timer) clearTimeout(timer); };
	}, []);
	if (!message) return null;
	return (
		<div role="alert" data-testid="action-notice" className="fixed bottom-4 left-1/2 z-[60] flex max-w-[min(32rem,90vw)] -translate-x-1/2 items-center gap-3 rounded-md border bg-card px-3 py-2 font-ui text-xs shadow-sm">
			<span>{message}</span>
			<button type="button" onClick={() => setMessage(null)} className="shrink-0 rounded px-1 text-muted-foreground hover:text-foreground">Dismiss</button>
		</div>
	);
}
