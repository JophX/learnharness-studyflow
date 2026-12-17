/**
 * One GET per URL per page load. Components that ask for the same endpoint within a short window
 * (the sidebar and Today both want /api/folders; two settings cards both want /api/subscriptions)
 * share one request. `fresh: true` (a refresh button, a server event) always goes to the network.
 * Any non-GET through here drops the cache, so a read after a write is never stale.
 */
const WINDOW_MS = 1500;
type Entry = { at: number; done: boolean; reply: Promise<{ body: string; status: number; statusText: string; headers: [string, string][] }> };
const entries = new Map<string, Entry>();
let real: typeof fetch | null = null;

export function clearDedupe(): void { entries.clear(); }
/** Test hook: swap the underlying fetch. */
export function setDedupeFetch(f: typeof fetch | null): void { real = f; entries.clear(); }

export async function dedupedFetch(url: string, init: RequestInit & { fresh?: boolean; /** ms a settled answer stays shareable (default 1500); 0 = share only while in flight */ shareMs?: number } = {}): Promise<Response> {
	const { fresh, shareMs: win = WINDOW_MS, ...rest } = init;
	const doFetch = real ?? fetch;
	if ((rest.method ?? "GET").toUpperCase() !== "GET") { entries.clear(); return doFetch(url, rest); }
	const key = url + "\n" + JSON.stringify(rest.headers ?? {});
	const now = Date.now();
	let e = entries.get(key);
	if (fresh || !e || (e.done && now - e.at >= win)) {
		const reply = doFetch(url, rest).then(async (r) => ({ body: await r.text(), status: r.status, statusText: r.statusText, headers: [...r.headers.entries()] as [string, string][] }));
		const made: Entry = { at: now, done: false, reply };
		e = made;
		entries.set(key, made);
		void reply.then(() => { made.done = true; made.at = Date.now(); }, () => {});
		reply.catch(() => { if (entries.get(key) === e) entries.delete(key); });
	}
	const r = await e.reply;
	if (r.status >= 400 && entries.get(key) === e) entries.delete(key);
	const nullBody = r.status === 204 || r.status === 205 || r.status === 304;
	return new Response(nullBody ? null : r.body, { status: r.status, statusText: r.statusText, headers: r.headers });
}
