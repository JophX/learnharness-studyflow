/** The concept map is cached: on the server (ETag, 304, rebuilt only when an input changes) and in the browser (paints from the saved positions, no relax). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Its own data folder: the cache is keyed on the files in it.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mapcache-"));

const { conceptMapVersioned, resetMapCache, mapBuilds, MAP_MAX_AGE_MS } = await import("../src/server/concept-map.ts");
const { GET } = await import("../app/api/concepts/map/route.ts");
import type { MapCacheEntry, MapKV } from "../components/concept-map-cache.ts";
const cache = await import("../components/concept-map-cache.ts");
const { createMapEngine } = await import("../components/concept-map-engine.ts");

describe("server: the map is served from a cache until an input changes", () => {
	it("a repeat request is not rebuilt and carries the same ETag", async () => {
		resetMapCache();
		const a = await conceptMapVersioned();
		assert.equal(mapBuilds(), 1);
		const b = await conceptMapVersioned();
		assert.equal(mapBuilds(), 1, "served from the cache");
		assert.equal(a.etag, b.etag);
		assert.equal(a.body, b.body);
		assert.ok(a.etag.startsWith('"'));
	});

	it("a change to a file the map is built from rebuilds it and changes the ETag", async () => {
		resetMapCache();
		const a = await conceptMapVersioned();
		const dir = path.join(process.env.LH_DATA_DIR!, "mind");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "notes.jsonl"), JSON.stringify({ kind: "said", said: "x" }) + "\n");
		const b = await conceptMapVersioned();
		assert.equal(mapBuilds(), 2);
		assert.notEqual(a.etag, b.etag);
		await conceptMapVersioned();
		assert.equal(mapBuilds(), 2, "and is cached again");
	});

	it("an old map is rebuilt even when no file changed (recall depends on the clock)", async () => {
		resetMapCache();
		let t = 1_000_000;
		await conceptMapVersioned(() => t);
		t += MAP_MAX_AGE_MS - 1;
		await conceptMapVersioned(() => t);
		assert.equal(mapBuilds(), 1);
		t += 2;
		await conceptMapVersioned(() => t);
		assert.equal(mapBuilds(), 2);
	});

	it("the route answers 304 to a matching If-None-Match, and 200 with the ETag otherwise; a warm request is quick", async () => {
		resetMapCache();
		const first = await GET(new Request("http://x/api/concepts/map"));
		assert.equal(first.status, 200);
		const etag = first.headers.get("ETag")!;
		assert.ok(etag);
		const t0 = performance.now();
		const again = await GET(new Request("http://x/api/concepts/map", { headers: { "If-None-Match": etag } }));
		assert.ok(performance.now() - t0 < 100, "a repeat request under 100 ms");
		assert.equal(again.status, 304);
		assert.equal(await again.text(), "");
		const other = await GET(new Request("http://x/api/concepts/map", { headers: { "If-None-Match": '"stale"' } }));
		assert.equal(other.status, 200);
		assert.equal(other.headers.get("ETag"), etag);
		assert.equal(mapBuilds(), 1);
	});
});

// A grid of ideas in two regions, as the real map's shape, with links between neighbours.
const data = (n: number) => ({
	nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `Idea ${i}`, summary: "", p: i % 2 ? "t1" : "t0", a: [], c: ["c1"], state: "learning" as const, can: 0.5, u: [(i % 40) + (i % 2) * 50, Math.floor(i / 40)] as [number, number] })),
	groups: [{ id: "t0", l: "Zero", s: "", lv: "topic" as const, p: null, size: n / 2 }, { id: "t1", l: "One", s: "", lv: "topic" as const, p: null, size: n / 2 }],
	links: Array.from({ length: n - 1 }, (_, i) => ({ a: `n${i}`, b: `n${i + 1}`, t: "related" as const, h: "", ev: "held" as const, s: 0.5 })),
	courses: { c1: "Course" },
});
function fakeCanvas() {
	const o: Record<string, unknown> = {};
	const t = new Proxy(o, {
		get: (o, k: string) => (k in o ? o[k] : k === "measureText" ? () => ({ width: 40 }) : k === "createLinearGradient" || k === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => undefined),
		set: (o, k: string, v) => { o[k] = v; return true; },
	});
	return { width: 0, height: 0, style: {}, getContext: () => t } as never as HTMLCanvasElement;
}
const open = (d: ReturnType<typeof data>, prev?: ReturnType<typeof cache.fromSaved>) => createMapEngine({ data: d as never, canvas: fakeCanvas(), mini: fakeCanvas(), width: 1200, height: 800, dpr: 1, makeCanvas: fakeCanvas, ...(prev ? { prev } : {}) });

describe("browser: the saved map paints without the relax", () => {
	it("a snapshot survives being saved and read back, and covers the map it came from", () => {
		const d = data(300);
		const snap = open(d).snapshot();
		const saved = JSON.parse(JSON.stringify(cache.toSaved(snap))) as ReturnType<typeof cache.toSaved>;
		const back = cache.fromSaved(saved);
		assert.equal(back.pos.size, 300);
		assert.deepEqual(back.pos.get("n7"), snap.pos.get("n7"));
		assert.deepEqual(back.view, snap.view);
		assert.equal(cache.coversAll(d, saved), true);
		assert.equal(cache.coversAll(data(310), saved), false, "a new idea has no saved place");
		assert.equal(cache.coversAll(d, undefined), false);
	});

	it("an engine built from the saved positions puts every idea where it was, and is faster than the full relax", () => {
		const d = data(800);
		const best = (f: () => unknown) => Math.min(...[0, 1].map(() => { const t = performance.now(); f(); return performance.now() - t; }));
		const cold = open(d);
		const snap = cache.fromSaved(cache.toSaved(cold.snapshot()));
		const warm = open(d, snap);
		for (const n of d.nodes) assert.deepEqual(warm.snapshot().pos.get(n.id), snap.pos.get(n.id), `${n.id} stayed where it was`);
		assert.deepEqual(warm.snapshot().view, snap.view, "and so did the camera");
		assert.ok(best(() => open(d, snap)) < best(() => open(d)), "the 300-tick relax is skipped");
	});
});

describe("browser: storage is optional", () => {
	const memory = (): MapKV => { let e: MapCacheEntry | undefined; return { get: async () => e, put: async (x) => { e = x; } }; };
	const broken: MapKV = { get: async () => { throw new Error("blocked"); }, put: async () => { throw new Error("quota"); } };

	it("a saved entry reads back; garbage, a failing store and no store at all read as nothing and never throw", async () => {
		const kv = memory();
		assert.equal(await cache.readCached(kv), undefined);
		await cache.writeCached(kv, { etag: '"a"', body: "{}" });
		assert.equal((await cache.readCached(kv))?.etag, '"a"');
		await cache.writeCached(kv, { etag: 5, body: 1 } as never);
		assert.equal(await cache.readCached(kv), undefined, "an unreadable entry is ignored");
		assert.equal(await cache.readCached(broken), undefined);
		await cache.writeCached(broken, { etag: '"a"', body: "{}" });
		assert.equal(await cache.readCached(null), undefined);
		await cache.writeCached(null, { etag: '"a"', body: "{}" });
		assert.equal(cache.idbStore(undefined as never) === null || typeof indexedDB !== "undefined", true);
	});

	it("revalidate sends the saved ETag; a 304 means the screen is current, a 200 brings the new map", async () => {
		const seen: (string | undefined)[] = [];
		const server = (status: number) => (async (_u: unknown, init?: RequestInit) => {
			seen.push((init?.headers as Record<string, string> | undefined)?.["If-None-Match"]);
			return new Response(status === 304 ? null : "{\"nodes\":[]}", { status, headers: { ETag: '"new"' } });
		}) as typeof fetch;
		assert.deepEqual(await cache.revalidate(server(304), '"old"'), { kind: "same" });
		assert.deepEqual(await cache.revalidate(server(200), '"old"'), { kind: "new", etag: '"new"', body: "{\"nodes\":[]}" });
		assert.deepEqual(await cache.revalidate(server(200), undefined), { kind: "new", etag: '"new"', body: "{\"nodes\":[]}" });
		assert.deepEqual(seen, ['"old"', '"old"', undefined]);
		await assert.rejects(cache.revalidate(server(500), undefined));
	});
});
