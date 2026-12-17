"use client";

import { useEffect, useState } from "react";

/** A concept name with its English equivalent beside it, when it has one (rule 43): "begriplighet (comprehensibility)". */
export const withEnglish = (name: string, english: ReadonlyMap<string, string>): string => {
	const en = english.get(name);
	return en ? `${name} (${en})` : name;
};

let cache: Promise<Map<string, string>> | null = null;
const load = (): Promise<Map<string, string>> => {
	cache ??= fetch("/api/concepts/english", { cache: "no-store" })
		.then((r) => (r.ok ? (r.json() as Promise<{ names: [string, string][] }>) : { names: [] }))
		.then((b) => new Map(b.names))
		.catch(() => new Map<string, string>());
	return cache;
};
const none: ReadonlyMap<string, string> = new Map();

/** name -> English equivalent, for the concepts taught under a name that is not English. Read once per page load. */
export function useEnglishNames(): ReadonlyMap<string, string> {
	const [map, setMap] = useState<ReadonlyMap<string, string>>(none);
	useEffect(() => {
		let live = true;
		void load().then((m) => { if (live) setMap(m); });
		return () => { live = false; };
	}, []);
	return map;
}
