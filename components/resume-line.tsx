"use client";

import { useEffect, useRef, useState } from "react";
import type { TaskTreeView } from "@/src/core/task-tree";

/** A chat quiet this long counts as a break: coming back to it is worth one line saying where it stopped. */
export const RESUME_AFTER_MS = 30 * 60_000;

/** The line, or null: only after a break, only while no new message has come since the chat opened, only with a step open. Pure. */
export function resumeWords(view: Pick<TaskTreeView, "now"> | null | undefined, idleAtOpenMs: number, messagesNow: number, messagesAtOpen: number): string | null {
	if (!view || view.now.finished || !view.now.say) return null;
	if (idleAtOpenMs < RESUME_AFTER_MS || messagesNow !== messagesAtOpen || messagesAtOpen === 0) return null;
	return `You stopped at: ${view.now.say.replace(/[.\s]+$/, "")}.`;
}

/**
 * The one line that replaces the "Where you got to" card: written to the learner, shown once when an older chat is reopened,
 * gone as soon as anything new is said. Quiet text at the end of the transcript, never read aloud.
 */
export function ResumeLine({ chatId, idleAtOpenMs, messageCount }: { chatId: string; idleAtOpenMs: number; messageCount: number }) {
	const atOpen = useRef(messageCount);
	const [view, setView] = useState<Pick<TaskTreeView, "now"> | null>(null);
	const eligible = idleAtOpenMs >= RESUME_AFTER_MS && atOpen.current > 0;
	useEffect(() => {
		if (!eligible) return;
		let live = true;
		fetch(`/api/chats/${chatId}/tree`, { cache: "no-store" })
			.then((r) => (r.ok ? r.json() : null))
			.then((j: { view: TaskTreeView | null } | null) => { if (live && j?.view) setView(j.view); })
			.catch(() => undefined); // best-effort: no task tree means no "You stopped at" line, the chat works without it
		return () => { live = false; };
	}, [chatId, eligible]);
	const words = resumeWords(view, idleAtOpenMs, messageCount, atOpen.current);
	if (!words) return null;
	return <p data-testid="resume-line" className="text-sm text-muted-foreground">{words}</p>;
}
