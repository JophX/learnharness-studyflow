"use client";

import { useEffect, useRef } from "react";
import { useDictationActive } from "@/components/dictation-state";
import { detectLang, speechSynthesisAvailable, useReadAloud } from "@/components/read-aloud";
import { useAutoReadSetting, useNaturalVoice } from "@/components/auto-read-setting";
import { createAutoReadTracker } from "@/lib/auto-read";
import { chooseEngine } from "@/lib/kokoro-route";
import { kokoroStatus, kokoroWarm } from "@/lib/kokoro-client";

export type AutoReadItem = { id: string; text: string };
const speechKey = (it: AutoReadItem) => it.text.replace(/\s+/g, " ").trim();

/**
 * Reads each NEW reply block and each NEW question by itself when the setting is on (renders nothing).
 * What is on the page when it first renders, or when `scope` (the chat) changes, is history and is never read.
 * Several new things queue and are read one after the other. Typing, dictating or Escape stops it at once;
 * the reader's own Stop button is the Listen/stop button under the message.
 */
export function AutoRead({ scope, items }: { scope: string; items: readonly (AutoReadItem | null)[] }) {
	const on = useAutoReadSetting();
	const ra = useReadAloud();
	const tracker = useRef(createAutoReadTracker());
	const scopeRef = useRef(scope);
	const queue = useRef<AutoReadItem[]>([]);
	const playing = useRef(false);
	const current = useRef<AutoReadItem | null>(null);
	const lastQuestion = useRef<AutoReadItem | null>(null);
	const dictating = useDictationActive();

	const next = useRef<() => void>(() => {});
	next.current = () => {
		const item = queue.current.shift();
		current.current = item ?? null;
		if (item?.id.startsWith("q:")) lastQuestion.current = item;
		if (!item) {
			playing.current = false;
			return;
		}
		playing.current = true;
		ra.speak([{ id: item.id, text: item.text }], { lang: detectLang(item.text), onDone: () => next.current() });
	};
	const halt = () => {
		queue.current = [];
		current.current = null;
		playing.current = false;
		ra.stop();
	};
	const haltRef = useRef(halt);
	haltRef.current = halt;

	useEffect(() => {
		if (scopeRef.current !== scope) {
			scopeRef.current = scope;
			tracker.current.reset();
			haltRef.current();
		}
		const present = items.filter((x): x is AutoReadItem => x !== null);
		// Keyed by WHAT is said, not the id: a reply's id can change when the record replaces the streamed message, and the same
		// words must never be read twice (9 Nov 2026).
		if (!tracker.current.primed) return tracker.current.prime(present.map((x) => speechKey(x)));
		const fresh: AutoReadItem[] = [];
		for (const it of present) {
			if (!tracker.current.offer(speechKey(it))) continue;
			if (!on || !ra.ready || dictating || !speechSynthesisAvailable()) continue;
			fresh.push(it);
		}
		// Read in the order shown: a reply that lands after its question (a held draft delivered when the turn ends, 13 Nov)
		// is read first and the question again after it, never the question before the answer it follows.
		const isQ = (x: AutoReadItem) => x.id.startsWith("q:");
		const stillOpen = lastQuestion.current && present.some((x) => x.id === lastQuestion.current!.id) ? lastQuestion.current : null;
		const question = [current.current, ...queue.current, stillOpen].find((x): x is AutoReadItem => x !== null && isQ(x));
		if (question && fresh.some((x) => !isQ(x))) {
			const waiting = queue.current.filter((x) => x !== question);
			if (current.current === question) {
				ra.stop();
				playing.current = false;
			}
			queue.current = [...waiting, ...fresh.filter((x) => !isQ(x)), question, ...fresh.filter(isQ)];
		} else queue.current.push(...fresh);
		if (!playing.current) next.current();
	}, [scope, items, on, ra.ready, dictating]);

	// Warm the voice as soon as the setting is on, so the first block starts quickly.
	const naturalVoice = useNaturalVoice();
	useEffect(() => {
		if (on && chooseEngine("en", kokoroStatus()) === "kokoro") kokoroWarm();
	}, [on, naturalVoice]);

	useEffect(() => {
		if (dictating) haltRef.current();
	}, [dictating]);

	useEffect(() => {
		if (!on) return;
		const onKey = (e: KeyboardEvent) => {
			if (!playing.current) return;
			const t = e.target as HTMLElement | null;
			const typing = t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable);
			if (e.key === "Escape" || (typing && e.key.length === 1) || (typing && e.key === "Backspace")) haltRef.current();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [on]);

	useEffect(() => {
		if (!on) haltRef.current();
	}, [on]);

	return null;
}
