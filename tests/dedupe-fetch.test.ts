/** Same GET asked twice at once or in quick succession is one request; fresh and writes go through. */
import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import { dedupedFetch, setDedupeFetch } from "../lib/dedupe-fetch.ts";

let calls: string[] = [];
beforeEach(() => {
	calls = [];
	setDedupeFetch((async (u: string, i?: RequestInit) => { calls.push(`${i?.method ?? "GET"} ${u}`); await new Promise((r) => setTimeout(r, 5)); return new Response(JSON.stringify({ n: calls.length })); }) as unknown as typeof fetch);
});

describe("dedupedFetch", () => {
	it("shares concurrent and quick repeated GETs, each caller gets a readable body", async () => {
		const [a, b] = await Promise.all([dedupedFetch("/api/folders"), dedupedFetch("/api/folders")]);
		const c = await dedupedFetch("/api/folders");
		assert.deepEqual(await a.json(), await b.json());
		assert.equal((await c.json() as { n: number }).n, 1);
		assert.equal(calls.length, 1);
	});
	it("fresh refetches, a write clears the cache, other URLs are separate", async () => {
		await dedupedFetch("/api/a"); await dedupedFetch("/api/b");
		await dedupedFetch("/api/a", { fresh: true });
		await dedupedFetch("/api/a", { method: "POST" });
		await dedupedFetch("/api/a");
		assert.deepEqual(calls, ["GET /api/a", "GET /api/b", "GET /api/a", "POST /api/a", "GET /api/a"]);
	});
});
