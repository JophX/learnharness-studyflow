"use client";

import { useEffect } from "react";

/** How often a visible page asks whether StudyFlow changed (the server itself reads StudyFlow at most once per 10 s). A rename made in StudyFlow shows here within this plus one read. */
export const STUDYFLOW_WATCH_MS = 15_000;

/**
 * Change watching: while the page is visible, every 15 s ask /api/studyflow/epoch. If StudyFlow changed the server drops its
 * caches and emits chats-changed, which the open views already refetch on. Nothing runs while the page is hidden; coming back
 * to the page asks once at once.
 */
export function useStudyflowWatch(enabled = true): void {
	useEffect(() => {
		if (!enabled || typeof document === "undefined") return;
		const visible = () => document.visibilityState !== "hidden";
		const ask = () => { if (visible()) void fetch("/api/studyflow/epoch", { cache: "no-store" }).catch(() => undefined); };
		const timer = setInterval(ask, STUDYFLOW_WATCH_MS);
		(timer as unknown as { unref?: () => void }).unref?.(); // node (tests): never keeps the process alive
		document.addEventListener?.("visibilitychange", ask);
		return () => { clearInterval(timer); document.removeEventListener?.("visibilitychange", ask); };
	}, [enabled]);
}
