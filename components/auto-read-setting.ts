"use client";

import { useEffect, useState } from "react";
import { AUTO_READ_EVENT, getAutoRead } from "@/lib/auto-read";
import { kokoroEnabled, loadKokoroSetting, NATURAL_VOICE_EVENT } from "@/lib/kokoro-client";

/** The "Read aloud automatically" setting, live across the page. */
export function useAutoReadSetting(): boolean {
	// Starts off until the saved choice is read: an initial "on" warmed the voice model (2.4 GB) on every page load,
	// even with read-aloud turned off (11 Nov).
	const [on, setOn] = useState(false);
	useEffect(() => {
		setOn(getAutoRead());
		const h = () => setOn(getAutoRead());
		window.addEventListener(AUTO_READ_EVENT, h);
		window.addEventListener("storage", h);
		return () => {
			window.removeEventListener(AUTO_READ_EVENT, h);
			window.removeEventListener("storage", h);
		};
	}, []);
	return on;
}

/** The "Natural voice (Kokoro)" setting, live across the page: off until the saved choice has been read, and off by default. */
export function useNaturalVoice(): boolean {
	const [on, setOn] = useState(false);
	useEffect(() => {
		const h = () => setOn(kokoroEnabled());
		window.addEventListener(NATURAL_VOICE_EVENT, h);
		void loadKokoroSetting().then(h);
		return () => window.removeEventListener(NATURAL_VOICE_EVENT, h);
	}, []);
	return on;
}
