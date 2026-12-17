/**
 * The concept map's browser cache (12 Nov: "why are they not cached, i have to load them everytime"): the last map JSON, its ETag and
 * where every idea sat plus the camera, kept in IndexedDB. A visit paints from it at once with the saved positions (no 300-tick relax),
 * then asks the server whether anything changed (If-None-Match -> 304). Storage is a convenience only: every access is wrapped, and
 * the page works the same without it (private window, blocked site data).
 */
import type { ConceptMapData } from "@/src/core";
import type { EngineSnapshot } from "@/components/concept-map-engine";

export interface SavedSnapshot { pos: [string, number, number][]; view: { x: number; y: number; k: number }; zoom: number }
export interface MapCacheEntry { etag: string; body: string; snap?: SavedSnapshot }
/** One record, however it is stored. */
export interface MapKV { get(): Promise<MapCacheEntry | undefined>; put(e: MapCacheEntry): Promise<void> }

export const toSaved = (s: EngineSnapshot): SavedSnapshot => ({ pos: [...s.pos].map(([id, p]) => [id, p[0], p[1]] as [string, number, number]), view: { ...s.view }, zoom: s.zoom });
export const fromSaved = (s: SavedSnapshot): EngineSnapshot => ({ pos: new Map(s.pos.map(([id, x, y]) => [id, [x, y] as [number, number]])), view: { ...s.view }, zoom: s.zoom });

/** Whether every idea in the map already has a saved place, so the engine needs no relax at all. */
export const coversAll = (data: Pick<ConceptMapData, "nodes">, snap: EngineSnapshot | SavedSnapshot | undefined): boolean => {
	if (!snap) return false;
	const have = snap.pos instanceof Map ? snap.pos : new Map(snap.pos.map(([id]) => [id, true]));
	return data.nodes.every((n) => have.has(n.id));
};

const DB = "lh-concept-map", STORE = "kv", KEY = "map";

/** The IndexedDB record, or null when the browser has none (every call below also catches its own failures). */
export function idbStore(idb: IDBFactory | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB): MapKV | null {
	if (!idb) return null;
	const open = () => new Promise<IDBDatabase>((res, rej) => {
		const r = idb.open(DB, 1);
		r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
		r.onsuccess = () => res(r.result);
		r.onerror = () => rej(r.error);
		r.onblocked = () => rej(new Error("blocked"));
	});
	const run = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
		const db = await open();
		try {
			return await new Promise<T>((res, rej) => { const q = f(db.transaction(STORE, mode).objectStore(STORE)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
		} finally { db.close(); }
	};
	return {
		get: () => run("readonly", (s) => s.get(KEY) as IDBRequest<MapCacheEntry | undefined>),
		put: async (e) => { await run("readwrite", (s) => s.put(e, KEY)); },
	};
}

const valid = (e: unknown): e is MapCacheEntry => !!e && typeof (e as MapCacheEntry).etag === "string" && typeof (e as MapCacheEntry).body === "string";

/** The saved map, or undefined (nothing saved, unreadable, or storage unavailable). Never throws. */
export async function readCached(kv: MapKV | null): Promise<MapCacheEntry | undefined> {
	try { const e = await kv?.get(); return valid(e) ? e : undefined; } catch { return undefined; }
}
/** Saves the map (and where it sat). Never throws; a failure just means the next visit loads from the server. */
export async function writeCached(kv: MapKV | null, e: MapCacheEntry): Promise<void> {
	try { await kv?.put(e); } catch { /* not saved */ }
}

export type Revalidated = { kind: "same" } | { kind: "new"; etag: string; body: string };
/** Asks the server for the map, sending the saved ETag: a 304 means what is on screen is current. Throws on a failed request. */
export async function revalidate(fetchImpl: typeof fetch, etag: string | undefined): Promise<Revalidated> {
	const r = await fetchImpl("/api/concepts/map", { cache: "no-store", ...(etag ? { headers: { "If-None-Match": etag } } : {}) });
	if (r.status === 304) return { kind: "same" };
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return { kind: "new", etag: r.headers.get("ETag") ?? "", body: await r.text() };
}
